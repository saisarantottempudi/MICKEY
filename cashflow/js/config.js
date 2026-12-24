// Sync settings. Leave both empty to keep Cashflow fully local (no network calls for sync).
//
// To turn sync on, paste YOUR project's values from Supabase: Project Settings -> API ->
// "Project URL" (https://<project-ref>.supabase.co) and the "anon public" key (or "publishable" key).
// NEVER the service_role / secret key: it bypasses all security and this repo is public (the app
// refuses it and CI fails if one is committed). The anon key is public
// by design: it only identifies the project. Your data is protected by Row Level Security
// (supabase/schema.sql) and your own email + password, which are typed into the app and never stored
// here. Any URL that isn't https://<project-ref>.supabase.co is refused (js/sync-config.js).
export const SUPABASE_URL = 'https://zqhqcvnbokydhzfhkmsv.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_IZcGWJTluWeDLSAUyYbOFA_k5-YoGWY';
