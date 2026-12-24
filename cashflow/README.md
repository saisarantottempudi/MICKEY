# Cashflow

**Live app: https://saisarantottempudi.github.io/MICKEY/** (open the link on your phone or Mac, then see the User manual below).

A personal cashflow tracker for people who live between two currencies (INR and GBP). It runs in the browser as an installable app (PWA) on iPhone, Android, iPad and desktop. Your data lives on your device. Cloud sync is optional and uses a Supabase project that you own.

## What it does

- Accounts: current, savings, pots, fixed deposits, credit cards, pay-later plans with instalments, cash, and shared accounts (Splitwise-style, positive or negative).
- Entries: spend, income and transfers in INR or GBP. Paying a card or a pay-later instalment is a transfer, so net worth is not distorted.
- Forecast: a 90-day projection from your recurring rules, card due dates and instalments. It drives "Safe to spend now" and "Can I afford this?".
- Insights: spend by category, income vs spend by month, savings rate, drill-down into the transactions behind each number.
- Goals, categories you can rename or hide, bill splitting, export/import backups.
- Habits: see the Habits section below.
- Works offline once opened. Exchange rates come from a free public API (api.frankfurter.dev) and can be overridden by hand.

## User manual

### 1. Open the app
1. Go to **https://saisarantottempudi.github.io/MICKEY/** in Safari (iPhone/iPad/Mac) or Chrome / Samsung Internet (Galaxy).
2. Nothing to sign up for. The app opens straight away and starts with an empty book.

### 2. Install it on each device
1. **iPhone / iPad:** open the link in Safari, tap Share, then **Add to Home Screen**, then Add. Open it from the new icon.
2. **Galaxy / Android:** open the link in Chrome or Samsung Internet, open the menu, then **Install app**.
3. **Mac:** in Chrome or Edge click the install icon in the address bar. In Safari choose File > **Add to Dock**.
4. Use the installed icon from now on. It works offline and the phone is less likely to clear its data.

### 3. First-time setup (about 10 minutes)
1. Tap **More > Settings**. Choose **Show amounts in** (INR or GBP; Home also has a currency toggle) and set a **Safety buffer**, the amount you never want to dip below.
2. Optional: tap **Settings > Data > Load demo data** to look around with fake numbers. Use **Clear demo data** before you start for real.
3. Open **Accounts** and tap **Add account**. Add each one: type (current, savings, pot, fixed deposit, credit card, pay-later, cash or shared), currency, and its balance today. For cards and pay-later enter what you owe. Add credit limit, statement and due days if asked.
4. Turn on a PIN (see "Lock the app" below) and, if you want your data on all devices, set up sync (see "Optional: sync").

### 4. Every day
1. Tap the **+** button to add an entry. Choose Spend, Income or Transfer, the amount, account, category and date.
2. **Spend** on a card or pay-later plan raises what you owe. It does not touch your bank until you pay the bill.
3. **Paying a card or instalment** is a **Transfer** from your bank account to the card, so it is never counted as spending twice.
4. **Income** (salary, interest) goes into the account that received it.
5. Moving money between currencies: use Transfer and enter both amounts, so the real rate you got is kept.
6. Made a mistake? Open **Activity**, tap the entry to edit it, or delete it. Most deletes show an Undo.

### 5. The screens
1. **Home:** net worth, Safe to spend now, what you owe and when, the 90-day forecast with its lowest point, goals and today's habits. Tap **Can I afford this?** to test a purchase and a date.
2. **Activity:** search and filter every entry.
3. **Accounts:** balances by group, owed amounts, instalments (tap Pay to record a payment), and each account's history.
4. **Insights** (under More): spending by category, income vs spend by month, and a drill-down to the entries behind each number.
5. **Goals** (under More): target amount, date and progress for things like your move fund.
6. **More:** Insights, Goals, Habits and Settings. Categories and Repeating items (salary, rent, subscriptions) are inside Settings.

### 6. Repeating items
1. Open **More > Settings > Repeating items** and add salary, rent, subscriptions or EMIs once.
2. They show up in the forecast automatically. Nothing is entered for you, so record the real payment when it happens.

### 7. Habits
1. Open **More > Habits**. Tap **Add habit**, pick **Manual** or an automatic money habit.
2. Tick manual habits on Home or the Habits screen. Money habits tick themselves from what you record.

### 8. Lock the app (PIN)
1. Go to **Settings > Security > Set a PIN**. Choose 4 to 8 digits (longer is safer), enter it twice.
2. Choose when it locks: after 30 seconds in the background (default), 1, 5 or 15 minutes, or only on opening. **Lock now** locks it straight away.
3. Set the PIN on each device. It is never sent or stored anywhere else.
4. Forgot it? **Forgot PIN?** erases the app's data on that device only. Sign in to sync or import a backup to get it back.

### 9. Back up
1. **Settings > Data > Export a backup** saves a backup file. On iPhone choose **Save to Files**. Keep the file private.
2. Do this every few weeks, or turn on sync. To restore, use **Import a backup** and pick the file.

### 10. Keep it up to date
When a new version is available the app shows a **Reload** banner. Tap it.

## Habits

A habit tracker lives under More > Habits, with today's habits on Home.

- Manual habits: anything you tick off yourself (a walk, reading), scheduled every day, on set weekdays, or a number of times a week.
- Money habits tick themselves from your entries: no-spend day, log something every day, keep weekly spend under an amount, limit a category per week, save every month (net of withdrawals), no new pay-later plan this month.
- Each habit shows its current and best streak, the last 30 days as a percentage, and a 12-week heatmap. You can tick or untick the last 14 days from the habit's details.
- Habits and ticks are stored, backed up, exported and synced exactly like the rest of your data. If you set up sync before habits existed, run `supabase/schema.sql` again; it only adds the two new tables.

## Privacy

- No accounts, analytics or trackers. No data leaves your device unless you set up sync.
- The only outside request the app makes on its own is the exchange-rate lookup (it reveals your IP address to that service, nothing else).
- Sync, if you enable it, goes only to your own Supabase project, protected by row-level security. Never put a `service_role` / secret key in this app. The app refuses to use one.
- Sign-in is stored in the browser under the site's address. GitHub Pages shares one address across all of a user's Pages sites, so do not publish other Pages sites under the same account, or use a separate account or a custom domain for this app.

## App PIN

Settings > Security can put a 4 to 8 digit PIN in front of the app, so someone who picks up your unlocked device sees a lock screen instead of your money.

- It is a privacy screen, not encryption. The data in the browser stays unencrypted: anyone who can use developer tools on that device can read it or get past the lock.
- It locks whenever the app is opened, and after 30 seconds in the background (or 1, 5 or 15 minutes without use, or only on opening). After five wrong tries you have to wait, up to 15 minutes at a time. Moving the device clock forward and then reloading the app can skip the rest of a wait.
- Longer PINs are safer: the wait after wrong tries slows guessing down, but a 4-digit PIN only has 10,000 combinations.
- The PIN belongs to one device, and you set it in Settings on each one. It is never synced, exported or included in a backup.
- A forgotten PIN can't be recovered. "Forgot PIN?" erases the app's data on that device; you then sign in to sync again or import a backup.

## Back up your data

Without sync, your only copy is the browser's storage. Browsers can clear it (Safari does after about a week without use in a normal tab). Install the app to the Home Screen, export a backup from Settings > Data regularly, or turn on sync.

## Install

Open the deployed address in your browser, then:

- iPhone / iPad (Safari): Share > Add to Home Screen.
- Android (Chrome / Samsung Internet): menu > Install app.
- Mac (Chrome / Edge): the install icon in the address bar. Safari: File > Add to Dock.

## Optional: sync across devices

1. Create a free project at supabase.com.
2. SQL Editor: paste and run `supabase/schema.sql`.
3. Authentication > Users: add your own user (email and password, auto-confirm).
4. Authentication > Sign In / Providers: turn off "Allow new users to sign up".
5. Project Settings > API: copy the Project URL and the anon / publishable key into `js/config.js` (never the secret key), commit, and wait for the deploy.
6. In the app, Settings > Sync: sign in on each device.

## Develop

```
npm ci
npm test          # unit and integration tests
npm start         # local server
npm run precache  # regenerate the offline file list after changing any shipped file
```

Static ES modules, no build step. Node 20 or newer for the tests.

## Deploy (GitHub Pages)

This app lives in the `cashflow/` folder of its parent repository. Push to `main`. In the repository settings, set Pages > Source to "GitHub Actions". The workflow in `.github/workflows/cashflow-pages.yml` at the repository root runs the tests and publishes `index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `icons/` and `js/`.

## Known simplifications

- Category totals and net worth convert at the current rate, not the rate on the day.
- Credit card dues use the whole balance on the due date.
- The forecast uses your recurring rules and a trailing average for other spending.
- This is a personal tool, not financial advice.

## Licence

MIT. See `LICENSE`.
