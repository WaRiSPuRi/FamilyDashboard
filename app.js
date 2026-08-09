/* ============================================================
   Family Dashboard — app logic
   Works in three progressive modes, decided by config.js:
     • No Supabase  -> to-dos/notes saved locally (this device)
     • Supabase set -> synced across devices + passcode gate
     • Google set   -> Calendar "Up Next" + Photos Picker
   ============================================================ */
(() => {
  "use strict";
  const cfg = window.DASHBOARD_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const hasSupabase = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  const hasGoogle = !!cfg.googleClientId;
  const FAMILY_EMAIL = cfg.familyEmail || "family@dashboard.local";

  let sb = null;          // Supabase client (set after auth)
  const store = {         // in-memory state
    todos: [],
    note: "",
  };

  /* ---------------- Clock & greeting ---------------- */
  function tickClock() {
    const now = new Date();
    let h = now.getHours();
    const m = now.getMinutes();
    const ampm = h >= 12 ? "PM" : "AM";
    let h12 = h % 12; if (h12 === 0) h12 = 12;
    $("clock-time").textContent = `${h12}:${String(m).padStart(2, "0")}`;
    $("clock-ampm").textContent = ampm;

    const hello = h < 12 ? "Good morning," : h < 18 ? "Good afternoon," : "Good evening,";
    $("greeting-hello").textContent = hello;
    $("greeting-name").textContent = cfg.familyName || "Home";
    $("greeting-date").textContent = now.toLocaleDateString(undefined, {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });
  }

  /* ---------------- Weather (Open-Meteo, no key) ---------------- */
  const WMO = {
    0:  ["☀️", "Clear"],       1:  ["🌤️", "Mainly clear"], 2:  ["⛅", "Partly cloudy"],
    3:  ["☁️", "Overcast"],    45: ["🌫️", "Fog"],          48: ["🌫️", "Rime fog"],
    51: ["🌦️", "Light drizzle"], 53: ["🌦️", "Drizzle"],    55: ["🌧️", "Heavy drizzle"],
    56: ["🌧️", "Freezing drizzle"], 57: ["🌧️", "Freezing drizzle"],
    61: ["🌦️", "Light rain"], 63: ["🌧️", "Rain"],         65: ["🌧️", "Heavy rain"],
    66: ["🌧️", "Freezing rain"], 67: ["🌧️", "Freezing rain"],
    71: ["🌨️", "Light snow"], 73: ["🌨️", "Snow"],         75: ["❄️", "Heavy snow"],
    77: ["🌨️", "Snow grains"], 80: ["🌦️", "Rain showers"], 81: ["🌧️", "Rain showers"],
    82: ["⛈️", "Violent showers"], 85: ["🌨️", "Snow showers"], 86: ["❄️", "Snow showers"],
    95: ["⛈️", "Thunderstorm"], 96: ["⛈️", "Thunderstorm"], 99: ["⛈️", "Hailstorm"],
  };
  const wx = (code) => WMO[code] || ["🌡️", "—"];

  async function loadWeather() {
    const loc = cfg.location || {};
    if (loc.latitude == null || loc.longitude == null) return;
    const unit = loc.tempUnit === "celsius" ? "celsius" : "fahrenheit";
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}` +
      `&longitude=${loc.longitude}&current=temperature_2m,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min` +
      `&temperature_unit=${unit}&timezone=auto&forecast_days=5`;
    try {
      const r = await fetch(url);
      const d = await r.json();
      const [emoji, desc] = wx(d.current.weather_code);
      $("weather-temp").textContent = Math.round(d.current.temperature_2m);
      $("weather-desc").textContent = desc;
      $("weather-icon").textContent = emoji;
      $("greeting-weather-emoji").textContent = emoji;
      if (loc.name) $("weather-place").textContent = loc.name;

      const fc = $("weather-forecast");
      fc.innerHTML = "";
      const days = d.daily.time.slice(1, 4); // next 3 days
      days.forEach((iso, i) => {
        const idx = i + 1;
        const [e] = wx(d.daily.weather_code[idx]);
        const dow = new Date(iso + "T00:00").toLocaleDateString(undefined, { weekday: "short" });
        const hi = Math.round(d.daily.temperature_2m_max[idx]);
        const lo = Math.round(d.daily.temperature_2m_min[idx]);
        const el = document.createElement("div");
        el.className = "forecast-day";
        el.innerHTML = `<div class="forecast-dow">${dow}</div>` +
          `<div class="forecast-emoji">${e}</div>` +
          `<div class="forecast-temp">${hi}° / ${lo}°</div>`;
        fc.appendChild(el);
      });
    } catch (e) {
      console.warn("[weather] failed", e);
      $("weather-desc").textContent = "Weather unavailable";
    }
  }

  /* ---------------- To-Do list ---------------- */
  function renderTodos() {
    const ul = $("todo-list");
    ul.innerHTML = "";
    store.todos.forEach((t) => {
      const li = document.createElement("li");
      li.className = "todo-item" + (t.done ? " done" : "");
      const check = document.createElement("button");
      check.className = "todo-check";
      check.setAttribute("aria-label", t.done ? "Mark not done" : "Mark done");
      check.onclick = () => toggleTodo(t);
      const span = document.createElement("span");
      span.className = "todo-text";
      span.textContent = t.text;
      const del = document.createElement("button");
      del.className = "todo-del";
      del.textContent = "×";
      del.setAttribute("aria-label", "Delete task");
      del.onclick = () => deleteTodo(t);
      li.append(check, span, del);
      ul.appendChild(li);
    });
  }

  async function addTodo(text) {
    text = text.trim();
    if (!text) return;
    if (sb) {
      const { data, error } = await sb.from("todos").insert({ text, done: false }).select().single();
      if (error) return console.warn("[todo add]", error);
      store.todos.push(data);
    } else {
      store.todos.push({ id: crypto.randomUUID(), text, done: false });
      saveLocal();
    }
    renderTodos();
  }
  async function toggleTodo(t) {
    t.done = !t.done;
    renderTodos();
    if (sb) await sb.from("todos").update({ done: t.done }).eq("id", t.id);
    else saveLocal();
  }
  async function deleteTodo(t) {
    store.todos = store.todos.filter((x) => x.id !== t.id);
    renderTodos();
    if (sb) await sb.from("todos").delete().eq("id", t.id);
    else saveLocal();
  }

  /* ---------------- Notes ---------------- */
  function renderNote() {
    const body = $("notes-body");
    if (store.note && store.note.trim()) {
      body.textContent = store.note;
      body.classList.remove("placeholder");
    } else {
      body.textContent = "Tap to add a note…";
      body.classList.add("placeholder");
    }
  }
  function startEditNote() {
    const ta = $("notes-edit");
    ta.value = store.note || "";
    $("notes-view").hidden = true;
    ta.hidden = false;
    ta.focus();
  }
  async function saveNote() {
    const ta = $("notes-edit");
    const val = ta.value;
    ta.hidden = true;
    $("notes-view").hidden = false;
    if (val === store.note) return renderNote();
    store.note = val;
    renderNote();
    if (sb) await sb.from("notes").upsert({ id: 1, content: val }).eq("id", 1);
    else saveLocal();
  }

  /* ---------------- Local persistence (no-Supabase mode) ---------------- */
  function saveLocal() {
    localStorage.setItem("fd_todos", JSON.stringify(store.todos));
    localStorage.setItem("fd_note", store.note);
  }
  function loadLocal() {
    try { store.todos = JSON.parse(localStorage.getItem("fd_todos") || "[]"); } catch { store.todos = []; }
    store.note = localStorage.getItem("fd_note") || "";
  }

  /* ---------------- Supabase: data + realtime ---------------- */
  async function loadSupabaseData() {
    const [{ data: todos }, { data: notes }] = await Promise.all([
      sb.from("todos").select("*").order("created_at", { ascending: true }),
      sb.from("notes").select("content").eq("id", 1).maybeSingle(),
    ]);
    store.todos = todos || [];
    store.note = (notes && notes.content) || "";
    renderTodos();
    renderNote();

    sb.channel("fd-todos")
      .on("postgres_changes", { event: "*", schema: "public", table: "todos" }, async () => {
        const { data } = await sb.from("todos").select("*").order("created_at", { ascending: true });
        store.todos = data || []; renderTodos();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, (p) => {
        if (p.new && "content" in p.new) { store.note = p.new.content || ""; renderNote(); }
      })
      .subscribe();
  }

  /* ---------------- Passcode gate (Supabase auth) ---------------- */
  async function initAuthAndData() {
    if (!hasSupabase) {           // local-only mode
      loadLocal(); renderTodos(); renderNote();
      $("footer-hint").textContent = "Saved on this device — connect the backend to sync across phones.";
      return;
    }
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const { data: { session } } = await sb.auth.getSession();
    if (session) { $("gate").hidden = true; await loadSupabaseData(); }
    else showGate();

    sb.auth.onAuthStateChange((_e, s) => {
      if (s) { $("gate").hidden = true; loadSupabaseData(); }
    });
  }
  function showGate() {
    const gate = $("gate");
    gate.hidden = false;
    $("gate-form").onsubmit = async (e) => {
      e.preventDefault();
      const pass = $("gate-input").value.trim();
      $("gate-error").hidden = true;
      const { error } = await sb.auth.signInWithPassword({ email: FAMILY_EMAIL, password: pass });
      if (error) { $("gate-error").hidden = false; $("gate-input").value = ""; }
    };
  }

  /* ---------------- Google: OAuth token ---------------- */
  let tokenClient = null, googleToken = null, googleTokenExp = 0;
  const GOOGLE_SCOPES =
    "https://www.googleapis.com/auth/calendar.readonly " +
    "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";

  function initGoogle() {
    if (!hasGoogle) {
      $("calendar-empty").textContent = "Google Calendar not connected yet.";
      return;
    }
    // Wait for the GIS script.
    const ready = () => window.google && google.accounts && google.accounts.oauth2;
    const start = () => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cfg.googleClientId,
        scope: GOOGLE_SCOPES,
        callback: (resp) => {
          if (resp && resp.access_token) {
            googleToken = resp.access_token;
            googleTokenExp = Date.now() + (resp.expires_in || 3600) * 1000;
            localStorage.setItem("fd_google_connected", "1");
            onGoogleConnected();
          }
        },
      });
      const btn = $("calendar-connect");
      btn.hidden = false;
      btn.onclick = () => tokenClient.requestAccessToken({ prompt: "consent" });
      $("photos-pick").hidden = false;
      $("photos-pick").onclick = () => ensureToken().then(pickPhotos);
      // Try a silent reconnect if they've connected before.
      if (localStorage.getItem("fd_google_connected")) {
        tokenClient.requestAccessToken({ prompt: "" });
      }
    };
    if (ready()) start();
    else { const t = setInterval(() => { if (ready()) { clearInterval(t); start(); } }, 200); }
  }

  function ensureToken() {
    if (googleToken && Date.now() < googleTokenExp - 60000) return Promise.resolve(googleToken);
    return new Promise((resolve) => {
      const prev = tokenClient.callback;
      tokenClient.callback = (resp) => {
        prev(resp);
        resolve(googleToken);
      };
      tokenClient.requestAccessToken({ prompt: "" });
    });
  }

  function onGoogleConnected() {
    $("calendar-connect").hidden = true;
    loadCalendar();
    if (localStorage.getItem("fd_photos_session")) refreshPhotos();
  }

  /* ---------------- Google Calendar ---------------- */
  const DOTS = ["#3b82f6", "#22c55e", "#f59e0b", "#a855f7", "#ef4444", "#06b6d4"];
  async function loadCalendar() {
    const token = await ensureToken();
    if (!token) return;
    const calId = encodeURIComponent(cfg.googleCalendarId || "primary");
    const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events` +
      `?timeMin=${new Date().toISOString()}&maxResults=6&singleEvents=true&orderBy=startTime`;
    try {
      const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      const d = await r.json();
      const list = $("calendar-list");
      list.innerHTML = "";
      if (!d.items || !d.items.length) {
        list.innerHTML = '<p class="muted">Nothing on the calendar. Enjoy the free time! 🎉</p>';
        return;
      }
      d.items.forEach((ev, i) => {
        const start = ev.start.dateTime || ev.start.date;
        const allDay = !ev.start.dateTime;
        const time = allDay ? "All day"
          : new Date(start).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
        const el = document.createElement("div");
        el.className = "event";
        el.innerHTML =
          `<span class="event-dot" style="background:${DOTS[i % DOTS.length]}"></span>` +
          `<span class="event-time">${time}</span>` +
          `<span><span class="event-title">${esc(ev.summary || "(No title)")}</span>` +
          (ev.location ? `<br><span class="event-who">${esc(ev.location)}</span>` : "") +
          `</span>`;
        list.appendChild(el);
      });
    } catch (e) {
      console.warn("[calendar] failed", e);
    }
  }

  /* ---------------- Google Photos Picker ---------------- */
  async function pickPhotos() {
    const token = await ensureToken();
    const r = await fetch("https://photospicker.googleapis.com/v1/sessions", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: "{}",
    });
    const session = await r.json();
    localStorage.setItem("fd_photos_session", session.id);
    window.open(session.pickerUri, "_blank");
    pollPhotos(session.id, (session.pollingConfig && session.pollingConfig.pollInterval) || "3s");
  }
  function pollPhotos(sessionId, interval) {
    const ms = Math.max(2000, parseInt(interval) * 1000 || 3000);
    const tick = async () => {
      const token = await ensureToken();
      const r = await fetch("https://photospicker.googleapis.com/v1/sessions/" + sessionId, {
        headers: { Authorization: "Bearer " + token },
      });
      const s = await r.json();
      if (s.mediaItemsSet) { refreshPhotos(); return; }
      setTimeout(tick, ms);
    };
    setTimeout(tick, ms);
  }
  async function refreshPhotos() {
    const sessionId = localStorage.getItem("fd_photos_session");
    if (!sessionId) return;
    const token = await ensureToken();
    const r = await fetch("https://photospicker.googleapis.com/v1/mediaItems?sessionId=" + sessionId + "&pageSize=24",
      { headers: { Authorization: "Bearer " + token } });
    const d = await r.json();
    const grid = $("photos-grid");
    if (!d.mediaItems || !d.mediaItems.length) return;
    grid.innerHTML = "";
    d.mediaItems.forEach((m) => {
      const base = m.mediaFile && m.mediaFile.baseUrl;
      if (!base) return;
      const img = document.createElement("img");
      img.src = base + "=w600-h450";
      img.loading = "lazy";
      img.alt = "Family photo";
      grid.appendChild(img);
    });
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---------------- Wire up UI ---------------- */
  function wireUI() {
    $("todo-form").onsubmit = (e) => {
      e.preventDefault();
      addTodo($("todo-input").value);
      $("todo-input").value = "";
    };
    $("notes-view").onclick = startEditNote;
    $("notes-edit").onblur = saveNote;
  }

  /* ---------------- Boot ---------------- */
  function boot() {
    tickClock();
    setInterval(tickClock, 1000);
    loadWeather();
    setInterval(loadWeather, 15 * 60 * 1000); // refresh weather every 15 min
    wireUI();
    initAuthAndData();
    initGoogle();

    // Register service worker for installability (PWA) — skip on localhost
    // so development edits are never served stale from cache.
    const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
    if ("serviceWorker" in navigator && !isLocal) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }
  document.addEventListener("DOMContentLoaded", boot);
})();
