# calendar-feed: the private calendar link

A small function that runs in **your own** Supabase project. Apple Calendar asks it for your dated to-dos through a private address, and it answers with a calendar. It only reads; it can't change anything.

You paste one file, `index.ts`, into the Supabase dashboard. Set up sync first (see the main `README.md`).

## Set it up (about 10 minutes, once)

### 1. Update the database
1. In the Supabase dashboard open **SQL Editor > New query**, paste the whole of `supabase/schema.sql` and press **Run**. Running it again is safe: it only adds what is missing.
2. In a new query, check that the function may read the four tables it needs:

   ```sql
   select t as table_name, has_table_privilege('service_role', 'public.' || t, 'select') as can_read
   from unnest(array['spaces', 'boards', 'tasks', 'calendar_feeds']) as t;
   ```

   All four rows must say `true`. An error such as "relation does not exist" means step 1 didn't finish.

### 2. Create the function
1. Open **Edge Functions** and choose to deploy a new function with the **editor** in the dashboard.
2. Name it exactly `calendar-feed`. The name is part of the address.
3. Delete the example code. Open `index.ts` from this folder, copy **all** of it, and paste it in.

### 3. Turn off "Verify JWT"
1. In the function's settings, turn **off** the setting called **Verify JWT** (or "Enforce JWT verification", or "Verify JWT with legacy secret"). If you only see it after deploying, deploy first and then turn it off.
2. After every later deploy, check that it is still off.

Why: with it on, Supabase refuses any request without a sign-in header, and Apple Calendar can't send one.

Why that is safe here: the function does its own check. The address holds a random 256-bit token that can't be guessed. Only a hash of it is stored, so the database doesn't reveal it. A wrong, old or missing token always gets the same "Not found". The function only reads, and you can revoke the link at any time. What remains is that **anyone you give the address to can read your dated tasks**, so treat it like a password.

### 4. Keys: there is nothing to paste
The function uses two values, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Supabase provides both to every Edge Function by itself.

1. To check, open **Edge Functions > Secrets**. Both names should be listed among the default secrets.
2. Only if `SUPABASE_SERVICE_ROLE_KEY` is missing, or the function's logs say it is refused (401): add a secret of your own on that same page.
   - Name, exactly: `FEED_SERVICE_KEY`
   - Value: the service role key (or a secret key) from **Project Settings > API Keys**. Copy it there and paste it straight into the Secrets page.
   - The function uses it only when the usual key is missing or refused.
3. Such a key opens your whole database. **Never** put it in the code, this repository, the app, a chat or an email. The dashboard's Secrets page is the only place for it.

### 5. Deploy
Press **Deploy** and wait until the function is shown as active.

### 6. Test it
1. Open this in a browser, with your own project's address: `https://<your project ref>.supabase.co/functions/v1/calendar-feed?t=wrong`
2. You should see **Not found.** That means the function runs and refuses a bad token.
3. Anything else: see Troubleshooting.

### 7. Create the link and subscribe
1. In the app, open **Settings > Calendar > Create calendar link**, choose whether to include notes, and press **Create link**. The address is shown **once**. Press **Copy link**.
2. Paste it into your calendar app as below, not into a browser: a browser keeps addresses in its history. If you do want to look at the calendar in a browser, use a private window.
3. **iPhone or iPad:** Settings > Calendar > Accounts > Add Account > Other > **Add Subscribed Calendar**, then paste the address. On newer versions Calendar is under Settings > Apps, and Accounts is called Calendar Accounts.
4. **Mac:** Calendar > File > **New Calendar Subscription**, then paste the address. Set Auto-refresh to the shortest time you want. If you choose iCloud as the location, your other Apple devices get it too, so don't also add it there.
5. **Open in Calendar** in the app is only a convenience. It uses a `webcal://` address, and the first request may then go over plain http, where others on the network could read the address. If you use it, open the subscription's info in Calendar and check that its address starts with `https://`. If it doesn't, or you think it was fetched over http, delete the subscription, press **Regenerate link**, and subscribe by pasting the new address.

### 8. Turn it off
- **Settings > Calendar > Revoke link** ends the link at once, on every device. Then delete the subscription in Apple Calendar, which may keep showing what it already has.
- **Regenerate link** makes a new address and ends the old one. Use it if you lost the address or shared it by mistake.
- To remove everything, delete the function in the dashboard too.

## Troubleshooting

| What you see | Likely reason | What to do |
|---|---|---|
| "Not found." with your real link | The link was revoked or regenerated, or part of the address is missing | Regenerate it in the app, and copy the whole address |
| `401`, or a message about a missing authorization header | Verify JWT is on | Step 3 |
| A "function not found" message from Supabase | The function isn't deployed, or has another name | Step 2: the name must be `calendar-feed` |
| "Something went wrong." | The function can't read the database | Open the function's **Logs**. "could not read" with 401: the key isn't accepted, for example because the legacy API keys were disabled (step 4, `FEED_SERVICE_KEY`). "neither … is set": also step 4. With 403 or 404: step 1 |
| The app says the calendar table is missing | `schema.sql` is from before to-dos | Step 1 |
| The calendar is there but empty | No task has a date, it hasn't synced yet, or its board or space is archived. Demo tasks and tasks done more than 7 days ago are left out | Add a date, then press **Sync now** in the app |
| Changes don't show up | Apple refreshes on its own schedule, about every 15 minutes or longer | Mac: View > Refresh Calendars. iPhone: pull down in the Calendars list |
| Every task twice after regenerating | The old subscription is still there | Delete the old subscription |
| Every task twice on one device | It is subscribed through iCloud and again on the device | Delete one of the two |

## Good to know
- One way only: changing an event in Apple Calendar changes nothing in the app.
- An event holds the title, date and time, board and space name, and priority. Notes are added only if you turn on **Include notes**.
- Times have no time zone: 18:00 is 18:00 wherever you are. Timed tasks last 30 minutes.
- At most 2000 tasks and about 2 MB. Beyond that the oldest dates are left out.
- The function's own log lines say only which step failed. Supabase's request logs, which people with access to your project may be able to see, may show full addresses, link included. Regenerate the link if you give someone access to the project.

## Changing the code
`index.ts` is generated; don't edit it. The parts are `ics.js` (a copy of `js/ics.js`), `handler.js` and `serve.js`:

```
node scripts/sync-ics.mjs        # after changing js/ics.js
node scripts/build-function.mjs  # after changing any part
npm test
```

Then paste and deploy `index.ts` again.
