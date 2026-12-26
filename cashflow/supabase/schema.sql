-- Cashflow sync schema for Supabase (Postgres). Safe to run more than once (idempotent).
--
-- SETUP (the owner does this once; Cashflow never sees your password or keys other than the public anon key):
--   1. Create a free project at https://supabase.com (any region; note the database password somewhere safe).
--   2. In the project: SQL Editor -> New query -> paste this whole file -> Run.
--      Already set up from an older version? Run the whole file again: it only adds what is missing
--      (e.g. the to-do tables spaces, boards and tasks, and calendar_feeds) and never touches existing rows.
--   3. Authentication -> Users -> Add user -> "Create new user": your email + a strong password
--      (tick "Auto Confirm User").
--   4. Authentication -> Sign In / Providers (older dashboards: Authentication -> Settings) ->
--      turn OFF "Allow new users to sign up". Only the user you created can ever sign in.
--   5. Project Settings -> API (or Data API / API Keys): copy the "Project URL" and the "anon public" key
--      (newer dashboards: the "publishable" key) into js/config.js (SUPABASE_URL, SUPABASE_ANON_KEY).
--      NEVER the service_role / secret (sb_secret_...) key: it bypasses Row Level Security, and the repo
--      is public. The app refuses such a key and a test fails CI if one is committed anywhere.
--      Editing that one file is enough, even in the
--      GitHub web editor: it is deliberately left out of the service worker's VERSION hash (so CI's
--      precache check still passes without running `npm run precache`) and the service worker always
--      fetches it from the network first, so the new values reach every device on its next load.
--      Commit, then wait for the GitHub Pages deploy to finish and open Cashflow -> Settings -> Sync ->
--      Sign in with the user from step 3.
--
-- WHAT THIS CREATES
--   Ten synced tables (accounts, entries, rules, goals, settings, habits, habit_logs, spaces, boards, tasks),
--   one row per app record
--   (habit_logs: one row per habit per ticked day, id '<habit id>:<YYYY-MM-DD>'):
--     user_id    owner (auth.uid()); part of the primary key, so two users' ids can never collide
--     id         the app's record id (text: local ids are strings, not uuids)
--     data       the whole record as JSON
--     updated_at the record's last-change time (from the device), used for last-write-wins
--     deleted_at set when the record was deleted (deletes sync as tombstones)
--     synced_at  set by the server on every accepted write; devices pull "everything since my cursor"
--   An eleventh table, calendar_feeds, holds your private calendar link (a hash only; see its block below).
--   Row Level Security is enabled AND forced on every table: a signed-in user can only select, insert,
--   update or delete rows whose user_id is their own, and the anon role has no access at all.
--   The server-side service_role may also read the to-do tables and calendar_feeds: the calendar Edge Function needs it.
--
-- TRUST NOTE: updated_at comes from the device's clock. The server uses it only for last-write-wins
-- between your own devices (acceptable for a single-owner app). The trigger below caps it at server time
-- + 5 minutes, so a device with a clock far in the future can't win forever, and it refuses to replace a
-- row with an older version. Devices stamp every edit after the version they edited (+1 ms at least),
-- and keep the server's updated_at as received (they never cap it lower), so an edit made on top of
-- the server's copy is never refused as older, whatever the device clocks say.
-- Pull order uses synced_at, which only the server sets.
--
-- PULL CURSOR AND COMMIT ORDER: synced_at is clock_timestamp() taken inside the writing transaction,
-- but rows become visible only when that transaction commits. Two concurrent writes can commit in the
-- opposite order to their synced_at, so a device could see the later row first and move its cursor
-- past the earlier one. Devices re-read OVERLAP_MS (5 seconds, js/sync.js) before their cursor on
-- every pull, which covers that as long as no write transaction takes more than 5 seconds between its
-- trigger and its commit. Cashflow's writes are single small upserts, far below that; a row missed
-- anyway would be fetched again only when it next changes (or after "Erase this device" + sign-in).
--
-- The in-memory fake used by the tests (scripts/fake-backend.mjs) models this trigger (cap, capped
-- comparison, skipped rows missing from the reply, server-set synced_at, keyset paging). It does not
-- model commit-order skew (its writes are instant), microsecond timestamps or Postgres collation.
--
-- Deleting data in the cloud: Cashflow has no "delete my cloud copy" button. Use Table Editor (or
-- `delete from public.entries where user_id = auth.uid()` etc.) in the Supabase dashboard.

-- Last-write-wins guard + server timestamps, shared by the ten synced tables.
create or replace function public.cashflow_sync_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := least(new.updated_at, now() + interval '5 minutes');
  if tg_op = 'UPDATE' then
    -- The stored value is compared capped the same way, so even a row that got a far-future
    -- updated_at some other way (e.g. edited by hand) can be replaced by a normal edit. Devices never
    -- apply such a row (more than a day ahead of their clock), neither on pull nor after a push: they
    -- keep their own copy and report it as ignored until a normal edit replaces it.
    if new.updated_at < least(old.updated_at, now() + interval '5 minutes') then
      -- An older version: keep the newer row that is already stored. The row is left out of the
      -- upsert's returned rows (Prefer: return=representation), which is how the app notices that
      -- its write was not applied and fetches the stored version instead.
      return null;
    end if;
    new.user_id := old.user_id; -- ownership never changes
  end if;
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

-- ---------------------------------------------------------------- accounts
create table if not exists public.accounts (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists accounts_user_updated_idx on public.accounts (user_id, updated_at);
create index if not exists accounts_user_synced_idx on public.accounts (user_id, synced_at);

alter table public.accounts enable row level security;
alter table public.accounts force row level security;

drop policy if exists accounts_select_own on public.accounts;
drop policy if exists accounts_insert_own on public.accounts;
drop policy if exists accounts_update_own on public.accounts;
drop policy if exists accounts_delete_own on public.accounts;
create policy accounts_select_own on public.accounts for select to authenticated using (user_id = auth.uid());
create policy accounts_insert_own on public.accounts for insert to authenticated with check (user_id = auth.uid());
create policy accounts_update_own on public.accounts for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy accounts_delete_own on public.accounts for delete to authenticated using (user_id = auth.uid());

drop trigger if exists accounts_sync_guard on public.accounts;
create trigger accounts_sync_guard before insert or update on public.accounts
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.accounts from anon, public, authenticated;
grant select, insert, update, delete on table public.accounts to authenticated;

-- ---------------------------------------------------------------- entries
create table if not exists public.entries (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists entries_user_updated_idx on public.entries (user_id, updated_at);
create index if not exists entries_user_synced_idx on public.entries (user_id, synced_at);

alter table public.entries enable row level security;
alter table public.entries force row level security;

drop policy if exists entries_select_own on public.entries;
drop policy if exists entries_insert_own on public.entries;
drop policy if exists entries_update_own on public.entries;
drop policy if exists entries_delete_own on public.entries;
create policy entries_select_own on public.entries for select to authenticated using (user_id = auth.uid());
create policy entries_insert_own on public.entries for insert to authenticated with check (user_id = auth.uid());
create policy entries_update_own on public.entries for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy entries_delete_own on public.entries for delete to authenticated using (user_id = auth.uid());

drop trigger if exists entries_sync_guard on public.entries;
create trigger entries_sync_guard before insert or update on public.entries
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.entries from anon, public, authenticated;
grant select, insert, update, delete on table public.entries to authenticated;

-- ---------------------------------------------------------------- rules
create table if not exists public.rules (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists rules_user_updated_idx on public.rules (user_id, updated_at);
create index if not exists rules_user_synced_idx on public.rules (user_id, synced_at);

alter table public.rules enable row level security;
alter table public.rules force row level security;

drop policy if exists rules_select_own on public.rules;
drop policy if exists rules_insert_own on public.rules;
drop policy if exists rules_update_own on public.rules;
drop policy if exists rules_delete_own on public.rules;
create policy rules_select_own on public.rules for select to authenticated using (user_id = auth.uid());
create policy rules_insert_own on public.rules for insert to authenticated with check (user_id = auth.uid());
create policy rules_update_own on public.rules for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy rules_delete_own on public.rules for delete to authenticated using (user_id = auth.uid());

drop trigger if exists rules_sync_guard on public.rules;
create trigger rules_sync_guard before insert or update on public.rules
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.rules from anon, public, authenticated;
grant select, insert, update, delete on table public.rules to authenticated;

-- ---------------------------------------------------------------- goals
create table if not exists public.goals (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists goals_user_updated_idx on public.goals (user_id, updated_at);
create index if not exists goals_user_synced_idx on public.goals (user_id, synced_at);

alter table public.goals enable row level security;
alter table public.goals force row level security;

drop policy if exists goals_select_own on public.goals;
drop policy if exists goals_insert_own on public.goals;
drop policy if exists goals_update_own on public.goals;
drop policy if exists goals_delete_own on public.goals;
create policy goals_select_own on public.goals for select to authenticated using (user_id = auth.uid());
create policy goals_insert_own on public.goals for insert to authenticated with check (user_id = auth.uid());
create policy goals_update_own on public.goals for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy goals_delete_own on public.goals for delete to authenticated using (user_id = auth.uid());

drop trigger if exists goals_sync_guard on public.goals;
create trigger goals_sync_guard before insert or update on public.goals
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.goals from anon, public, authenticated;
grant select, insert, update, delete on table public.goals to authenticated;

-- ---------------------------------------------------------------- settings
create table if not exists public.settings (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists settings_user_updated_idx on public.settings (user_id, updated_at);
create index if not exists settings_user_synced_idx on public.settings (user_id, synced_at);

alter table public.settings enable row level security;
alter table public.settings force row level security;

drop policy if exists settings_select_own on public.settings;
drop policy if exists settings_insert_own on public.settings;
drop policy if exists settings_update_own on public.settings;
drop policy if exists settings_delete_own on public.settings;
create policy settings_select_own on public.settings for select to authenticated using (user_id = auth.uid());
create policy settings_insert_own on public.settings for insert to authenticated with check (user_id = auth.uid());
create policy settings_update_own on public.settings for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy settings_delete_own on public.settings for delete to authenticated using (user_id = auth.uid());

drop trigger if exists settings_sync_guard on public.settings;
create trigger settings_sync_guard before insert or update on public.settings
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.settings from anon, public, authenticated;
grant select, insert, update, delete on table public.settings to authenticated;

-- ---------------------------------------------------------------- habits
create table if not exists public.habits (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists habits_user_updated_idx on public.habits (user_id, updated_at);
create index if not exists habits_user_synced_idx on public.habits (user_id, synced_at);

alter table public.habits enable row level security;
alter table public.habits force row level security;

drop policy if exists habits_select_own on public.habits;
drop policy if exists habits_insert_own on public.habits;
drop policy if exists habits_update_own on public.habits;
drop policy if exists habits_delete_own on public.habits;
create policy habits_select_own on public.habits for select to authenticated using (user_id = auth.uid());
create policy habits_insert_own on public.habits for insert to authenticated with check (user_id = auth.uid());
create policy habits_update_own on public.habits for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy habits_delete_own on public.habits for delete to authenticated using (user_id = auth.uid());

drop trigger if exists habits_sync_guard on public.habits;
create trigger habits_sync_guard before insert or update on public.habits
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.habits from anon, public, authenticated;
grant select, insert, update, delete on table public.habits to authenticated;

-- ---------------------------------------------------------------- habit_logs
create table if not exists public.habit_logs (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists habit_logs_user_updated_idx on public.habit_logs (user_id, updated_at);
create index if not exists habit_logs_user_synced_idx on public.habit_logs (user_id, synced_at);

alter table public.habit_logs enable row level security;
alter table public.habit_logs force row level security;

drop policy if exists habit_logs_select_own on public.habit_logs;
drop policy if exists habit_logs_insert_own on public.habit_logs;
drop policy if exists habit_logs_update_own on public.habit_logs;
drop policy if exists habit_logs_delete_own on public.habit_logs;
create policy habit_logs_select_own on public.habit_logs for select to authenticated using (user_id = auth.uid());
create policy habit_logs_insert_own on public.habit_logs for insert to authenticated with check (user_id = auth.uid());
create policy habit_logs_update_own on public.habit_logs for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy habit_logs_delete_own on public.habit_logs for delete to authenticated using (user_id = auth.uid());

drop trigger if exists habit_logs_sync_guard on public.habit_logs;
create trigger habit_logs_sync_guard before insert or update on public.habit_logs
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.habit_logs from anon, public, authenticated;
grant select, insert, update, delete on table public.habit_logs to authenticated;

-- ---------------------------------------------------------------- spaces
create table if not exists public.spaces (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists spaces_user_updated_idx on public.spaces (user_id, updated_at);
create index if not exists spaces_user_synced_idx on public.spaces (user_id, synced_at);

alter table public.spaces enable row level security;
alter table public.spaces force row level security;

drop policy if exists spaces_select_own on public.spaces;
drop policy if exists spaces_insert_own on public.spaces;
drop policy if exists spaces_update_own on public.spaces;
drop policy if exists spaces_delete_own on public.spaces;
create policy spaces_select_own on public.spaces for select to authenticated using (user_id = auth.uid());
create policy spaces_insert_own on public.spaces for insert to authenticated with check (user_id = auth.uid());
create policy spaces_update_own on public.spaces for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy spaces_delete_own on public.spaces for delete to authenticated using (user_id = auth.uid());

drop trigger if exists spaces_sync_guard on public.spaces;
create trigger spaces_sync_guard before insert or update on public.spaces
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.spaces from anon, public, authenticated;
grant select, insert, update, delete on table public.spaces to authenticated;

-- ---------------------------------------------------------------- boards
create table if not exists public.boards (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists boards_user_updated_idx on public.boards (user_id, updated_at);
create index if not exists boards_user_synced_idx on public.boards (user_id, synced_at);

alter table public.boards enable row level security;
alter table public.boards force row level security;

drop policy if exists boards_select_own on public.boards;
drop policy if exists boards_insert_own on public.boards;
drop policy if exists boards_update_own on public.boards;
drop policy if exists boards_delete_own on public.boards;
create policy boards_select_own on public.boards for select to authenticated using (user_id = auth.uid());
create policy boards_insert_own on public.boards for insert to authenticated with check (user_id = auth.uid());
create policy boards_update_own on public.boards for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy boards_delete_own on public.boards for delete to authenticated using (user_id = auth.uid());

drop trigger if exists boards_sync_guard on public.boards;
create trigger boards_sync_guard before insert or update on public.boards
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.boards from anon, public, authenticated;
grant select, insert, update, delete on table public.boards to authenticated;

-- ---------------------------------------------------------------- tasks
create table if not exists public.tasks (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  data       jsonb       not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);
create index if not exists tasks_user_updated_idx on public.tasks (user_id, updated_at);
create index if not exists tasks_user_synced_idx on public.tasks (user_id, synced_at);

alter table public.tasks enable row level security;
alter table public.tasks force row level security;

drop policy if exists tasks_select_own on public.tasks;
drop policy if exists tasks_insert_own on public.tasks;
drop policy if exists tasks_update_own on public.tasks;
drop policy if exists tasks_delete_own on public.tasks;
create policy tasks_select_own on public.tasks for select to authenticated using (user_id = auth.uid());
create policy tasks_insert_own on public.tasks for insert to authenticated with check (user_id = auth.uid());
create policy tasks_update_own on public.tasks for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy tasks_delete_own on public.tasks for delete to authenticated using (user_id = auth.uid());

drop trigger if exists tasks_sync_guard on public.tasks;
create trigger tasks_sync_guard before insert or update on public.tasks
  for each row execute function public.cashflow_sync_guard();

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.tasks from anon, public, authenticated;
grant select, insert, update, delete on table public.tasks to authenticated;

-- ---------------------------------------------------------------- calendar_feeds
-- Not a synced record: at most one private calendar link per user. Only a hash of the link's token is
-- stored, never the token. Deleting the row (or replacing its hash) switches the old link off.
create table if not exists public.calendar_feeds (
  user_id       uuid        primary key default auth.uid() references auth.users (id) on delete cascade,
  token_hash    text        not null,
  include_notes boolean     not null default false,
  created_at    timestamptz not null default now()
);
create unique index if not exists calendar_feeds_token_hash_idx on public.calendar_feeds (token_hash);

alter table public.calendar_feeds enable row level security;
alter table public.calendar_feeds force row level security;

drop policy if exists calendar_feeds_select_own on public.calendar_feeds;
drop policy if exists calendar_feeds_insert_own on public.calendar_feeds;
drop policy if exists calendar_feeds_update_own on public.calendar_feeds;
drop policy if exists calendar_feeds_delete_own on public.calendar_feeds;
create policy calendar_feeds_select_own on public.calendar_feeds for select to authenticated using (user_id = auth.uid());
create policy calendar_feeds_insert_own on public.calendar_feeds for insert to authenticated with check (user_id = auth.uid());
create policy calendar_feeds_update_own on public.calendar_feeds for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy calendar_feeds_delete_own on public.calendar_feeds for delete to authenticated using (user_id = auth.uid());

-- Start from nothing, then grant exactly the four row operations and no other privilege.
revoke all on table public.calendar_feeds from anon, public, authenticated;
grant select, insert, update, delete on table public.calendar_feeds to authenticated;

-- ---------------------------------------------------------------- calendar function access
-- The calendar-feed Edge Function runs on the server as service_role. That role bypasses Row Level
-- Security but still needs table privileges, which newer projects may not give it by default.
grant select on table public.spaces, public.boards, public.tasks, public.calendar_feeds to service_role;
