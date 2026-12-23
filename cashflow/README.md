# Cashflow

A personal cashflow tracker for people who live between two currencies (INR and GBP). It runs in the browser as an installable app (PWA) on iPhone, Android, iPad and desktop. Your data lives on your device. Cloud sync is optional and uses a Supabase project that you own.

## What it does

- Accounts: current, savings, pots, fixed deposits, credit cards, pay-later plans with instalments, cash, and shared accounts (Splitwise-style, positive or negative).
- Entries: spend, income and transfers in INR or GBP. Paying a card or a pay-later instalment is a transfer, so net worth is not distorted.
- Forecast: a 90-day projection from your recurring rules, card due dates and instalments. It drives "Safe to spend now" and "Can I afford this?".
- Insights: spend by category, income vs spend by month, savings rate, drill-down into the transactions behind each number.
- Goals, categories you can rename or hide, bill splitting, export/import backups.
- Habits: see the Habits section below.
- Works offline once opened. Exchange rates come from a free public API (api.frankfurter.dev) and can be overridden by hand.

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
