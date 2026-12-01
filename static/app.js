"use strict";
/* Puntuale front end: vanilla JS, no build step, no third-party code. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $("#app");
const state = { config: null, settings: null, places: [], add: { kind: "flight" }, timers: [] };

/* ---------------------------------------------------------------- helpers */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (name, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

async function api(path, opts = {}) {
  const o = { method: opts.method || "GET", headers: {} };
  if (opts.body !== undefined) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(opts.body); }
  const r = await fetch("/api" + path, o);
  let data = null;
  try { data = await r.json(); } catch (e) { /* empty body */ }
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    if (data && data.detail) msg = typeof data.detail === "string" ? data.detail : data.detail.map((d) => d.msg).join("; ");
    throw new Error(msg);
  }
  return data;
}

function toast(msg, ms = 3200) {
  $$(".toast").forEach((t) => t.remove());
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; t.setAttribute("role", "status");
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

const homeTz = () => (state.config && state.config.home_tz) || "Europe/London";
function fmt(iso, tz, opts) {
  if (!iso) return "—";
  try { return new Intl.DateTimeFormat("en-GB", { timeZone: tz || homeTz(), ...opts }).format(new Date(iso)); }
  catch (e) { return new Intl.DateTimeFormat("en-GB", opts).format(new Date(iso)); }
}
const fTime = (iso, tz) => fmt(iso, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fDay = (iso, tz) => fmt(iso, tz, { weekday: "short", day: "numeric", month: "short" });
const fDayTime = (iso, tz) => `${fDay(iso, tz)}, ${fTime(iso, tz)}`;
function tzAbbr(iso, tz) {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(iso))
      .find((p) => p.type === "timeZoneName").value;
  } catch (e) { return ""; }
}
function localParts(iso, tz) {
  const p = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso)).forEach((x) => { p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function until(iso) {
  const m = Math.round((new Date(iso) - Date.now()) / 60000);
  if (m < -1) return "departed";
  if (m < 1) return "now";
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  if (h < 36) return `in ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "tomorrow" : `in ${d} days`;
}
function dur(min) {
  if (min == null) return "";
  min = Math.round(min);
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} h${m ? " " + m + " min" : ""}` : `${m} min`;
}
function delayTxt(m) {
  if (m == null) return "?";
  m = Math.round(m);
  if (m === 0) return "on time";
  return m > 0 ? `+${m} min` : `${-m} min early`;
}
const todayIso = () => localParts(new Date().toISOString(), homeTz()).date;

const KIND = {
  flight: { icon: "plane", label: "Flight" },
  uk_rail: { icon: "train", label: "UK train" },
  it_rail: { icon: "fast", label: "Italian train" },
};
const MODE_ICON = { walk: "walk", bus: "bus", coach: "bus", subway: "subway", rail: "train", tram: "tram", ferry: "ferry", plane: "plane", bike: "bike", car: "car", other: "pin" };

const shortName = (n) => String(n || "").replace(/\s*(International\s+)?Airport$/i, "");
const placeName = (t, side) => t[`${side}_city`] || t[`${side}_name`] || t[`${side}_code`] || "?";
const routeTitle = (t) => `${placeName(t, "dep")} → ${placeName(t, "arr")}`;
function subLine(t) {
  if (t.kind === "flight") return [t.code, t.operator].filter(Boolean).join(" · ");
  if (t.kind === "it_rail") return [`Train ${t.code}`, `${t.dep_name} → ${t.arr_name}`].join(" · ");
  return `${t.dep_name} → ${t.arr_name}`;
}

function clearTimers() { state.timers.forEach(clearInterval); state.timers = []; }

/* ---------------------------------------------------------------- chrome */
function themeIcon() { return document.documentElement.getAttribute("data-theme") === "dark" ? "sun" : "moon"; }
function bar(title, back, actions = []) {
  return `<header class="bar">${back ? `<button class="icon-btn" data-act="back" aria-label="Back">${ic("back")}</button>` : ""}
    <h1>${title}</h1>${actions.join("")}</header>`;
}
const themeBtn = () => `<button class="icon-btn" data-act="theme" aria-label="Day or night">${ic(themeIcon())}</button>`;
const settingsBtn = () => `<a class="icon-btn" href="#/settings" aria-label="Settings">${ic("gear")}</a>`;

function bindBar() {
  $$("[data-act=back]").forEach((b) => b.addEventListener("click", () => (history.length > 1 ? history.back() : (location.hash = "#/"))));
  $$("[data-act=theme]").forEach((b) => b.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("theme", next); } catch (e) { /* ignore */ }
    try { if (window.PuntualeApp) window.PuntualeApp.setTheme(next); } catch (e) { /* not in the app */ }
    b.innerHTML = ic(themeIcon());
  }));
}
const errorCard = (e) => `<div class="card"><h2>${ic("refresh")} Couldn't load</h2><p class="muted">${esc(e.message || e)}</p></div>`;

/* ---------------------------------------------------------------- chips */
function verdictChip(v) {
  if (!v || !v.label) return "";
  const pct = v.on_time_pct != null ? ` · ${Math.round(v.on_time_pct)}%` : "";
  return `<span class="chip ${esc(v.tone)}">${ic("clock")}${esc(v.label)}${pct}</span>`;
}
function liveChips(l, kind) {
  if (!l || !l.found) return l && l.status ? `<span class="chip neutral">${esc(l.status)}</span>` : "";
  let out = "";
  if (l.cancelled) out += `<span class="chip bad">Cancelled</span>`;
  else if (l.dep_act) out += `<span class="chip neutral">${kind === "flight" ? "Departed" : "Left"} ${delayTxt(l.dep_delay_now)}</span>`;
  else if ((l.dep_delay_now || 0) >= 5) out += `<span class="chip warn">Delayed ${Math.round(l.dep_delay_now)} min</span>`;
  else if (l.unknown_delay) out += `<span class="chip warn">Delayed</span>`;
  else out += `<span class="chip good">On time</span>`;
  const spot = kind === "flight" ? l.gate : l.platform;
  if (spot) out += `<span class="chip primary">${kind === "flight" ? "Gate" : "Platform"} ${esc(spot)}</span>`;
  return out;
}
function reminderChip(r) {
  return r ? `<span class="chip">${ic("bell")}${esc(fDayTime(r.due))}</span>` : "";
}

/* ---------------------------------------------------------------- trips list */
function heroCard(t) {
  return `<div class="card tonal hero tap" data-trip="${t.id}">
    <div class="trip-head"><div class="mode-dot">${ic(KIND[t.kind].icon)}</div>
      <div><div class="trip-route">${esc(routeTitle(t))}</div><div class="trip-sub">${esc(subLine(t))}</div></div>
      <div class="countdown">${esc(until(t.sched_dep))}</div></div>
    <div class="times">
      <div><div class="t">${fTime(t.sched_dep, t.dep_tz)}</div><div class="t-sub">${esc(t.dep_code || "")} · ${esc(fDay(t.sched_dep, t.dep_tz))}</div></div>
      <div class="arrow">${ic(KIND[t.kind].icon)}</div>
      <div class="right"><div class="t">${t.sched_arr ? fTime(t.sched_arr, t.arr_tz) : "—"}</div>
        <div class="t-sub">${esc(t.arr_code || "")}${t.sched_arr && t.arr_tz !== t.dep_tz ? " · " + esc(tzAbbr(t.sched_arr, t.arr_tz)) : ""}</div></div>
    </div>
    <div class="trip-meta">${t.state === "live" ? liveChips(t.live, t.kind) : ""}${verdictChip(t.verdict)}${reminderChip(t.next_reminder)}</div>
  </div>`;
}
function tripCard(t) {
  const right = t.state === "past" ? fDay(t.sched_dep, t.dep_tz) : until(t.sched_dep);
  return `<div class="card tap" data-trip="${t.id}">
    <div class="trip-head"><div class="mode-dot">${ic(KIND[t.kind].icon)}</div>
      <div><div class="trip-route">${esc(routeTitle(t))}</div>
      <div class="trip-sub">${esc(fDayTime(t.sched_dep, t.dep_tz))} · ${esc(t.kind === "flight" ? t.code : (t.code ? "Train " + t.code : dur((new Date(t.sched_arr || t.sched_dep) - new Date(t.sched_dep)) / 60000) || KIND[t.kind].label))}</div></div>
      <div class="countdown">${esc(right)}</div></div>
    ${t.verdict && t.verdict.label ? `<div class="trip-meta">${verdictChip(t.verdict)}</div>` : ""}
  </div>`;
}

async function viewTrips() {
  app.innerHTML = bar(`Puntuale<small>${esc(fmt(new Date().toISOString(), homeTz(), { weekday: "long", day: "numeric", month: "long" }))}</small>`, false, [themeBtn(), settingsBtn()])
    + `<main><div class="sk"></div><div class="sk"></div><div class="sk"></div></main>`
    + `<button class="fab" id="fab">${ic("add")} Add trip</button>`;
  bindBar();
  $("#fab").addEventListener("click", () => { location.hash = "#/add"; });
  let trips;
  try { trips = (await api("/trips")).trips; } catch (e) { $("main").innerHTML = errorCard(e); return; }
  const up = trips.filter((t) => t.state !== "past");
  const past = trips.filter((t) => t.state === "past").reverse();
  let html = "";
  if (!state.places.length) {
    html += `<a class="card tap" href="#/settings" style="display:block;text-decoration:none;color:inherit">
      <div class="trip-head"><div class="mode-dot">${ic("home")}</div><div><div class="trip-route">Add your home</div>
      <div class="trip-sub">So Puntuale can tell you when to leave and how to get back.</div></div></div></a>`;
  }
  if (!trips.length) {
    html += `<div class="empty">${ic("luggage")}<h2>No trips yet</h2><p>Add a flight or train and Puntuale will tell you how often it runs late,
      remind you to pack your passport and show the ways home when you land.</p>
      <button class="btn" id="first-trip">${ic("add")} Add your first trip</button></div>`;
  }
  if (up.length) {
    html += heroCard(up[0]);
    if (up.length > 1) html += `<div class="section-title">Coming up</div>` + up.slice(1).map(tripCard).join("");
  }
  if (past.length) html += `<details class="more"><summary class="section-title">Past trips (${past.length})</summary>${past.map(tripCard).join("")}</details>`;
  $("main").innerHTML = html;
  $$("[data-trip]").forEach((el) => el.addEventListener("click", () => { location.hash = `#/trip/${el.dataset.trip}`; }));
  const first = $("#first-trip");
  if (first) first.addEventListener("click", () => { location.hash = "#/add"; });
}

/* ---------------------------------------------------------------- typeahead */
function typeahead(input, fetcher, render, onPick) {
  let box = null, timer = null, items = [];
  const close = () => { if (box) box.remove(); box = null; };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    input.dataset.code = "";
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) { close(); return; }
      try { items = await fetcher(q); } catch (e) { items = []; }
      close();
      if (!items.length) return;
      box = document.createElement("div");
      box.className = "suggest";
      box.innerHTML = items.map((it, i) => `<button type="button" data-i="${i}">${render(it)}</button>`).join("");
      input.parentElement.appendChild(box);
      box.addEventListener("mousedown", (e) => e.preventDefault());
      $$("button", box).forEach((b) => b.addEventListener("click", () => { onPick(items[+b.dataset.i]); close(); }));
    }, 180);
  });
  input.addEventListener("blur", () => setTimeout(close, 200));
}
const stationFetch = async (q) => (await api(`/search/stations?q=${encodeURIComponent(q)}`)).results;
const stationRender = (s) => `<span class="code">${esc(s.crs)}</span><span>${esc(s.name)}</span>`;
const airportFetch = async (q) => (await api(`/search/airports?q=${encodeURIComponent(q)}`)).results;
const airportRender = (a) => `<span class="code">${esc(a.iata)}</span><span>${esc(a.name)}<br><span class="small muted">${esc(a.city)} · ${esc(a.country)}</span></span>`;
const placeFetch = async (q) => (await api(`/search/places?q=${encodeURIComponent(q)}`)).results;
const placeRender = (p) => `<span>${ic("pin", "sm")}</span><span>${esc(p.name)}<br><span class="small muted">${esc(p.area || p.type || "")}</span></span>`;

/* ---------------------------------------------------------------- add trip */
function extrasHtml(kind) {
  return `<div id="extras" hidden>
    <div class="section-title">Your details (stay on your Pi)</div>
    <div class="row"><label class="f">Booking ref<input class="in" id="x-ref" autocomplete="off" autocapitalize="characters"></label>
    ${kind === "flight" ? `<label class="f">Seat<input class="in" id="x-seat" autocomplete="off" autocapitalize="characters"></label>` : `<span></span>`}</div>
    <label class="f">Staying at (optional, for the ways there)<div class="typeahead"><input class="in" id="x-stay" placeholder="Hotel or address" autocomplete="off"></div></label>
    <label class="f">Notes<textarea class="in" id="x-notes" placeholder="Anything to remember"></textarea></label>
    <div class="actions"><button class="btn block" id="x-save">${ic("check")} Save trip</button></div>
  </div>`;
}
function collectExtras() {
  const stayEl = $("#x-stay");
  return {
    booking_ref: ($("#x-ref") || {}).value || null,
    seat: ($("#x-seat") || {}).value || null,
    notes: ($("#x-notes") || {}).value || null,
    stay: stayEl && stayEl.dataset.lat ? { name: stayEl.value, lat: +stayEl.dataset.lat, lon: +stayEl.dataset.lon } : null,
  };
}
function bindExtras(saveFn) {
  const stay = $("#x-stay");
  typeahead(stay, placeFetch, placeRender, (p) => { stay.value = p.name; stay.dataset.lat = p.lat; stay.dataset.lon = p.lon; });
  $("#x-save").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const trip = await saveFn();
      toast("Trip saved. Reminders are set.");
      location.hash = `#/trip/${trip.id}`;
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
}
const showExtras = () => { $("#extras").hidden = false; };

function viewAdd() {
  clearTimers();
  const k = state.add.kind;
  app.innerHTML = bar("Add a trip", true) + `<main>
    <div class="seg" role="tablist">
      ${Object.entries(KIND).map(([key, v]) => `<button class="${key === k ? "on" : ""}" data-kind="${key}">${ic(v.icon, "sm")}${esc(v.label)}</button>`).join("")}
    </div>
    <div class="card" id="form"></div></main>`;
  bindBar();
  $$("[data-kind]").forEach((b) => b.addEventListener("click", () => { state.add.kind = b.dataset.kind; viewAdd(); }));
  ({ flight: formFlight, uk_rail: formUk, it_rail: formIt })[k]();
}

function formFlight() {
  const f = $("#form");
  f.innerHTML = `<div class="row"><label class="f">Flight number<input class="in" id="f-num" placeholder="FR8346" autocapitalize="characters" autocomplete="off"></label>
    <label class="f">Date<input class="in" type="date" id="f-date" value="${todayIso()}"></label></div>
    <div class="actions"><button class="btn text" id="f-manual">Enter manually</button><button class="btn" id="f-find">Find flight</button></div>
    <div id="f-results"></div>
    <div id="f-man" hidden>
      <div class="row"><label class="f">From<div class="typeahead"><input class="in" id="m-dep" placeholder="STN" autocomplete="off"></div></label>
      <label class="f">To<div class="typeahead"><input class="in" id="m-arr" placeholder="BRI" autocomplete="off"></div></label></div>
      <div class="row"><label class="f">Departs (local)<input class="in" type="time" id="m-dt"></label>
      <label class="f">Arrives (local)<input class="in" type="time" id="m-at"></label></div>
    </div>${extrasHtml("flight")}`;
  let chosen = null, manual = false;
  const pickAirport = (el) => (a) => { el.value = `${a.iata} · ${a.city}`; el.dataset.code = a.iata; };
  typeahead($("#m-dep"), airportFetch, airportRender, pickAirport($("#m-dep")));
  typeahead($("#m-arr"), airportFetch, airportRender, pickAirport($("#m-arr")));
  $("#f-manual").addEventListener("click", () => { manual = true; chosen = null; $("#f-man").hidden = false; $("#f-results").innerHTML = ""; showExtras(); });
  $("#f-find").addEventListener("click", async (e) => {
    const btn = e.currentTarget, num = $("#f-num").value.trim(), day = $("#f-date").value;
    if (!num || !day) { toast("Enter the flight number and date."); return; }
    btn.disabled = true; btn.textContent = "Looking…";
    try {
      const res = await api("/lookup/flight", { method: "POST", body: { number: num, date: day } });
      const box = $("#f-results");
      if (!res.candidates.length) {
        box.innerHTML = `<p class="err">${esc(res.error || "Not found.")}</p>`;
        $("#f-manual").click();
      } else {
        box.innerHTML = res.candidates.map((c, i) => `<div class="card cand tap" data-i="${i}">
          <div class="mode-dot">${ic("plane")}</div><div class="grow"><div class="trip-route">${esc(c.dep_code)} ${fTime(c.sched_dep, c.dep_tz)} → ${esc(c.arr_code)} ${c.sched_arr ? fTime(c.sched_arr, c.arr_tz) : ""}</div>
          <div class="trip-sub">${esc(c.dep_city || c.dep_name)} → ${esc(c.arr_city || c.arr_name)}${c.operator ? " · " + esc(c.operator) : ""}</div></div></div>`).join("")
          + (res.error ? `<p class="note">${esc(res.error)}</p>` : "");
        $$(".cand", box).forEach((el) => el.addEventListener("click", () => {
          $$(".cand", box).forEach((x) => x.classList.remove("on"));
          el.classList.add("on"); chosen = res.candidates[+el.dataset.i]; manual = false; $("#f-man").hidden = true; showExtras();
        }));
        if (res.candidates.length === 1) $(".cand", box).click();
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false; btn.textContent = "Find flight";
  });
  bindExtras(async () => {
    const day = $("#f-date").value, num = $("#f-num").value.trim();
    const body = { kind: "flight", date: day, number: num, ...collectExtras() };
    if (chosen && !manual) body.candidate = chosen;
    else {
      Object.assign(body, { dep: $("#m-dep").dataset.code || $("#m-dep").value.trim().slice(0, 3),
        arr: $("#m-arr").dataset.code || $("#m-arr").value.trim().slice(0, 3), dep_time: $("#m-dt").value, arr_time: $("#m-at").value || null });
    }
    return api("/trips", { method: "POST", body });
  });
}

function formUk() {
  const f = $("#form");
  f.innerHTML = `<label class="f">From<div class="typeahead"><input class="in" id="u-dep" placeholder="London Liverpool Street" autocomplete="off"></div></label>
    <label class="f">To<div class="typeahead"><input class="in" id="u-arr" placeholder="Stansted Airport" autocomplete="off"></div></label>
    <div class="row3"><label class="f">Date<input class="in" type="date" id="u-date" value="${todayIso()}"></label>
    <label class="f">Departs<input class="in" type="time" id="u-dt"></label><label class="f">Arrives<input class="in" type="time" id="u-at"></label></div>
    <p class="note">Use the scheduled time on your ticket: delay history is looked up for exactly that departure.</p>${extrasHtml("uk_rail")}`;
  const pick = (el) => (s) => { el.value = s.name; el.dataset.code = s.crs; };
  typeahead($("#u-dep"), stationFetch, stationRender, pick($("#u-dep")));
  typeahead($("#u-arr"), stationFetch, stationRender, pick($("#u-arr")));
  showExtras();
  bindExtras(async () => {
    const dep = $("#u-dep").dataset.code, arr = $("#u-arr").dataset.code;
    if (!dep || !arr) throw new Error("Pick both stations from the suggestions.");
    if (!$("#u-dt").value) throw new Error("Add the departure time.");
    return api("/trips", { method: "POST", body: { kind: "uk_rail", date: $("#u-date").value, dep, arr,
      dep_time: $("#u-dt").value, arr_time: $("#u-at").value || null, ...collectExtras() } });
  });
}

function formIt() {
  const f = $("#form");
  f.innerHTML = `<div class="row"><label class="f">Train number<input class="in" id="i-num" placeholder="9580" inputmode="numeric" autocomplete="off"></label>
    <label class="f">Date<input class="in" type="date" id="i-date" value="${todayIso()}"></label></div>
    <div class="actions"><button class="btn" id="i-find">Find train</button></div>
    <div id="i-res"></div>${extrasHtml("it_rail")}`;
  let pickState = null;
  $("#i-find").addEventListener("click", async (e) => {
    const btn = e.currentTarget, num = $("#i-num").value.trim(), day = $("#i-date").value;
    if (!num) { toast("Enter the train number."); return; }
    btn.disabled = true; btn.textContent = "Looking…";
    try {
      const res = await api("/lookup/it-train", { method: "POST", body: { number: num, date: day } });
      const box = $("#i-res");
      if (!res.candidates.length) { box.innerHTML = `<p class="err">${esc(res.error || "Not found.")}</p>`; }
      else {
        const c = res.candidates[0];
        pickState = { cand: c };
        const opts = (c.stops || []).map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join("");
        box.innerHTML = `<p class="note">Train ${esc(c.number)} from ${esc(c.origin_name)}${res.candidates.length > 1 ? ` (${res.candidates.length} matches, using the first)` : ""}.</p>
          ${c.stops && c.stops.length ? `<div class="row"><label class="f">Get on at<select class="in" id="i-from">${opts}</select></label>
            <label class="f">Get off at<select class="in" id="i-to">${opts}</select></label></div>` :
            `<div class="row"><label class="f">Get on at<input class="in" id="i-from-t" placeholder="Bari Centrale"></label>
            <label class="f">Get off at<input class="in" id="i-to-t" placeholder="Taranto"></label></div>`}
          <div class="row"><label class="f">Departs<input class="in" type="time" id="i-dt"></label><label class="f">Arrives<input class="in" type="time" id="i-at"></label></div>
          ${res.error ? `<p class="note">${esc(res.error)}</p>` : ""}`;
        if (c.stops && c.stops.length) {
          $("#i-to").value = String(c.stops.length - 1);
          const sync = () => {
            const a = c.stops[+$("#i-from").value], b = c.stops[+$("#i-to").value];
            if (a && a.dep) $("#i-dt").value = localParts(a.dep, "Europe/Rome").time;
            if (b && b.arr) $("#i-at").value = localParts(b.arr, "Europe/Rome").time;
          };
          $("#i-from").addEventListener("change", sync); $("#i-to").addEventListener("change", sync); sync();
        }
        showExtras();
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false; btn.textContent = "Find train";
  });
  bindExtras(async () => {
    if (!pickState) throw new Error("Find the train first.");
    const c = pickState.cand;
    let depName, arrName, depCode = null, arrCode = null;
    if (c.stops && c.stops.length) {
      const a = c.stops[+$("#i-from").value], b = c.stops[+$("#i-to").value];
      depName = a.name; arrName = b.name; depCode = a.code; arrCode = b.code;
    } else { depName = $("#i-from-t").value.trim(); arrName = $("#i-to-t").value.trim(); }
    if (!$("#i-dt").value) throw new Error("Add the departure time.");
    return api("/trips", { method: "POST", body: { kind: "it_rail", date: $("#i-date").value, number: c.number,
      origin_code: c.origin_code, origin_name: c.origin_name, dep_name: depName, arr_name: arrName, dep_code: depCode, arr_code: arrCode,
      dep_time: $("#i-dt").value, arr_time: $("#i-at").value || null, ...collectExtras() } });
  });
}

/* ---------------------------------------------------------------- trip detail */
async function viewTrip(id) {
  clearTimers();
  app.innerHTML = bar(`<span id="ttl">Trip</span>`, true, [
    `<button class="icon-btn" id="t-refresh" aria-label="Refresh">${ic("refresh")}</button>`, themeBtn()])
    + `<main id="trip"><div class="sk"></div><div class="sk"></div><div class="sk"></div></main>`;
  bindBar();
  let t;
  try { t = await api(`/trips/${id}`); } catch (e) { $("#trip").innerHTML = errorCard(e); return; }
  $("#ttl").textContent = t.kind === "flight" ? t.code : (t.code ? `Train ${t.code}` : KIND[t.kind].label);
  $("#trip").innerHTML = tripHero(t)
    + `<div id="c-live"></div>
       <div class="card" id="c-punct"><h2>${ic("clock")} How often is it late?</h2><div class="sk"></div><div class="sk"></div></div>
       <div class="card" id="c-rem"></div>
       <div class="card" id="c-check"></div>
       <div class="card" id="c-routes"><h2>${ic("home")} Getting there &amp; onward</h2><div class="sk"></div></div>
       <div class="card" id="c-details"></div>`;
  renderReminders(t); renderChecklist(t); renderDetails(t);
  const load = (refresh) => {
    const r = refresh ? "?refresh=1" : "";
    api(`/trips/${id}/stats${r}`).then(renderPunct).catch((e) => { $("#c-punct").innerHTML = `<h2>${ic("clock")} How often is it late?</h2><p class="err">${esc(e.message)}</p>`; });
    api(`/trips/${id}/routes${r}`).then((d) => renderRoutes(d, t)).catch((e) => { $("#c-routes").innerHTML = `<h2>${ic("home")} Getting there &amp; onward</h2><p class="err">${esc(e.message)}</p>`; });
    if (t.state !== "past") {
      api(`/trips/${id}/live${r}`).then((d) => renderLive(d, t)).catch(() => {});
    }
  };
  load(false);
  $("#t-refresh").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.classList.add("spin"); load(true); setTimeout(() => b.classList.remove("spin"), 1800);
  });
  if (t.state === "live") state.timers.push(setInterval(() => api(`/trips/${id}/live`).then((d) => renderLive(d, t)).catch(() => {}), 60000));
}

function tripHero(t) {
  const chips = [];
  if (t.booking_ref) chips.push(`<span class="chip">Ref ${esc(t.booking_ref)}</span>`);
  if (t.seat) chips.push(`<span class="chip">Seat ${esc(t.seat)}</span>`);
  if (t.operator) chips.push(`<span class="chip">${esc(t.operator)}</span>`);
  const mins = t.sched_arr ? (new Date(t.sched_arr) - new Date(t.sched_dep)) / 60000 : null;
  return `<div class="card tonal hero">
    <div class="trip-head"><div class="mode-dot">${ic(KIND[t.kind].icon)}</div>
      <div><div class="trip-route">${esc(routeTitle(t))}</div><div class="trip-sub">${esc(fDay(t.sched_dep, t.dep_tz))}${mins ? " · " + esc(dur(mins)) : ""}</div></div>
      <div class="countdown">${esc(t.state === "past" ? "done" : until(t.sched_dep))}</div></div>
    <div class="times">
      <div><div class="t">${fTime(t.sched_dep, t.dep_tz)}</div><div class="t-sub">${esc(t.kind === "flight" ? `${t.dep_code} · ${shortName(t.dep_name)}` : t.dep_name || t.dep_code)}</div></div>
      <div class="arrow">${ic(KIND[t.kind].icon)}</div>
      <div class="right"><div class="t">${t.sched_arr ? fTime(t.sched_arr, t.arr_tz) : "—"}</div><div class="t-sub">${esc(t.kind === "flight" ? `${t.arr_code} · ${shortName(t.arr_name)}` : t.arr_name || t.arr_code)}${t.sched_arr && t.arr_tz !== t.dep_tz ? " · " + esc(tzAbbr(t.sched_arr, t.arr_tz)) : ""}</div></div>
    </div>
    ${chips.length ? `<div class="trip-meta">${chips.join("")}</div>` : ""}
  </div>`;
}

function renderLive(d, t) {
  const el = $("#c-live");
  const l = d.live;
  if (!el) return;
  if (!d.in_window && !(l && l.found)) {
    el.innerHTML = "";
    return;
  }
  if (!l) { el.innerHTML = `<div class="card"><h2><span class="pulse"></span> Live</h2><p class="muted">Checking…</p></div>`; return; }
  const flight = t.kind === "flight";
  const cells = [];
  const dep = l.dep_act || l.dep_est;
  cells.push(`<div><b>${dep ? fTime(dep, t.dep_tz) : "—"}</b><span>${l.dep_act ? "Left" : "Departs"} · sched ${fTime(l.dep_sched || t.sched_dep, t.dep_tz)}</span></div>`);
  const arr = l.arr_act || l.arr_est;
  if (arr || l.arr_sched) cells.push(`<div><b>${arr ? fTime(arr, t.arr_tz) : "—"}</b><span>${l.arr_act ? "Arrived" : "Arrives"}${l.arr_sched ? " · sched " + fTime(l.arr_sched, t.arr_tz) : ""}</span></div>`);
  const spot = flight ? l.gate : l.platform;
  cells.push(`<div><b>${esc(spot || "—")}</b><span>${flight ? "Gate" : "Platform"}${l.platform_changed ? " (changed)" : ""}</span></div>`);
  if (flight && l.terminal) cells.push(`<div><b>${esc(l.terminal)}</b><span>Terminal</span></div>`);
  if (flight && l.baggage) cells.push(`<div><b>${esc(l.baggage)}</b><span>Baggage belt</span></div>`);
  el.innerHTML = `<div class="card"><h2><span class="pulse"></span> Live<span class="grow"></span><span class="small muted">${esc(l.source || "")} · ${l.fetched_at ? fTime(l.fetched_at) : ""}</span></h2>
    <div class="trip-meta">${liveChips(l, t.kind)}</div>
    <p style="margin:10px 0 0;font-weight:600">${esc(l.status || "")}</p>
    ${l.found ? `<div class="live-grid">${cells.join("")}</div>` : ""}
    ${l.reason ? `<p class="note">${esc(l.reason)}</p>` : ""}${l.error ? `<p class="err">${esc(l.error)}</p>` : ""}</div>`;
}

function periodTxt(p) {
  if (!p.period_from) return "";
  const a = fmt(p.period_from + (p.period_from.length === 10 ? "T12:00:00Z" : ""), "UTC", { day: "numeric", month: "short" });
  const b = fmt(p.period_to + (p.period_to.length === 10 ? "T12:00:00Z" : ""), "UTC", { day: "numeric", month: "short", year: "numeric" });
  return `${a} – ${b}`;
}

function panelBody(p, main) {
  const unit = p.source === "aerodatabox" ? "flights" : "runs";
  let html = "";
  if (main) {
    html += `<div class="punct"><div class="big-num">${Math.round(p.on_time_pct)}<small>%</small></div><div>
      <div class="punct-lines">${p.estimated ? "about " : ""}on time (within ${p.on_time_limit} min of the ${esc(p.basis)} time)<br>
      based on <b>${p.n}</b> ${unit}${p.period_from ? " · " + esc(periodTxt(p)) : ""}</div></div></div>`;
  }
  if (p.within) {
    html += `<div class="pct-row">${Object.entries(p.within).map(([k, v]) => `<div><b>${v == null ? "—" : Math.round(v) + "%"}</b><span>within ${esc(k)} min</span></div>`).join("")}</div>`;
  } else {
    html += `<div class="pct-row">
      <div><b>${esc(delayTxt(p.median))}</b><span>typical delay</span></div>
      <div><b>${p.p90 == null ? "—" : esc(delayTxt(p.p90))}</b><span>9 in 10 within</span></div>
      <div><b>${p.late30_pct == null ? "—" : Math.round(p.late30_pct) + "%"}</b><span>30+ min late${p.cancelled != null ? " or cancelled" : ""}</span></div></div>`;
  }
  if (p.buckets) {
    const tone = { good: "seg-good", ok: "seg-ok", warn: "seg-warn", bad: "seg-bad" };
    html += `<div class="stack">${p.buckets.filter((b) => b.pct > 0).map((b) => `<span class="${tone[b.tone]}" style="width:${b.pct}%"></span>`).join("")}</div>
      <div class="legend">${p.buckets.filter((b) => b.count > 0).map((b) => `<span><i class="${tone[b.tone]}"></i>${esc(b.label)} ${Math.round(b.pct)}%</span>`).join("")}</div>`;
  }
  if (main && p.recent && p.recent.length >= 3) {
    const runs = [...p.recent].reverse();
    const max = Math.max(30, ...runs.map((r) => r.delay || 0));
    html += `<div class="runs" aria-label="Recent runs">${runs.map((r) => {
      if (r.cancelled) return `<div class="r x" style="height:100%" title="${esc(r.date)} cancelled"></div>`;
      const d = Math.max(0, r.delay || 0), h = Math.max(8, Math.round((d / max) * 100));
      const cls = d > 30 ? "vlate" : d > p.on_time_limit ? "late" : "";
      return `<div class="r ${cls}" style="height:${h}%" title="${esc(r.date)} ${esc(delayTxt(r.delay))}"></div>`;
    }).join("")}</div><div class="runs-cap"><span>${esc(runs[0].date || "")}</span><span>recent runs · taller = later</span><span>${esc(runs[runs.length - 1].date || "")}</span></div>`;
  }
  if (p.percentiles && p.percentiles.length && !main) {
    const pick = p.percentiles.filter((x) => [50, 75, 90].includes(x.p));
    html += `<p class="note">${pick.map((x) => `P${x.p}: ${esc(delayTxt(x.min))}`).join(" · ")}</p>`;
  }
  html += `<div class="src">${esc(p.label)}${p.estimated ? " · estimated from percentiles" : ""}</div>`;
  return html;
}

function renderPunct(st) {
  const el = $("#c-punct");
  const p = st.primary, v = st.verdict;
  let html = `<h2>${ic("clock")} How often is it late?<span class="grow"></span>${v ? `<span class="chip ${esc(v.tone)}">${esc(v.label)}</span>` : ""}</h2>`;
  if (!p) html += `<p class="muted">No delay data yet.</p>`;
  else html += panelBody(p, true);
  const others = st.panels.filter((x) => x !== p && !(p && x.label === p.label && x.basis === p.basis));
  if (others.length) {
    html += `<details class="more"><summary>More data (${others.length})</summary>${others.map((o) => `<div class="panel-mini">
      <div class="punct-lines"><b>${o.on_time_pct == null ? "—" : Math.round(o.on_time_pct) + "%"}</b> on time (${esc(o.basis)}, ≤${o.on_time_limit} min) · ${o.n || 0} ${o.source === "aerodatabox" ? "flights" : "runs"}</div>
      ${panelBody(o, false)}</div>`).join("")}</details>`;
  }
  html += (st.notes || []).map((n) => `<p class="note">${esc(n)}</p>`).join("") + (st.errors || []).map((e) => `<p class="err">${esc(e)}</p>`).join("");
  el.innerHTML = html;
}

function legChips(o) {
  const legs = (o.legs || []).filter((l) => l.mode !== "walk" || l.minutes >= 3);
  return legs.map((l) => l.mode === "walk"
    ? `<span class="leg walk">${ic("walk")}${l.minutes}′</span>`
    : `<span class="leg">${ic(MODE_ICON[l.mode] || "pin")}${esc(l.line || l.mode)}</span>`).join(`<span class="leg-sep">›</span>`);
}
function geoLink(lat, lon, label) { return `geo:${lat},${lon}?q=${lat},${lon}(${encodeURIComponent(label || "Destination")})`; }

function renderRoutes(d, t) {
  const el = $("#c-routes");
  const on = d.onward;
  let html = `<h2>${ic("home")} Getting there &amp; onward</h2>`;
  const leave = d.leave;
  if (leave && leave.at && t.state !== "past") {
    const late = new Date(leave.at) < new Date() && new Date(t.sched_dep) > new Date();
    html += `<div class="opt"><div class="opt-top"><b>${late ? "Should have left" : "Leave"} ${esc(leave.from)} by ${fTime(leave.at)}</b><span class="muted">${esc(dur(leave.minutes))}</span></div>
      <div class="small muted">${esc(leave.summary || "")} · arriving ${leave.buffer_min} min before departure${leave.estimated ? " (estimate)" : ""}</div></div>`;
  }
  if (on.note) html += `<p class="note">${esc(on.note)}</p>`;
  if ((on.routes || []).length) html += `<p class="small muted" style="margin:6px 0 0">From ${esc(on.from)}${on.when ? ` · leaving around ${fTime(on.when, t.arr_tz)}` : ""}</p>`;
  for (const r of on.routes || []) {
    const icon = r.kind === "home" ? "home" : r.kind === "stay" ? "pin" : "map";
    html += `<div class="route-target"><h3>${ic(icon, "sm")} ${esc(r.label)}<span class="small muted">· ${esc(r.km)} km</span></h3>`;
    if (r.error && !(r.options || []).length) html += `<p class="note">${esc(r.error)}</p>`;
    for (const o of (r.options || []).slice(0, 3)) {
      html += `<div class="opt"><div class="opt-top"><b>${esc(dur(o.minutes))}</b><span>${o.start ? fTime(o.start, t.arr_tz) + " → " + fTime(o.end, t.arr_tz) : ""}</span>
        <span class="muted">${o.transfers ? o.transfers + (o.transfers === 1 ? " change" : " changes") : "direct"}${o.fare ? ` · £${o.fare.toFixed(2)}` : ""}</span></div>
        <div class="legs">${legChips(o)}</div></div>`;
    }
    html += `<a class="btn text" href="${esc(geoLink(r.lat, r.lon, r.label))}">${ic("map", "sm")} Open in maps</a></div>`;
  }
  const attr = [];
  if ((on.routes || []).some((r) => r.provider === "tfl")) attr.push("Powered by TfL Open Data");
  if ((on.routes || []).some((r) => r.provider === "transitous")) attr.push(`Routing by <a href="https://transitous.org/sources/" target="_blank" rel="noopener noreferrer">Transitous and its data sources</a>, © OpenStreetMap contributors`);
  if (attr.length) html += `<div class="attrib">${attr.join(" · ")}</div>`;
  el.innerHTML = html;
}

const REM_LABEL = { night_before: "Pack & passport", checkin: "Online check-in", leave: "Time to leave", departing_soon: "Departing soon", custom: "Reminder" };
const remLabel = (r, t) => (r.kind === "night_before" && t.kind !== "flight" ? "Pack the night before" : REM_LABEL[r.kind] || r.kind);
function renderReminders(t) {
  const el = $("#c-rem");
  const rows = (t.reminders || []).map((r) => {
    const status = r.status === "sent" ? "sent ✓" : r.status === "skipped" ? "skipped" : r.status === "failed" ? "failed" : "";
    return `<li><span class="muted">${ic("bell", "sm")}</span><div class="grow"><div class="t1">${esc(r.auto ? remLabel(r, t) : r.title)}</div>
      <div class="t2">${esc(fDayTime(r.due, t.dep_tz))}${status ? " · " + status : ""}${r.auto ? " · " + esc(r.title) : ""}</div></div>
      ${r.status === "pending" ? `<label class="switch"><input type="checkbox" data-rem="${r.id}" ${r.enabled ? "checked" : ""}><span></span></label>` : ""}
      ${!r.auto ? `<button class="icon-btn" data-del-rem="${r.id}" aria-label="Delete">${ic("delete", "sm")}</button>` : ""}</li>`;
  }).join("");
  el.innerHTML = `<h2>${ic("bell")} Reminders</h2>${rows ? `<ul class="list">${rows}</ul>` : `<p class="muted">None scheduled.</p>`}
    <hr class="soft"><label class="f">Add a reminder<input class="in" id="r-text" placeholder="Don't forget your passport" maxlength="200"></label>
    <div class="row"><label class="f">When<select class="in" id="r-when">
      <option value="-180">3 h before</option><option value="-1440">1 day before</option><option value="-4320">3 days before</option>
      <option value="-10080">1 week before</option><option value="custom">At a time…</option></select></label>
      <label class="f" id="r-at-wrap" hidden>Time (${esc(tzAbbr(t.sched_dep, t.dep_tz))})<input class="in" type="datetime-local" id="r-at"></label></div>
    <div class="actions"><button class="btn tonal" id="r-add">${ic("add")} Add</button></div>`;
  $("#r-when").addEventListener("change", () => { $("#r-at-wrap").hidden = $("#r-when").value !== "custom"; });
  $$("[data-rem]", el).forEach((cb) => cb.addEventListener("change", async () => {
    try { await api(`/reminders/${cb.dataset.rem}`, { method: "PUT", body: { enabled: cb.checked } }); toast(cb.checked ? "Reminder on" : "Reminder off"); }
    catch (e) { toast(e.message); cb.checked = !cb.checked; }
  }));
  $$("[data-del-rem]", el).forEach((b) => b.addEventListener("click", async () => {
    await api(`/reminders/${b.dataset.delRem}`, { method: "DELETE" });
    t.reminders = t.reminders.filter((r) => String(r.id) !== b.dataset.delRem); renderReminders(t);
  }));
  $("#r-add").addEventListener("click", async () => {
    const text = $("#r-text").value.trim();
    if (!text) { toast("Type what to remind you about."); return; }
    const when = $("#r-when").value;
    const body = { text };
    if (when === "custom") { if (!$("#r-at").value) { toast("Pick a time."); return; } body.due_local = $("#r-at").value.slice(0, 16); }
    else body.offset_min = +when;
    try { const nt = await api(`/trips/${t.id}/reminders`, { method: "POST", body }); t.reminders = nt.reminders; renderReminders(t); toast("Reminder added"); }
    catch (e) { toast(e.message); }
  });
}

function renderChecklist(t) {
  const el = $("#c-check");
  const items = t.checklist || [];
  el.innerHTML = `<h2>${ic("luggage")} Packing list<span class="grow"></span><span class="small muted">${items.filter((i) => i.done).length}/${items.length}</span></h2>
    <ul class="list">${items.map((it, i) => `<li class="${it.done ? "done" : ""}"><button class="check ${it.done ? "on" : ""}" data-ci="${i}" aria-label="Packed">${it.done ? ic("check") : ""}</button>
      <div class="grow t1">${esc(it.text)}</div><button class="icon-btn" data-cd="${i}" aria-label="Remove">${ic("delete", "sm")}</button></li>`).join("")}</ul>
    <div class="row" style="grid-template-columns:1fr auto;align-items:end"><input class="in" id="c-new" placeholder="Add item" maxlength="60"><button class="btn tonal" id="c-add">${ic("add")}</button></div>
    <p class="note">Unpacked items go into the night-before and time-to-leave pushes.</p>`;
  const save = async () => {
    try { const nt = await api(`/trips/${t.id}`, { method: "PUT", body: { checklist: t.checklist } }); t.checklist = nt.checklist; renderChecklist(t); }
    catch (e) { toast(e.message); }
  };
  $$("[data-ci]", el).forEach((b) => b.addEventListener("click", () => { const it = t.checklist[+b.dataset.ci]; it.done = !it.done; save(); }));
  $$("[data-cd]", el).forEach((b) => b.addEventListener("click", () => { t.checklist.splice(+b.dataset.cd, 1); save(); }));
  const add = () => { const v = $("#c-new").value.trim(); if (!v) return; t.checklist.push({ text: v, done: false }); save(); };
  $("#c-add").addEventListener("click", add);
  $("#c-new").addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
}

function renderDetails(t) {
  const el = $("#c-details");
  const lp = localParts(t.sched_dep, t.dep_tz || homeTz());
  const la = t.sched_arr ? localParts(t.sched_arr, t.arr_tz || homeTz()).time : "";
  const liveOn = !(t.options && t.options.live_alerts === false);
  el.innerHTML = `<h2>${ic("pin")} Details</h2>
    <div class="row"><label class="f">Booking ref<input class="in" id="d-ref" value="${esc(t.booking_ref || "")}" autocapitalize="characters"></label>
    <label class="f">Seat<input class="in" id="d-seat" value="${esc(t.seat || "")}" autocapitalize="characters"></label></div>
    <label class="f">Staying at<div class="typeahead"><input class="in" id="d-stay" value="${esc(t.stay_name || "")}" placeholder="Hotel or address" autocomplete="off"></div></label>
    <label class="f">Notes<textarea class="in" id="d-notes">${esc(t.notes || "")}</textarea></label>
    <div class="row3"><label class="f">Date<input class="in" type="date" id="d-date" value="${lp.date}"></label>
      <label class="f">Departs<input class="in" type="time" id="d-dt" value="${lp.time}"></label>
      <label class="f">Arrives<input class="in" type="time" id="d-at" value="${la}"></label></div>
    <ul class="list" style="margin-top:8px"><li><div class="grow"><div class="t1">Live alerts on travel day</div><div class="t2">Delays, ${t.kind === "flight" ? "gate" : "platform"}, cancellation, arrival</div></div>
      <label class="switch"><input type="checkbox" id="d-live" ${liveOn ? "checked" : ""}><span></span></label></li></ul>
    <div class="actions"><button class="btn danger" id="d-del">${ic("delete", "sm")} Delete</button><button class="btn" id="d-save">Save</button></div>`;
  const stay = $("#d-stay");
  typeahead(stay, placeFetch, placeRender, (p) => { stay.value = p.name; stay.dataset.lat = p.lat; stay.dataset.lon = p.lon; });
  $("#d-live").addEventListener("change", async (e) => {
    try { await api(`/trips/${t.id}`, { method: "PUT", body: { live_alerts: e.target.checked } }); toast(e.target.checked ? "Live alerts on" : "Live alerts off"); }
    catch (err) { toast(err.message); }
  });
  $("#d-save").addEventListener("click", async () => {
    const body = { booking_ref: $("#d-ref").value, seat: $("#d-seat").value, notes: $("#d-notes").value };
    if (stay.dataset.lat) body.stay = { name: stay.value, lat: +stay.dataset.lat, lon: +stay.dataset.lon };
    else if (!stay.value.trim() && t.stay_name) body.clear_stay = true;
    if ($("#d-date").value !== lp.date) body.date = $("#d-date").value;
    if ($("#d-dt").value && $("#d-dt").value !== lp.time) body.dep_time = $("#d-dt").value;
    if ($("#d-at").value && $("#d-at").value !== la) body.arr_time = $("#d-at").value;
    try { await api(`/trips/${t.id}`, { method: "PUT", body }); toast("Saved"); viewTrip(t.id); } catch (e) { toast(e.message); }
  });
  let armed = false;
  $("#d-del").addEventListener("click", async (e) => {
    if (!armed) { armed = true; e.currentTarget.innerHTML = `${ic("delete", "sm")} Tap again to delete`; setTimeout(() => { armed = false; }, 4000); return; }
    await api(`/trips/${t.id}`, { method: "DELETE" }); toast("Trip deleted"); location.hash = "#/";
  });
}

/* ---------------------------------------------------------------- settings */
const CENTRES = [
  { name: "Charing Cross", lat: 51.5080, lon: -0.1247 }, { name: "Bank", lat: 51.5133, lon: -0.0890 },
  { name: "Oxford Circus", lat: 51.5152, lon: -0.1419 }, { name: "Liverpool Street", lat: 51.5178, lon: -0.0823 },
  { name: "King's Cross", lat: 51.5308, lon: -0.1238 },
];

async function viewSettings() {
  clearTimers();
  app.innerHTML = bar("Settings", true, [themeBtn()]) + `<main id="set"><div class="sk"></div><div class="sk"></div></main>`;
  bindBar();
  try {
    const [s, c] = await Promise.all([api("/settings"), api("/config")]);
    state.settings = s.settings; state.places = s.places; state.config = c;
  } catch (e) { $("#set").innerHTML = errorCard(e); return; }
  const s = state.settings, c = state.config, P = c.providers;
  const prov = (key, name, extra) => `<div class="provider"><span class="dot ${P[key].configured ? "on" : ""}"></span><div class="grow">
    <div class="t1">${esc(name)}</div><div class="t2 small muted">${P[key].configured ? esc(extra || "Connected") : "Not configured"}</div></div></div>`;
  $("#set").innerHTML = `
    <div class="card"><h2>${ic("home")} Your places</h2>
      <p class="note" style="margin-top:0">Used for "time to leave" and the ways home. Coordinates sent for routing are rounded to about 100 m.
      Searching sends what you type to Transitous / postcodes.io; "Use my location" stays on your phone and Pi.</p>
      <ul class="list">${state.places.map((p) => `<li><span class="muted">${ic(p.is_home ? "home" : "pin", "sm")}</span><div class="grow"><div class="t1">${esc(p.name)}${p.is_home ? ` <span class="chip primary">Home</span>` : ""}</div>
        <div class="t2">${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</div></div><button class="icon-btn" data-del-place="${p.id}" aria-label="Delete">${ic("delete", "sm")}</button></li>`).join("") || `<li class="muted">No places yet.</li>`}</ul>
      <hr class="soft"><label class="f">Find a place<div class="typeahead"><input class="in" id="p-q" placeholder="Postcode, address or station" autocomplete="off"></div></label>
      <div class="row"><label class="f">Name<input class="in" id="p-name" placeholder="Home"></label>
      <label class="f">&nbsp;<button class="btn tonal block" id="p-gps" type="button">${ic("gps", "sm")} Use my location</button></label></div>
      <ul class="list"><li><div class="grow t1">This is home</div><label class="switch"><input type="checkbox" id="p-home" ${state.places.some((p) => p.is_home) ? "" : "checked"}><span></span></label></li></ul>
      <p class="small muted" id="p-coords"></p>
      <div class="actions"><button class="btn" id="p-save">Save place</button></div></div>

    <div class="card"><h2>${ic("bell")} Reminders</h2>
      <div class="row"><label class="f">Night-before reminder<input class="in" type="time" id="s-night" value="${esc(s.night_before_time)}"></label>
      <label class="f">Check-in reminder (h before)<input class="in" type="number" min="1" max="72" id="s-checkin" value="${s.checkin_hours}"></label></div>
      <div class="row"><label class="f">At the airport (min before)<input class="in" type="number" min="30" max="300" id="s-abuf" value="${s.airport_buffer_min}"></label>
      <label class="f">At the station (min before)<input class="in" type="number" min="0" max="120" id="s-sbuf" value="${s.station_buffer_min}"></label></div>
      <ul class="list" style="margin-top:8px">
        <li><div class="grow t1">Pack & passport (night before; same morning for afternoon departures)</div><label class="switch"><input type="checkbox" id="s-nb" ${s.night_before_enabled ? "checked" : ""}><span></span></label></li>
        <li><div class="grow t1">Online check-in</div><label class="switch"><input type="checkbox" id="s-ci" ${s.checkin_enabled ? "checked" : ""}><span></span></label></li>
        <li><div class="grow t1">Time to leave</div><label class="switch"><input type="checkbox" id="s-lv" ${s.leave_enabled ? "checked" : ""}><span></span></label></li>
        <li><div class="grow t1">Live alerts on travel day</div><label class="switch"><input type="checkbox" id="s-live" ${s.live_alerts ? "checked" : ""}><span></span></label></li></ul>
      <div class="row"><label class="f">Alert flight delays from (min)<input class="in" type="number" min="5" max="120" id="s-fd" value="${s.delay_alert_min}"></label>
      <label class="f">Alert train delays from (min)<input class="in" type="number" min="1" max="60" id="s-td" value="${s.train_delay_alert_min}"></label></div>
      <label class="f">Packing list for flights (one per line)<textarea class="in" id="s-clf">${esc(s.checklist_flight.join("\n"))}</textarea></label>
      <label class="f">Packing list for trains<textarea class="in" id="s-clt">${esc(s.checklist_train.join("\n"))}</textarea></label>
      <label class="f">"City centre" when you land in London<select class="in" id="s-centre">${CENTRES.map((x) => `<option ${x.name === s.london_centre.name ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
      <p class="note">Changes apply to trips you add or edit from now on.</p>
      <div class="actions"><button class="btn" id="s-save">Save</button></div></div>

    <div class="card"><h2>${ic("bell")} Notifications</h2>
      <p class="muted" style="margin-top:0">Pushed to your ntfy server, topic <b>${esc(P.ntfy.topic)}</b>. Subscribe to it in the ntfy app on your Pixel.</p>
      <div class="actions"><button class="btn tonal" id="n-test">Send a test</button></div></div>

    <div class="card"><h2>${ic("refresh")} Data sources</h2>
      ${prov("flightaware", "FlightAware AeroAPI", `$${P.flightaware.spend.toFixed(2)} of $${P.flightaware.budget.toFixed(2)} budget this month`)}
      ${prov("aerodatabox", "AeroDataBox", `${P.aerodatabox.units} of ${P.aerodatabox.cap || "∞"} units this month (${P.aerodatabox.via})`)}
      ${prov("hsp", "National Rail history (HSP)", `${P.hsp.calls} calls this month`)}
      ${prov("ldb", "National Rail live boards", `${P.ldb.calls} calls this month`)}
      ${prov("viaggiatreno", "Trenitalia ViaggiaTreno", `${P.viaggiatreno.calls} calls this month`)}
      ${prov("tfl", "TfL journey planner", P.tfl.app_key ? "With app key" : "No app key (lower rate limit)")}
      ${prov("transitous", "Transitous routing", `${P.transitous.calls} calls this month`)}
      <p class="note">Keys live in the .env file on the Pi, never in the app.</p></div>

    <div class="card"><h2>${ic("luggage")} Your data</h2>
      <p class="muted" style="margin-top:0">Everything is stored in one SQLite file on your server. Nothing is shared; providers only see flight numbers, station codes and rounded coordinates.</p>
      <div class="actions"><button class="btn tonal" id="e-export">Export JSON</button><button class="btn danger" id="e-wipe">Delete everything</button></div></div>

    <div class="card"><h2>${ic("clock")} About</h2>
      <p class="small muted" style="margin-top:0">Puntuale ${esc(c.version)} · MIT licence. Rail data: National Rail Enquiries (Darwin/HSP, OGL). Journey planning powered by TfL Open Data and
      <a href="https://transitous.org/sources/" target="_blank" rel="noopener noreferrer">Transitous</a> (© OpenStreetMap contributors). Airports: mwgg/Airports (MIT). GB stations: davwheat/uk-railway-stations (ODbL).
      Flight data: FlightAware, AeroDataBox. Italian trains: ViaggiaTreno (unofficial).</p>
      ${window.PuntualeApp ? `<div class="actions"><button class="btn tonal" id="a-server">Change server address</button></div>` : ""}</div>`;

  // places
  const pq = $("#p-q");
  let picked = null;
  const showCoords = () => { $("#p-coords").textContent = picked ? `${picked.lat.toFixed(5)}, ${picked.lon.toFixed(5)}` : ""; };
  typeahead(pq, placeFetch, placeRender, (p) => { picked = { lat: p.lat, lon: p.lon }; pq.value = p.name; if (!$("#p-name").value) $("#p-name").value = p.name; showCoords(); });
  $("#p-gps").addEventListener("click", () => {
    if (!navigator.geolocation) { toast("Location isn't available in this browser."); return; }
    navigator.geolocation.getCurrentPosition((pos) => { picked = { lat: pos.coords.latitude, lon: pos.coords.longitude }; showCoords(); toast("Got your location"); },
      (err) => toast(`Location failed: ${err.message}`), { enableHighAccuracy: true, timeout: 15000 });
  });
  $("#p-save").addEventListener("click", async () => {
    if (!picked) { toast("Search for a place or use your location first."); return; }
    const name = $("#p-name").value.trim() || ($("#p-home").checked ? "Home" : "Place");
    try { await api("/places", { method: "POST", body: { name, lat: picked.lat, lon: picked.lon, is_home: $("#p-home").checked } }); toast("Place saved"); viewSettings(); }
    catch (e) { toast(e.message); }
  });
  $$("[data-del-place]").forEach((b) => b.addEventListener("click", async () => { await api(`/places/${b.dataset.delPlace}`, { method: "DELETE" }); viewSettings(); }));

  $("#s-save").addEventListener("click", async () => {
    const lines = (id) => $(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
    const centre = CENTRES.find((x) => x.name === $("#s-centre").value) || CENTRES[0];
    const values = {
      night_before_time: $("#s-night").value || "21:00", checkin_hours: +$("#s-checkin").value || 24,
      airport_buffer_min: +$("#s-abuf").value || 120, station_buffer_min: +$("#s-sbuf").value || 0,
      night_before_enabled: $("#s-nb").checked, checkin_enabled: $("#s-ci").checked, leave_enabled: $("#s-lv").checked,
      live_alerts: $("#s-live").checked, delay_alert_min: +$("#s-fd").value || 15, train_delay_alert_min: +$("#s-td").value || 5,
      checklist_flight: lines("#s-clf"), checklist_train: lines("#s-clt"), london_centre: centre,
    };
    try { await api("/settings", { method: "PUT", body: { values } }); toast("Settings saved"); } catch (e) { toast(e.message); }
  });
  $("#n-test").addEventListener("click", async () => {
    try { await api("/notify/test", { method: "POST" }); toast("Sent. Check the ntfy app."); } catch (e) { toast(e.message, 6000); }
  });
  $("#e-export").addEventListener("click", () => { window.location.href = "/api/export?download=1"; });
  const srv = $("#a-server");
  if (srv) srv.addEventListener("click", () => window.PuntualeApp.changeServer());
  let armed = false;
  $("#e-wipe").addEventListener("click", async (e) => {
    if (!armed) { armed = true; e.currentTarget.textContent = "Tap again: deletes all trips"; setTimeout(() => { armed = false; }, 4000); return; }
    try { await api("/wipe", { method: "POST", body: { confirm: "DELETE" } }); toast("All data deleted"); state.places = []; location.hash = "#/"; }
    catch (err) { toast(err.message); }
  });
}

/* ---------------------------------------------------------------- router & boot */
function route() {
  clearTimers();
  window.scrollTo(0, 0);
  const h = location.hash || "#/";
  const m = h.match(/^#\/trip\/(\d+)/);
  if (m) return viewTrip(+m[1]);
  if (h.startsWith("#/add")) return viewAdd();
  if (h.startsWith("#/settings")) return viewSettings();
  return viewTrips();
}
window.addEventListener("hashchange", route);

(async function boot() {
  try {
    const [c, s] = await Promise.all([api("/config"), api("/settings")]);
    state.config = c; state.settings = s.settings; state.places = s.places;
  } catch (e) { /* offline: views show cached data via the service worker */ }
  route();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
})();
