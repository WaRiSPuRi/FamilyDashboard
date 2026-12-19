// ── Family Dashboard configuration ──────────────────────────────
// Safe to expose: the Supabase anon key and Google client ID are meant
// to be public (real protection comes from the passcode + Row Level Security).
// Your calendar's secret iCal link is NOT stored here. You paste it into the
// dashboard once (Up Next → Change calendar) and it's kept in Supabase.
window.DASHBOARD_CONFIG = {
  // Who the dashboard greets
  familyName: "Home",

  // Weather (Open-Meteo, no key needed)
  location: {
    name: "Milton, ON",
    latitude: 43.5183,
    longitude: -79.8774,
    tempUnit: "celsius", // "celsius" or "fahrenheit"
  },

  // Supabase (synced to-dos, notes, photos, calendar link + the passcode login)
  supabaseUrl: "https://uxscywuqtbsgnqtseyes.supabase.co",
  supabaseAnonKey: "sb_publishable_hg18OCenfNIDQm6nBAEfgQ_7_rc9o8q",
  familyEmail: "family@family-dashboard.app",
  photosBucket: "family-photos",

  // Google sign-in is only used on phones/laptops to pick photos from
  // Google Photos. The Mirror never needs it.
  googleClientId: "582517876322-jtnp05oduktg2gtnfbp90ms8psagcnup.apps.googleusercontent.com",

  // Mirror (open the site with ?mirror=1)
  mirror: {
    nightDim: { from: 23, to: 6 },  // dim the Mirror between these hours (24 h)
    slideSeconds: 30,               // how long each photo stays up
  },

  // Morning prayers on the Mirror. Fill in once we pick the audio source.
  morningAudio: {
    enabled: false,
    time: "06:30",     // 24-hour HH:MM
    url: "",           // direct link to an .mp3 (or a file next to index.html)
    volume: 0.8,       // 0 to 1
  },
};
