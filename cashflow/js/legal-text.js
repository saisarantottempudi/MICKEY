// Wording of the privacy, cookie and terms pages. Pure data. Keep it true to the code: a new outside
// service, or a new name saved in browser storage, has to be added here (tests/legal.test.js checks).
export const UPDATED = '26 December 2026';

// Each section: [heading, ...paragraphs]. A paragraph that is an array is a bulleted list.
export const LEGAL_PAGES = {
  privacy: {
    title: 'Privacy policy',
    sections: [
      ['Who this is',
        'MICKEY is a free personal project for tracking money, habits and to-dos. It is not a business and sells nothing. To ask about your data, open an issue on the project’s public code repository. Issues are public, so don’t put personal details in one.'],
      ['What you enter, and where it stays',
        'Accounts, amounts, goals, habits, to-dos and settings are saved in your browser on your own device. There are no analytics, no advertising and no tracking. Unless sync is set up and you sign in, what you enter is not sent anywhere.'],
      ['Outside services',
        ['GitHub Pages hosts the app. Like any web host, GitHub receives your IP address and browser details when the app loads.',
          'api.frankfurter.dev supplies the pound-to-rupee rate. The request carries no money data, but that service sees your IP address.',
          'Supabase is used only for optional sync. After you sign in, your records and your email address are held in the Supabase project this copy of the app is set up with. Whoever runs that project can see them. Only accounts its owner creates can sign in.',
          'A calendar link, only if you create one, lets anyone who has its address read your dated tasks, including notes if you turn notes on. Apple or another calendar service then fetches them. Revoke the link in Settings to stop it.'],
        'These services may process data outside your country.'],
      ['Why data is used, and for how long',
        'Data is used only to make the app work and, if you sign in, to sync your devices. Under UK and EU data protection law the basis for sync is providing the service you ask for. Data stays on your device until you erase it. Synced records, including ones you delete in the app, stay in the Supabase project until its owner removes them.'],
      ['Your choices and rights',
        ['See or take a copy: Settings, Data, Export a backup.',
          'Remove it from this device: Settings, Data, Erase all data on this device.',
          'Remove synced copies: delete the rows, or the whole project, in Supabase.',
          'You may ask to access, correct or delete personal data about you, or object to its use.',
          'In the UK you can complain to the Information Commissioner’s Office at ico.org.uk. Elsewhere, contact your local data protection authority.']],
      ['Children', 'MICKEY is not aimed at children.'],
    ],
  },
  cookies: {
    title: 'Cookie and storage policy',
    sections: [
      ['No cookies', 'MICKEY sets no cookies and uses no tracking or advertising technology.'],
      ['What is saved in your browser',
        'These are needed for the app to work or to remember a choice you made, so there is no consent banner:',
        ['IndexedDB: the records you enter.',
          'Cache storage: the app’s own files and the last exchange rate, so it works offline.',
          'cashflow.theme: light or dark choice.',
          'cashflow.lastAccount: the account you used last.',
          'cashflow.lastExportAt, cashflow.backupSnoozedUntil: backup reminders.',
          'cashflow.persisted: whether the browser agreed to keep your data.',
          'cashflow.pin, cashflow.pinAttempts, cashflow.pinAutoLock: the optional PIN lock. The PIN itself is not saved, only a salted hash.',
          'cashflow.sync.session and other cashflow.sync. entries: your sign-in token and sync progress, only if you use sync.']],
      ['Removing them', 'Clearing this site’s data in your browser removes all of the above, including your records. Export a backup first.'],
    ],
  },
  terms: {
    title: 'Terms of use',
    sections: [
      ['Using MICKEY', 'MICKEY is free. By using it you agree to these terms. If you don’t agree, please don’t use it.'],
      ['Not financial advice', 'Figures such as safe to spend and forecasts are estimates worked out from what you type. Exchange rates may be out of date. Check with your bank before relying on any figure. Nothing here is financial, tax or legal advice.'],
      ['Your responsibility', 'Keep your own backups, protect your devices, and keep any calendar link private. The PIN lock hides the screen; it does not encrypt your data.'],
      ['No warranty and liability', 'MICKEY is provided as it is, without any promise that it is error free or always available. As far as the law allows, its author is not liable for loss that comes from using it. Nothing in these terms limits liability that cannot be limited by law, or your legal rights as a consumer.'],
      ['Payments and refunds', 'Nothing is sold and no payment is taken, so there is nothing to refund.'],
      ['Code', 'The code is shared under the MIT licence in the project repository.'],
      ['Changes', 'These pages may change. The date above shows the latest version.'],
    ],
  },
};
