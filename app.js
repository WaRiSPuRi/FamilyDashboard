/* ============================================================
   Family Dashboard — app logic
   Modes, decided by config.js and the URL:
     • No Supabase   -> to-dos/notes saved on this device only
     • Supabase set  -> synced across devices + passcode gate,
                        photos and the calendar link kept in Supabase
     • /api/calendar -> "Up Next" from your calendar's iCal link
     • Google set    -> phones/laptops can add photos from Google Photos
     • ?mirror=1     -> the wall Mirror: dark, read-only, full screen
   ============================================================ */
(() => {
  "use strict";
  const cfg = window.DASHBOARD_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const hasSupabase = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  const hasGoogle = !!cfg.googleClientId;
  const FAMILY_EMAIL = cfg.familyEmail || "family@dashboard.local";
  const BUCKET = cfg.photosBucket || "family-photos";
  const PARAMS = new URLSearchParams(location.search);
  const MIRROR = PARAMS.has("mirror");
  const EMBED = PARAMS.has("embed");   // shown inside Mirror Hands
  const MCFG = cfg.mirror || {};

  let sb = null;            // Supabase client
  let dataLoaded = false;   // stops double loads / duplicate realtime channels
  let channel = null;
  const store = { todos: [], note: "" };

  const uuid = () =>
    (crypto.randomUUID && crypto.randomUUID()) ||
    "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---------------- Status line ---------------- */
  function showStatus(msg, err, keep) {
    if (err) console.warn("[dashboard]", msg, err);
    $("footer-hint").textContent = msg;
    clearTimeout(showStatus.t);
    if (!keep) showStatus.t = setTimeout(() => ($("footer-hint").textContent = ""), 10000);
  }

  /* ---------------- Clock & greeting ---------------- */
  function tickClock() {
    const now = new Date();
    const h = now.getHours();
    let h12 = h % 12; if (h12 === 0) h12 = 12;
    $("clock-time").textContent = `${h12}:${String(now.getMinutes()).padStart(2, "0")}`;
    $("clock-ampm").textContent = h >= 12 ? "PM" : "AM";
    $("greeting-hello").textContent = h < 12 ? "Good morning," : h < 18 ? "Good afternoon," : "Good evening,";
    $("greeting-name").textContent = cfg.familyName || "Home";
    $("greeting-date").textContent = now.toLocaleDateString(undefined, {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });
    if (MIRROR) {
      const n = MCFG.nightDim;
      const dim = n && (n.from > n.to ? (h >= n.from || h < n.to) : (h >= n.from && h < n.to));
      document.body.classList.toggle("night", !!dim);
    }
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
    const unit = loc.tempUnit === "fahrenheit" ? "fahrenheit" : "celsius";
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}` +
      `&longitude=${loc.longitude}&current=temperature_2m,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min` +
      `&temperature_unit=${unit}&timezone=auto&forecast_days=5`;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      const [emoji, desc] = wx(d.current.weather_code);
      $("weather-temp").textContent = Math.round(d.current.temperature_2m);
      $("weather-desc").textContent = desc;
      $("weather-icon").textContent = emoji;
      $("greeting-weather-emoji").textContent = emoji;
      if (loc.name) $("weather-place").textContent = loc.name;

      const fc = $("weather-forecast");
      fc.innerHTML = "";
      d.daily.time.slice(1, 4).forEach((iso, i) => {
        const idx = i + 1;
        const [e] = wx(d.daily.weather_code[idx]);
        const dow = new Date(iso + "T00:00").toLocaleDateString(undefined, { weekday: "short" });
        const el = document.createElement("div");
        el.className = "forecast-day";
        el.innerHTML = `<div class="forecast-dow">${dow}</div>` +
          `<div class="forecast-emoji">${e}</div>` +
          `<div class="forecast-temp">${Math.round(d.daily.temperature_2m_max[idx])}° / ` +
          `${Math.round(d.daily.temperature_2m_min[idx])}°</div>`;
        fc.appendChild(el);
      });
    } catch (e) {
      console.warn("[weather] failed", e);
      $("weather-desc").textContent = "Weather unavailable, retrying soon";
    }
  }

  /* ---------------- To-Do list ---------------- */
  function renderTodos() {
    const ul = $("todo-list");
    ul.innerHTML = "";
    const list = MIRROR ? store.todos.filter((t) => !t.done) : store.todos;
    if (!list.length) {
      ul.innerHTML = `<li class="muted">${MIRROR ? "Nothing to do. Nice!" : "No tasks yet. Add one below."}</li>`;
      return;
    }
    list.forEach((t) => {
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
      if (error) return showStatus("Couldn't add that task. Check your connection and try again.", error);
      if (!store.todos.some((x) => x.id === data.id)) store.todos.push(data);
    } else {
      store.todos.push({ id: uuid(), text, done: false });
      saveLocal();
    }
    renderTodos();
  }
  async function toggleTodo(t, fromHands) {
    if (MIRROR && !fromHands) return;
    t.done = !t.done;
    renderTodos();
    if (sb) {
      const { error } = await sb.from("todos").update({ done: t.done }).eq("id", t.id);
      if (error) { t.done = !t.done; renderTodos(); showStatus("Couldn't update that task.", error); }
    } else saveLocal();
  }
  async function deleteTodo(t) {
    if (MIRROR) return;
    const before = store.todos;
    store.todos = store.todos.filter((x) => x.id !== t.id);
    renderTodos();
    if (sb) {
      const { error } = await sb.from("todos").delete().eq("id", t.id);
      if (error) { store.todos = before; renderTodos(); showStatus("Couldn't delete that task.", error); }
    } else saveLocal();
  }

  /* ---------------- Notes ---------------- */
  function renderNote() {
    const body = $("notes-body");
    if (store.note && store.note.trim()) {
      body.textContent = store.note;
      body.classList.remove("placeholder");
    } else {
      body.textContent = MIRROR ? "No notes today." : "Tap to add a note…";
      body.classList.add("placeholder");
    }
  }
  function startEditNote() {
    if (MIRROR) return;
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
    const prev = store.note;
    store.note = val;
    renderNote();
    if (sb) {
      const { error } = await sb.from("notes").upsert({ id: 1, content: val });
      if (error) { store.note = prev; renderNote(); showStatus("Couldn't save the note.", error); }
    } else saveLocal();
  }

  /* ---------------- Local persistence (no-Supabase mode) ---------------- */
  function saveLocal() {
    try {
      localStorage.setItem("fd_todos", JSON.stringify(store.todos));
      localStorage.setItem("fd_note", store.note);
    } catch (e) { console.warn("[local save]", e); }
  }
  function loadLocal() {
    try { store.todos = JSON.parse(localStorage.getItem("fd_todos") || "[]"); } catch { store.todos = []; }
    try { store.note = localStorage.getItem("fd_note") || ""; } catch { store.note = ""; }
  }

  /* ---------------- Supabase: data + realtime ---------------- */
  async function reloadTodos() {
    const { data, error } = await sb.from("todos").select("*").order("created_at", { ascending: true });
    if (error) return showStatus("Couldn't load tasks.", error);
    store.todos = data || [];
    renderTodos();
  }
  async function loadSupabaseData() {
    if (dataLoaded) return;
    dataLoaded = true;
    const [, notesRes] = await Promise.all([
      reloadTodos(),
      sb.from("notes").select("content").eq("id", 1).maybeSingle(),
    ]);
    if (notesRes.error) showStatus("Couldn't load notes.", notesRes.error);
    store.note = (notesRes.data && notesRes.data.content) || "";
    renderNote();

    channel = sb.channel("fd-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "todos" }, reloadTodos)
      .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, (p) => {
        if (p.new && "content" in p.new) { store.note = p.new.content || ""; renderNote(); }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "settings" }, (p) => {
        const key = (p.new && p.new.key) || (p.old && p.old.key);
        if (key === "ical_urls") loadCalendar();
        if (key === "photos_version") loadPhotos();
      })
      .subscribe();

    loadCalendar();
    loadPhotos();
  }

  /* ---------------- Passcode gate (Supabase auth) ---------------- */
  function initAuthAndData() {
    if (!hasSupabase || !window.supabase || !window.supabase.createClient) {
      loadLocal(); renderTodos(); renderNote();
      $("calendar-list").innerHTML = '<p class="muted">The calendar needs the family sync. Reload to retry.</p>';
      showStatus(hasSupabase
        ? "Sync is offline (couldn't load Supabase). Showing this device's copy."
        : "Saved on this device. Connect the backend to sync across phones.", null, true);
      return;
    }
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    // INITIAL_SESSION fires right away, so this one listener covers
    // "already signed in", "just signed in" and token refreshes.
    sb.auth.onAuthStateChange((event, session) => {
      if (session) {
        $("gate").hidden = true;
        setTimeout(loadSupabaseData, 0); // run outside Supabase's auth lock
      } else if (event === "SIGNED_OUT" || event === "INITIAL_SESSION") {
        dataLoaded = false;
        if (channel) { sb.removeChannel(channel); channel = null; }
        showGate();
      }
    });
  }
  function showGate() {
    $("gate").hidden = false;
    setTimeout(() => $("gate-input").focus(), 50);
    $("gate-form").onsubmit = async (e) => {
      e.preventDefault();
      const pass = $("gate-input").value.trim();
      $("gate-error").hidden = true;
      const { error } = await sb.auth.signInWithPassword({ email: FAMILY_EMAIL, password: pass });
      if (error) { $("gate-error").hidden = false; $("gate-input").value = ""; }
    };
  }

  async function authHeader() {
    if (!sb) return null;
    const { data: { session } } = await sb.auth.getSession();
    return session ? "Bearer " + session.access_token : null;
  }

  /* ---------------- Calendar (iCal link, read by /api/calendar) ---------------- */
  const CAL_COLORS = ["#6ea8ff", "#5fd39a", "#f5b94c", "#c48bff", "#ff7b7b", "#4fd0e0"];
  let calTimer = null;

  function dayLabel(d) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    const diff = Math.round((x - today) / 86400000);
    if (diff <= 0) return "Today";
    if (diff === 1) return "Tomorrow";
    return x.toLocaleDateString(undefined, { weekday: "short" });
  }

  async function loadCalendar() {
    const list = $("calendar-list");
    clearTimeout(calTimer);
    calTimer = setTimeout(loadCalendar, 5 * 60 * 1000); // keep it fresh
    try {
      const auth = await authHeader();
      if (!auth) return; // the gate is up; we'll load after sign-in
      const r = await fetch(cfg.calendarEndpoint || "/api/calendar",
        { headers: { Authorization: auth }, cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "HTTP " + r.status);

      $("calendar-change").hidden = MIRROR || !!d.needsSetup;
      if (d.needsSetup) {
        if (MIRROR) {
          list.innerHTML = '<p class="muted">Add your calendar from your phone: Up Next → Add calendar.</p>';
        } else {
          list.innerHTML = "";
          openCalendarSetup(false);
        }
        return;
      }
      renderAgenda(d.events || []);
    } catch (e) {
      console.warn("[calendar] failed", e);
      if (!list.querySelector(".day")) {
        list.innerHTML = `<p class="muted">Calendar unavailable: ${esc(e.message)}</p>`;
      }
    }
  }

  function renderAgenda(events) {
    const list = $("calendar-list");
    list.innerHTML = "";
    const days = [];
    const byKey = {};
    events.forEach((ev) => {
      ev.when = ev.allDay ? new Date(ev.start + "T00:00") : new Date(ev.start);
      const key = ev.when.toDateString();
      if (!(key in byKey)) { byKey[key] = days.length; days.push({ start: ev.when, items: [] }); }
      days[byKey[key]].items.push(ev);
    });
    const show = days.slice(0, MIRROR ? 5 : 4);
    if (!show.length) {
      list.innerHTML = '<p class="muted">Nothing coming up. Enjoy the free time! 🎉</p>';
      return;
    }
    show.forEach((day) => {
      const date = day.start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const rows = day.items.map((ev) => {
        const color = CAL_COLORS[(ev.calendar || 0) % CAL_COLORS.length];
        const time = ev.allDay ? "All day"
          : ev.when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
        return `<div class="day-ev"><span class="day-dot" style="background:${color}"></span>` +
          `<span class="day-time">${time}</span>` +
          `<span class="day-title">${esc(ev.title)}</span></div>`;
      }).join("");
      const el = document.createElement("div");
      el.className = "day";
      el.style.setProperty("--accent", CAL_COLORS[(day.items[0].calendar || 0) % CAL_COLORS.length]);
      el.innerHTML =
        `<div class="day-when"><span class="event-dow">${esc(dayLabel(day.start))}</span>` +
        `<span class="event-date">${esc(date)}</span></div>` +
        `<div class="day-events">${rows}</div>`;
      list.appendChild(el);
    });
  }

  async function openCalendarSetup(canCancel) {
    const form = $("calendar-setup");
    form.hidden = false;
    $("calendar-cancel").hidden = !canCancel;
    $("calendar-change").hidden = true;
    if (sb) {
      const { data } = await sb.from("settings").select("value").eq("key", "ical_urls").maybeSingle();
      if (data && Array.isArray(data.value)) $("calendar-urls").value = data.value.join("\n");
    }
  }

  async function saveCalendarSetup(e) {
    e.preventDefault();
    const urls = $("calendar-urls").value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    const bad = urls.find((u) => !/^(https|webcal):\/\//i.test(u));
    if (bad) return showStatus("That doesn't look like a calendar link. It should start with https://");
    const { error } = await sb.from("settings").upsert({ key: "ical_urls", value: urls });
    if (error) return showStatus("Couldn't save the calendar link.", error);
    $("calendar-setup").hidden = true;
    $("calendar-list").innerHTML = '<p class="muted">Loading the calendar…</p>';
    showStatus(urls.length ? "Calendar saved. The Mirror will update too." : "Calendar removed.");
    loadCalendar();
  }

  /* ---------------- Photos: kept in Supabase Storage ----------------
     Phones/laptops add photos from Google Photos (needs a Google sign-in,
     once each time you add). They're copied into the family's private
     storage, so the Mirror can show them without ever signing in to Google. */
  let photoUrls = [];
  let photoOrder = [];
  let photoIdx = 0;
  let photoTimer = null;
  let photosListTimer = null;
  const SLIDE_MS = (MCFG.slideSeconds || 30) * 1000;

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  async function loadPhotos() {
    if (!sb) return;
    clearTimeout(photosListTimer);
    photosListTimer = setTimeout(loadPhotos, 45 * 60 * 1000); // signed links last 3 h
    try {
      const { data, error } = await sb.storage.from(BUCKET).list("", { limit: 500 });
      if (error) throw error;
      const paths = (data || []).filter((f) => f.id && /\.(jpe?g|png|webp)$/i.test(f.name)).map((f) => f.name);
      if (!paths.length) {
        photoUrls = [];
        $("photos-grid").innerHTML = MIRROR
          ? '<p class="muted">Add family photos from your phone and they’ll show here.</p>'
          : '<div class="photo-slot"><span>Photos appear here</span></div><div class="photo-slot"><span>once you add some</span></div>';
        return;
      }
      const { data: signed, error: e2 } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3 * 3600);
      if (e2) throw e2;
      const urls = signed.filter((s) => s.signedUrl).map((s) => ({ path: s.path, url: s.signedUrl }));
      const firstTime = !photoUrls.length;
      photoUrls = urls;
      if (firstTime || !$("photo-slide")) startSlideshow();
    } catch (e) {
      console.warn("[photos]", e);
    }
  }

  function startSlideshow() {
    $("photos-grid").innerHTML = '<div class="slide-wrap"><div id="photo-bg" class="slide-bg"></div>' +
      '<img id="photo-slide" class="photo-slide" alt="Family photo">' +
      (MIRROR ? "" : '<button id="photo-remove" class="photo-remove" type="button" title="Remove this photo">Remove</button>') +
      "</div>";
    if (!MIRROR) $("photo-remove").onclick = removeCurrentPhoto;
    photoOrder = shuffle(photoUrls.map((_, i) => i));
    photoIdx = 0;
    showNextPhoto();
    clearInterval(photoTimer);
    photoTimer = setInterval(showNextPhoto, SLIDE_MS);
  }

  let currentPhoto = null;
  function showNextPhoto(step) {
    if (!photoUrls.length) return;
    if (photoOrder.length !== photoUrls.length) {
      photoOrder = shuffle(photoUrls.map((_, i) => i)); photoIdx = 0;
    }
    if (step === -1) {
      // photoIdx points past the photo on screen: go back two to show the one before it.
      photoIdx = (photoIdx - 2 + photoOrder.length * 2) % photoOrder.length;
    } else if (photoIdx >= photoOrder.length) {
      photoOrder = shuffle(photoOrder); photoIdx = 0;
    }
    const item = photoUrls[photoOrder[photoIdx++]];
    const img = $("photo-slide"), bg = $("photo-bg");
    if (!img || !item) return;
    const pre = new Image();
    pre.onload = () => {
      img.style.opacity = "0";
      if (bg) bg.style.opacity = "0";
      setTimeout(() => {
        img.src = item.url;
        if (bg) bg.style.backgroundImage = `url("${item.url}")`;
        img.style.opacity = "1";
        if (bg) bg.style.opacity = "1";
        currentPhoto = item;
      }, 600);
    };
    pre.src = item.url;
  }

  async function removeCurrentPhoto() {
    if (!currentPhoto || !confirmRemove()) return;
    const { error } = await sb.storage.from(BUCKET).remove([currentPhoto.path]);
    if (error) return showStatus("Couldn't remove that photo.", error);
    photoUrls = photoUrls.filter((p) => p.path !== currentPhoto.path);
    await bumpPhotosVersion();
    if (photoUrls.length) showNextPhoto(); else loadPhotos();
  }
  // A small inline "tap again to confirm" instead of a blocking dialog.
  function confirmRemove() {
    const btn = $("photo-remove");
    if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = "Remove"; return true; }
    btn.dataset.armed = "1"; btn.textContent = "Tap again to remove";
    setTimeout(() => { if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = "Remove"; } }, 4000);
    return false;
  }

  async function bumpPhotosVersion() {
    await sb.from("settings").upsert({ key: "photos_version", value: Date.now() });
  }

  /* ---------------- Google Photos Picker (phones/laptops only) ---------------- */
  let tokenClient = null, googleToken = null, googleTokenExp = 0, pendingToken = null;
  const PHOTOS_SCOPE = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";

  function initGoogle() {
    if (!hasGoogle || MIRROR || !hasSupabase) return;
    const ready = () => window.google && google.accounts && google.accounts.oauth2;
    const start = () => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cfg.googleClientId,
        scope: PHOTOS_SCOPE,
        callback: (resp) => {
          if (resp && resp.access_token) {
            googleToken = resp.access_token;
            googleTokenExp = Date.now() + (resp.expires_in || 3600) * 1000;
          }
          if (pendingToken) { pendingToken.resolve(resp && resp.access_token ? googleToken : null); pendingToken = null; }
        },
        error_callback: (err) => {
          console.warn("[google]", err);
          if (pendingToken) { pendingToken.resolve(null); pendingToken = null; }
        },
      });
      $("photos-pick").hidden = false;
      $("photos-pick").onclick = async () => {
        const t = await ensureToken();
        if (t) pickPhotos(t); else showStatus("Google sign-in was cancelled.");
      };
    };
    if (ready()) start();
    else { const t = setInterval(() => { if (ready()) { clearInterval(t); start(); } }, 250); }
  }

  // Called from a tap, so Google may show its sign-in popup.
  function ensureToken() {
    if (googleToken && Date.now() < googleTokenExp - 60000) return Promise.resolve(googleToken);
    if (!tokenClient) return Promise.resolve(null);
    if (pendingToken) return pendingToken.promise;
    let resolve; const promise = new Promise((r) => (resolve = r));
    pendingToken = { promise, resolve };
    tokenClient.requestAccessToken({ prompt: "" });
    return promise;
  }

  async function pickPhotos(token) {
    try {
      const r = await fetch("https://photospicker.googleapis.com/v1/sessions", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: "{}",
      });
      const session = await r.json();
      if (!r.ok) throw new Error((session.error && session.error.message) || "HTTP " + r.status);
      window.open(session.pickerUri + "/autoclose", "_blank");
      showStatus("Pick your photos in Google Photos, then tap Done.", null, true);
      pollPhotos(session.id, (session.pollingConfig && session.pollingConfig.pollInterval) || "3s");
    } catch (e) { showStatus("Couldn't open Google Photos.", e); }
  }

  function pollPhotos(sessionId, interval) {
    const ms = Math.max(2000, (parseFloat(interval) || 3) * 1000);
    const stopAt = Date.now() + 20 * 60 * 1000;
    const tick = async () => {
      if (Date.now() > stopAt || !googleToken) return showStatus("Photo picking timed out. Tap Add photos to try again.");
      try {
        const r = await fetch("https://photospicker.googleapis.com/v1/sessions/" + sessionId,
          { headers: { Authorization: "Bearer " + googleToken } });
        const s = await r.json();
        if (s.mediaItemsSet) return savePickedPhotos(sessionId);
      } catch (e) { console.warn("[photos poll]", e); }
      setTimeout(tick, ms);
    };
    setTimeout(tick, ms);
  }

  // Copy each picked photo into the family's storage.
  async function savePickedPhotos(sessionId) {
    const items = [];
    let pageToken = "";
    try {
      do {
        const u = "https://photospicker.googleapis.com/v1/mediaItems?sessionId=" + sessionId +
          "&pageSize=100" + (pageToken ? "&pageToken=" + pageToken : "");
        const r = await fetch(u, { headers: { Authorization: "Bearer " + googleToken } });
        const d = await r.json();
        (d.mediaItems || []).forEach((m) => {
          const f = m.mediaFile || {};
          if (f.baseUrl && (!f.mimeType || f.mimeType.startsWith("image/"))) items.push({ id: m.id, base: f.baseUrl });
        });
        pageToken = d.nextPageToken || "";
      } while (pageToken);
    } catch (e) { return showStatus("Couldn't read the photos you picked.", e); }
    if (!items.length) return showStatus("No photos were picked.");

    let saved = 0;
    for (const it of items) {
      showStatus(`Saving photos ${saved + 1} of ${items.length}…`, null, true);
      try {
        const res = await fetch(it.base + "=w1600-h1600", { headers: { Authorization: "Bearer " + googleToken } });
        if (!res.ok) continue;
        const blob = await res.blob();
        const name = it.id.replace(/[^A-Za-z0-9_-]/g, "").slice(-60) + ".jpg";
        const { error } = await sb.storage.from(BUCKET).upload(name, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
        if (error) throw error;
        saved++;
      } catch (e) { console.warn("[photo save]", e); }
    }
    await bumpPhotosVersion();
    showStatus(saved ? `Saved ${saved} photo${saved === 1 ? "" : "s"}. They're on the Mirror now.` : "Couldn't save those photos.");
    photoUrls = [];
    loadPhotos();
  }

  /* ---------------- Commands from Mirror Hands (hand gestures) ----------------
     Mirror Hands shows this page inside a frame and sends simple commands. Only
     the Mirror Hands site (or a local test copy) may send them. */
  const HANDS_HOST = /^mirror-hands[\w-]*\.vercel\.app$/;
  let lastHandsDone = null;
  function handsAllowed(origin) {
    try {
      const u = new URL(origin);
      return (u.protocol === "https:" && HANDS_HOST.test(u.hostname)) ||
        ["localhost", "127.0.0.1"].includes(u.hostname) ||
        (cfg.handsOrigins || []).includes(origin);
    } catch { return false; }
  }
  function initHandCommands() {
    window.addEventListener("message", async (e) => {
      if (!e.data || e.data.source !== "mirror-hands" || !handsAllowed(e.origin)) return;
      const reply = (html) => e.source && e.source.postMessage({ source: "family-dashboard", type: "toast", html }, e.origin);
      switch (e.data.cmd) {
        case "photo-next":
          clearInterval(photoTimer); showNextPhoto(1); photoTimer = setInterval(showNextPhoto, SLIDE_MS);
          break;
        case "photo-prev":
          clearInterval(photoTimer); showNextPhoto(-1); photoTimer = setInterval(showNextPhoto, SLIDE_MS);
          break;
        case "todo-done": {
          const t = store.todos.find((x) => !x.done);
          if (!t) return reply("No tasks left 🎉");
          await toggleTodo(t, true);
          lastHandsDone = { id: t.id, at: Date.now() };
          reply(`<b>Done:</b> ${esc(t.text)} · 👎 to undo`);
          break;
        }
        case "todo-undo": {
          const t = lastHandsDone && Date.now() - lastHandsDone.at < 5 * 60 * 1000 &&
            store.todos.find((x) => x.id === lastHandsDone.id && x.done);
          if (!t) return reply("Nothing to undo");
          await toggleTodo(t, true);
          lastHandsDone = null;
          reply(`<b>Back on the list:</b> ${esc(t.text)}`);
          break;
        }
      }
    });
  }

  /* ---------------- Morning audio (Mirror only) ---------------- */
  function initMorningAudio() {
    const a = cfg.morningAudio || {};
    if (!MIRROR || !a.enabled || !a.url || !a.time) return;
    const audio = new Audio(a.url);
    audio.preload = "none";
    audio.volume = Math.min(1, Math.max(0, a.volume ?? 0.8));
    setInterval(() => {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      let played = null;
      try { played = localStorage.getItem("fd_audio_played"); } catch {}
      if (hhmm === a.time && played !== now.toDateString()) {
        try { localStorage.setItem("fd_audio_played", now.toDateString()); } catch {}
        audio.currentTime = 0;
        audio.play().catch((e) => console.warn("[morning audio] blocked: start Chrome with " +
          "--autoplay-policy=no-user-gesture-required", e));
      }
    }, 15000);
  }

  /* ---------------- Full-screen button (phones/laptops) ---------------- */
  function addFullscreenButton() {
    if ($("fd-fs-btn")) return;
    const btn = document.createElement("button");
    btn.id = "fd-fs-btn";
    btn.type = "button";
    btn.title = "Full screen (press Esc to exit)";
    btn.textContent = "⛶";
    btn.onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    };
    document.addEventListener("fullscreenchange", () => {
      btn.textContent = document.fullscreenElement ? "🡖" : "⛶";
    });
    document.body.appendChild(btn);

    // Mirror: show the pointer (and this button) only while the mouse moves.
    if (MIRROR) {
      let idle;
      const wake = () => {
        document.body.classList.add("pointer-awake");
        clearTimeout(idle);
        idle = setTimeout(() => document.body.classList.remove("pointer-awake"), 3000);
      };
      document.addEventListener("mousemove", wake, { passive: true });
      document.addEventListener("touchstart", wake, { passive: true });
    }
  }

  /* ---------------- Wire up UI ---------------- */
  function wireUI() {
    $("todo-form").onsubmit = (e) => {
      e.preventDefault();
      addTodo($("todo-input").value);
      $("todo-input").value = "";
    };
    $("notes-view").onclick = startEditNote;
    $("notes-edit").onblur = saveNote;
    $("calendar-setup").onsubmit = saveCalendarSetup;
    $("calendar-change").onclick = () => openCalendarSetup(true);
    $("calendar-cancel").onclick = () => { $("calendar-setup").hidden = true; $("calendar-change").hidden = false; };
  }

  /* ---------------- Boot ---------------- */
  function boot() {
    if (MIRROR) {
      document.body.classList.add("mirror");
      document.querySelector('meta[name="theme-color"]').content = "#000000";
    }
    tickClock();
    setInterval(tickClock, 1000);
    loadWeather();
    setInterval(loadWeather, 15 * 60 * 1000);
    wireUI();
    initAuthAndData();
    initGoogle();
    initMorningAudio();
    if (!EMBED) addFullscreenButton();
    initHandCommands();

    // Catch up after the computer wakes or the tab comes back.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) { loadWeather(); loadCalendar(); }
    });
    // Pixel shift: nudge the whole layout a few pixels every few minutes so
    // nothing sits on exactly the same pixels for hours (avoids image retention).
    if (MIRROR) {
      const R = 6, STEPS = 8;
      let step = Math.floor(Math.random() * STEPS);
      const shift = () => {
        step = (step + 1) % STEPS;
        const a = (step / STEPS) * Math.PI * 2;
        document.documentElement.style.setProperty("--sx", `${Math.round(Math.cos(a) * R)}px`);
        document.documentElement.style.setProperty("--sy", `${Math.round(Math.sin(a) * R)}px`);
      };
      shift();
      setInterval(shift, 3 * 60 * 1000);
    }

    // The Mirror runs for weeks: a clean reload every night around 3 AM.
    if (MIRROR) {
      const bootedAt = Date.now();
      setInterval(() => {
        if (new Date().getHours() === 3 && Date.now() - bootedAt > 2 * 3600 * 1000) location.reload();
      }, 60 * 1000);
    }

    const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
    if ("serviceWorker" in navigator && !isLocal) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }
  document.addEventListener("DOMContentLoaded", boot);
})();
