/* ============================================================
   GET /api/calendar  — "Up Next" events for the dashboard.

   Reads your Google Calendar's *secret iCal address* on the server,
   so the Mirror never needs a Google login. The address is saved from
   the dashboard (Up Next → Change calendar) into the Supabase
   `settings` table, which only the signed-in family can read.
   Optional fallback: a GOOGLE_ICAL_URL environment variable in Vercel.
   ============================================================ */
import ical from "node-ical";

const SUPABASE_URL = process.env.SUPABASE_URL || "https://uxscywuqtbsgnqtseyes.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable_hg18OCenfNIDQm6nBAEfgQ_7_rc9o8q";
const HOME_TZ = process.env.HOME_TIMEZONE || "America/Toronto";
const DAYS_AHEAD = 21;
const MAX_EVENTS = 12;

const text = (v) => (v && typeof v === "object" && "val" in v ? v.val : v) || "";
const dayString = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const ymdUTC = (d) => d.toISOString().slice(0, 10);

// The family's saved calendar links. Reading them with the caller's own token
// also proves they're signed in (Row Level Security returns nothing otherwise).
async function savedUrls(auth) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/settings?key=eq.ical_urls&select=value`, {
    headers: { apikey: SUPABASE_KEY, Authorization: auth },
  });
  if (r.status === 401 || r.status === 403) return { denied: true };
  if (!r.ok) throw new Error(`settings lookup failed (${r.status})`);
  const rows = await r.json();
  const v = rows[0]?.value;
  return { urls: Array.isArray(v) ? v : [] };
}

export async function getEvents(urls, now = new Date()) {
  const from = new Date(now.getTime() - 36 * 3600 * 1000);
  const to = new Date(now.getTime() + DAYS_AHEAD * 24 * 3600 * 1000);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: HOME_TZ }).format(now); // YYYY-MM-DD
  const out = [];

  const feeds = await Promise.all(urls.map(async (url, i) => {
    const res = await fetch(url.replace(/^webcal:/i, "https:"), { headers: { "User-Agent": "family-dashboard" } });
    if (!res.ok) throw new Error(`Calendar ${i + 1} returned ${res.status}. Check the link.`);
    return { i, data: ical.sync.parseICS(await res.text()) };
  }));

  for (const { i, data } of feeds) {
    for (const ev of Object.values(data)) {
      if (!ev || ev.type !== "VEVENT" || !ev.start) continue;
      if (ev.recurrenceid) continue; // overrides are applied through their base event
      if (String(ev.status || "").toUpperCase() === "CANCELLED") continue;

      for (const inst of ical.expandRecurringEvent(ev, { from, to, expandOngoing: true })) {
        if (String(inst.event?.status || "").toUpperCase() === "CANCELLED") continue;
        const allDay = !!inst.isFullDay;
        const start = new Date(inst.start);
        const end = inst.end ? new Date(inst.end) : start;
        let startOut;
        if (allDay) {
          // node-ical gives all-day dates as local midnight; read them as plain dates.
          const s = dayString(start), e = dayString(end);
          if (e <= today && s !== today) continue; // finished (end date is exclusive)
          startOut = s;
        } else {
          if (end.getTime() < now.getTime()) continue; // already over
          startOut = start.toISOString();
        }
        out.push({
          title: text(inst.summary) || "(No title)",
          location: text(inst.event?.location),
          allDay,
          start: startOut,
          calendar: i,
          sort: allDay ? Date.parse(startOut + "T00:00:00Z") : start.getTime(),
        });
      }
    }
  }
  out.sort((a, b) => a.sort - b.sort);
  return out.slice(0, MAX_EVENTS).map(({ sort, ...e }) => e);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Sign in with the family passcode first." });
  }
  try {
    const saved = await savedUrls(auth);
    if (saved.denied) return res.status(401).json({ error: "Sign in with the family passcode first." });
    let urls = saved.urls;
    if (!urls.length && process.env.GOOGLE_ICAL_URL) {
      urls = process.env.GOOGLE_ICAL_URL.split(",").map((s) => s.trim()).filter(Boolean);
    }
    if (!urls.length) return res.status(200).json({ events: [], needsSetup: true });
    const events = await getEvents(urls);
    return res.status(200).json({ events, calendars: urls.length });
  } catch (e) {
    console.error("[calendar]", e);
    return res.status(502).json({ error: e.message || "Couldn't read the calendar." });
  }
}
