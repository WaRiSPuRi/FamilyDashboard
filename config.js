// ── Family Dashboard configuration ──────────────────────────────
// Values get filled in as we connect each piece. Safe to expose:
// the Supabase anon key and Google client ID are meant to be public
// (real protection comes from the passcode + Row Level Security).
window.DASHBOARD_CONFIG = {
  // Who the dashboard greets
  familyName: "Home",

  // Weather location (Open-Meteo, no key needed). Change to your home.
  location: {
    name: "New York, NY",
    latitude: 40.7128,
    longitude: -74.006,
    tempUnit: "fahrenheit", // "fahrenheit" or "celsius"
  },

  // Supabase (backend for synced to-dos + notes, and the passcode login)
  supabaseUrl: "https://uxscywuqtbsgnqtseyes.supabase.co",
  supabaseAnonKey: "sb_publishable_hg18OCenfNIDQm6nBAEfgQ_7_rc9o8q",
  familyEmail: "family@family-dashboard.app",

  // Google (added in the Google Cloud step) — Calendar + Photos Picker
  googleClientId: "",
  googleCalendarId: "primary",
};
