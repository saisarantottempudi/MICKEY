// Settings > Sync: status, sign in / out, sync now, first-sign-in merge confirmation, setup steps.
// DOM only; the engine is js/sync.js. The email/password form lives in a sheet (re-render rule), and
// the password is never stored by the app: the field is emptied as soon as a sign-in attempt ends.
import { h, icon, openSheet, toast } from './dom.js';
import { uid, errorLine, LAST_KEY } from './entry-sheet-parts.js';
import { THEME_KEY } from './theme.js';
import { SETUP_STEPS } from '../sync-config.js';
import { friendlyError } from '../sync.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const counts = (c) => `${plural(c.accounts, 'account')}, ${plural(c.entries, 'entry', 'entries')}, ${plural(c.rules, 'repeating item')}, ${plural(c.goals, 'goal')} and ${plural(c.habits ?? 0, 'habit')}`;
let lastMerge = null; // {local, remote} while a merge question is open (survives re-renders)

function when(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(d);
  return sameDay ? `today at ${time}` : `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(d)} at ${time}`;
}

// The status row is a live region: screen readers hear "Syncing…", "Synced", problems, etc. as they change.
function infoRow({ ic, title, value, tone }) {
  return h('div', { class: 'set-row is-disabled sync-status', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    h('span', { class: ['set-ico', tone && `is-${tone}`], 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), value && h('span', { class: ['set-value', tone === 'warning' && 'warning'] }, value)));
}

function actionRow({ ic, title, value, onClick, popup = true, danger }) {
  return h('button', { type: 'button', class: ['set-row', danger && 'is-danger'], 'aria-haspopup': popup ? 'dialog' : null, onClick },
    h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon(ic, { size: 20 })),
    h('span', { class: 'set-text' }, h('span', { class: 'set-title' }, title), value && h('span', { class: 'set-value' }, value)),
    popup && h('span', { class: 'set-chev', 'aria-hidden': 'true' }, icon('chevron', { size: 18 })));
}

function setupSteps(open = false) {
  return h('details', { class: 'sync-setup', open },
    h('summary', null, 'Set up sync'),
    h('div', { class: 'sync-setup-body' },
      h('p', null, 'Sync is optional and uses your own free Supabase project. Only you can sign in, and each device keeps working offline. One-time setup:'),
      h('ol', null, SETUP_STEPS.map((s) => h('li', null, s))),
      h('p', { class: 'muted' }, 'The anon public key is meant to be public: your data is protected by Row Level Security and your password, which you type here and Cashflow never stores.'),
      h('p', { class: 'muted' }, 'Sign-in is stored in this browser under this site’s address. For best isolation, use a custom domain for this app.')));
}

/** Rows for the Sync section. ctx: {store, sync, syncConfig}. */
export function syncSection({ sync, syncConfig }) {
  if (!sync) {
    const secret = syncConfig?.reason === 'secret';
    const invalid = secret || syncConfig?.reason === 'invalid';
    return [
      infoRow({
        ic: 'transfer', title: 'Sync not set up',
        value: secret
          ? 'js/config.js holds a service_role or secret key. That key must never be in the app: remove it from the repository now, rotate it in Supabase (Project Settings → API), and use the anon public key instead. Sync stays off until then.'
          : invalid
          ? 'The sync settings in js/config.js aren’t valid. The address must look like https://your-project.supabase.co, with its anon public key. Nothing is sent until that’s fixed.'
          : 'Cashflow works fully on this device. To use it on your other devices too, set up sync below.',
        tone: invalid ? 'warning' : null,
      }),
      setupSteps(),
    ];
  }
  const i = sync.info();
  if (i.pendingMerge && lastMerge) {
    return [
      infoRow({ ic: 'transfer', title: 'Waiting for your answer', value: `Signed in as ${i.email}. Nothing has synced yet.` }),
      actionRow({
        ic: 'repeat', title: 'Review merge',
        value: lastMerge.foreign ? 'This device holds another account’s data.' : 'This device and your cloud copy both have data.',
        onClick: () => openMergeSheet(sync, lastMerge),
      }),
    ];
  }
  if (!i.signedIn) {
    return [
      infoRow({
        ic: 'lock', title: 'Signed out',
        value: i.lastError ?? 'Sign in to keep this device in sync with your others. Your data stays here either way.',
        tone: i.lastError ? 'warning' : null,
      }),
      actionRow({ ic: 'arrow', title: 'Sign in to sync', value: 'Use the email and password you created in Supabase.', onClick: () => openSignInSheet(sync) }),
      setupSteps(),
    ];
  }
  const last = when(i.lastSyncedAt);
  const who = `Signed in as ${i.email}.`;
  const state = {
    // lastError while synced is the notice about invalid rows from the cloud that were ignored.
    synced: i.lastError
      ? { ic: 'alert', title: 'Synced, with a problem', value: `${who} ${i.lastError}${last ? ` Last synced ${last}.` : ''}`, tone: 'warning' }
      : { ic: 'check', title: 'Synced', value: `${who}${last ? ` Last synced ${last}.` : ''}`, tone: 'positive' },
    syncing: { ic: 'repeat', title: 'Syncing…', value: `${who}${last ? ` Last synced ${last}.` : ''}` },
    offline: { ic: 'transfer', title: 'Offline', value: `${who} Changes are saved here and will sync when you’re back online.${last ? ` Last synced ${last}.` : ''}` },
    error: { ic: 'alert', title: 'Sync problem', value: `${i.lastError ?? 'Sync didn’t finish.'}${last ? ` Last synced ${last}.` : ''}`, tone: 'warning' },
  }[i.status];
  return [
    infoRow(state),
    actionRow({
      ic: 'repeat', title: 'Sync now', value: 'Send and fetch changes right away.', popup: false,
      onClick: async () => {
        if (!navigator.onLine) { toast('You’re offline. Changes will sync when you’re back online.'); return; }
        await sync.syncNow();
        const s = sync.info();
        toast(s.status === 'synced' ? (s.lastError ?? 'Everything is in sync') : (s.lastError ?? 'Sync didn’t finish. Cashflow will try again.'));
      },
    }),
    actionRow({
      ic: 'close', title: 'Sign out of sync', value: 'This device stops syncing. Your data stays here.', popup: false,
      onClick: async () => { await sync.signOut(); toast('Signed out of sync. Your data is still on this device.'); },
    }),
  ];
}

export function openSignInSheet(sync) {
  const ids = { email: uid('sync-email'), pw: uid('sync-pw'), err: uid('sync-err') };
  const err = errorLine(ids.err);
  const email = h('input', {
    id: ids.email, class: 'input', type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email',
    autocapitalize: 'off', spellcheck: 'false', required: true, autofocus: true, 'aria-describedby': ids.err, onInput: () => err.clear(),
  });
  const pw = h('input', {
    id: ids.pw, class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', required: true,
    'aria-describedby': ids.err, onInput: () => err.clear(),
  });
  const btn = h('button', { type: 'submit', class: 'btn btn-primary save-btn' }, 'Sign in');
  let busy = false;
  let close = () => {};
  const form = h('form', {
    class: 'entry-form', novalidate: true,
    onSubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const address = email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { err.show('Enter the email address of your Supabase user.', email); return; }
      if (!pw.value) { err.show('Enter your password.', pw); return; }
      if (!navigator.onLine) { err.show('You’re offline. Connect to the internet to sign in.'); return; }
      busy = true;
      btn.setAttribute('aria-disabled', 'true');
      btn.textContent = 'Signing in…';
      const password = pw.value;
      pw.value = ''; // never kept in the page longer than the request
      let result;
      try {
        result = await sync.signIn(address, password);
      } catch (x) {
        busy = false;
        btn.removeAttribute('aria-disabled');
        btn.textContent = 'Sign in';
        err.show(friendlyError(x), x?.code === 'auth' ? pw : null);
        return;
      }
      close();
      if (result.needsConfirm) openMergeSheet(sync, result);
      else toast(sync.info().status === 'error' ? (sync.lastError() ?? 'Signed in, but the first sync didn’t finish.') : 'Signed in. This device is in sync.');
    },
  },
  h('p', { class: 'field-help' }, 'Sign in with the user you created in your Supabase project. Cashflow keeps a sign-in token on this device, never your password.'),
  h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.email }, 'Email'), email),
  h('div', { class: 'field' }, h('label', { class: 'field-label', for: ids.pw }, 'Password'), pw),
  h('div', { class: 'form-foot' }, err.box, btn));
  close = openSheet(form, { title: 'Sign in to sync', onClose: () => { pw.value = ''; } });
  return close;
}

/**
 * First sign-in on a device that already has data, with data in the cloud too: merge, never replace.
 * foreign: the data here belongs to a different account, so the sheet warns and offers to erase first.
 */
export function openMergeSheet(sync, { local, remote, foreign = false }) {
  lastMerge = { local, remote, foreign };
  let decided = false;
  let close = () => {};
  // Never leaves a rejected promise behind (this runs from a click handler): every failure becomes a toast.
  const decide = async (choice) => {
    decided = true;
    lastMerge = null;
    close();
    if (choice === 'merge') {
      try {
        await sync.confirmMerge();
        toast(sync.info().status === 'synced' ? 'Merged. This device is in sync.' : (sync.lastError() ?? 'Merging didn’t finish. Cashflow will try again.'));
      } catch (e) {
        console.warn('merge failed', e?.code ?? e?.name);
        // stale: another tab switched the signed-in user; that session is theirs, so don't sign it out.
        if (e?.code === 'stale') { toast(friendlyError(e)); return; }
        toast('Couldn’t start merging. Nothing was lost; try signing in again.');
        try { await sync.cancelMerge(); } catch { /* signed out locally either way */ }
      }
    } else if (choice === 'erase') {
      try {
        await sync.confirmEraseFirst();
        for (const k of [LAST_KEY, THEME_KEY]) { try { localStorage.removeItem(k); } catch { /* blocked: fine */ } }
        toast(sync.info().status === 'synced' ? 'This device was erased and now shows this account’s data.' : (sync.lastError() ?? 'Erased. The first sync didn’t finish; Cashflow will try again.'));
      } catch (e) {
        if (e?.code === 'stale') { toast(friendlyError(e)); return; }
        toast('Couldn’t erase this device. Nothing was synced.');
        try { await sync.cancelMerge(); } catch { /* signed out locally either way */ }
      }
    } else {
      try { await sync.cancelMerge(); } catch { /* signed out locally either way */ }
      toast('Not signed in. Nothing was changed.');
    }
  };
  const content = foreign
    ? h('div', { class: 'confirm' },
      h('p', null, h('strong', null, 'This device holds another account’s data. Signing in will mix it into this account unless you erase this device first.')),
      h('ul', { class: 'merge-counts' },
        h('li', null, h('strong', null, 'On this device: '), counts(local)),
        h('li', null, h('strong', null, 'In this account: '), counts(remote))),
      h('p', { class: 'muted' }, 'Erasing removes the data from this device only; the other account’s cloud copy stays. Export a backup first if you want a copy of it here.'),
      h('div', { class: 'confirm-actions' },
        h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => decide('cancel') }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-danger', onClick: () => decide('erase') }, 'Erase this device first'),
        h('button', { type: 'button', class: 'btn', onClick: () => decide('merge') }, 'Mix into this account')))
    : h('div', { class: 'confirm' },
      h('p', null, 'This device and your cloud copy both have data. Signing in will ', h('strong', null, 'merge'), ' them, not replace either one.'),
      h('ul', { class: 'merge-counts' },
        h('li', null, h('strong', null, 'On this device: '), counts(local)),
        h('li', null, h('strong', null, 'In the cloud: '), counts(remote))),
      h('p', { class: 'muted' }, 'For each record, the most recent change wins. Records that exist on only one side are kept and copied to the other. Export a backup first if you want a copy of how things are now.'),
      h('div', { class: 'confirm-actions' },
        h('button', { type: 'button', class: 'btn', autofocus: true, onClick: () => decide('cancel') }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-primary', onClick: () => decide('merge') }, 'Merge and sync')));
  // Another tab signed in or out (or re-owned the device): the question is dropped, so is the sheet.
  const unsub = sync.subscribe(() => {
    if (decided || sync.info().pendingMerge) return;
    decided = true;
    lastMerge = null;
    unsub();
    close();
    toast(friendlyError({ code: 'stale' }));
  });
  // Closing the sheet any other way (Esc, backdrop, Back) leaves the question open; Review merge reopens it.
  close = openSheet(content, {
    title: foreign ? 'Another account’s data is on this device' : 'Merge with your cloud copy?',
    onClose: () => { unsub(); if (!decided) lastMerge = { local, remote, foreign }; },
  });
  return close;
}
