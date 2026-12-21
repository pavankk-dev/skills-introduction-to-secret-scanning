// Fill these in from Supabase: Project Settings -> API Keys (and Data API for the URL).
// Leave both empty to run in LOCAL MODE (data stays in this browser only).
//
// The publishable key (sb_publishable_...) is safe to put in a web page:
// Row Level Security in schema.sql keeps every user's rows private.
// NEVER put the secret key (sb_secret_...) or the legacy service_role key here.
window.TRACKER_CONFIG = {
  SUPABASE_URL: '',            // e.g. 'https://abcdefghijkl.supabase.co'
  SUPABASE_KEY: '',            // e.g. 'sb_publishable_...' (or the legacy anon key)
  DAILY_LIMIT_MINUTES: 30,     // your target: maximum minutes lost per working day
};
