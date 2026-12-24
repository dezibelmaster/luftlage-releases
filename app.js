// Luftlage Web: Karte mit Flugzeugen in der Nähe, Infokarte, Flugspur, Strecke, Flughäfen,
// Filter, Regenradar, Besonderes und Notfälle weltweit.
import {
  proxyBase, loadTables, airports, airlineInfo, logoUrls, typeName, country, specialReason, SQUAWKS, KINDS, kindOf, planeClass,
  distanceKm, positionAt, fetchAircraft, fetchByCallsign, fetchByHex, fetchSquawk, fetchRoute, fetchPhoto, fetchAircraftInfo,
  fetchTrack, fetchMetar, fetchDepartures, DEPARTURES_ICAO, fetchRainRadar, flyItaly,
} from "./data.js";
import { Overlay, altitudeColor } from "./overlay.js";
import { units, speedText, distText, altText, climbText } from "./units.js";
import { tr, LOCALE, langMode, setLang } from "./i18n.js";

const VERSION = "1.282";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const small = () => window.innerWidth < 820;

// ---------- Einstellungen ----------
const store = {
  get: (k, d) => { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const prefs = {
  get style() { return localStorage.getItem("style") || "auto"; },
  set style(v) { localStorage.setItem("style", v); },
  get labelMode() { return store.get("labelMode", "logo"); },
  set labelMode(v) { store.set("labelMode", v); },
  get ground() { return store.get("ground2", true); },
  set ground(v) { store.set("ground2", v); },
  get airports() { return store.get("airports", true); },
  set airports(v) { store.set("airports", v); },
  get radar() { return store.get("radar", false); },
  set radar(v) { store.set("radar", v); },
};
const DEFAULT_FILTER = { kinds: KINDS.map((k) => k[0]), airline: "", type: "", altMin: 0, altMax: 45000, bigOnly: false };
let filter = { ...DEFAULT_FILTER, ...store.get("filter", {}) };
const filterActive = () => filter.kinds.length !== KINDS.length || filter.airline.trim() || filter.type.trim() || filter.altMin > 0 || filter.altMax < 45000 || filter.bigOnly;

function matches(a) {
  if (!prefs.ground && a.onGround) return false;
  if (!filter.kinds.includes(kindOf(a))) return false;
  if (filter.bigOnly && !["WIDE", "QUAD", "A380"].includes(planeClass(a))) return false;
  if (filter.airline.trim()) {
    const q = filter.airline.trim().toLowerCase();
    const al = airlineInfo(a.callsign);
    if (![al?.name, al?.icao, al?.iata, a.owner].some((x) => x && x.toLowerCase().includes(q))) return false;
  }
  if (filter.type.trim()) {
    const q = filter.type.trim().toLowerCase();
    if (![a.typeCode, typeName(a.typeCode, a.typeDesc)].some((x) => x && x.toLowerCase().includes(q))) return false;
  }
  if (filter.altMin > 0 || filter.altMax < 45000) {
    const alt = a.onGround ? 0 : a.altFt;
    if (alt == null || alt < filter.altMin || (filter.altMax < 45000 && alt > filter.altMax)) return false;
  }
  return true;
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const effStyle = () => (prefs.style === "auto" ? (darkQuery.matches ? "dark" : "liberty") : prefs.style);
function styleUrl() {
  if (effStyle() === "sat") {
    return {
      version: 8,
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      sources: { r: { type: "raster", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], tileSize: 256, maxzoom: 19, attribution: "© Esri, Maxar, Earthstar Geographics" } },
      layers: [{ id: "bg", type: "background", paint: { "background-color": "#20262e" } }, { id: "r", type: "raster", source: "r" }],
    };
  }
  return "https://tiles.openfreemap.org/styles/" + effStyle();
}
const darkMap = () => ["dark", "fiord", "sat"].includes(effStyle());

// ---------- Karte ----------
const saved = store.get("view", null);
const map = new maplibregl.Map({
  container: "map",
  style: styleUrl(),
  center: saved ? [saved.lon, saved.lat] : [10.4, 51.1],
  zoom: saved ? saved.zoom : 6,
  attributionControl: { compact: true },
  dragRotate: false,
  pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
// Zeichenebene unter den Kartenknöpfen (Quellenangabe) einhängen
map.getContainer().insertBefore($("overlay"), map.getContainer().querySelector(".maplibregl-control-container"));
const overlay = new Overlay(map, $("overlay"));
overlay.labelMode = prefs.labelMode;
overlay.showAirports = prefs.airports;

let radar = null;
function setupLayers() {
  const empty = { type: "FeatureCollection", features: [] };
  map.addSource("trail", { type: "geojson", data: empty });
  map.addSource("route", { type: "geojson", data: empty });
  if (radar && prefs.radar) addRadar();
  map.addLayer({ id: "route", type: "line", source: "route", paint: { "line-color": "rgb(40,90,200)", "line-width": 2, "line-dasharray": [5, 3.5], "line-opacity": 0.85 } });
  map.addLayer({ id: "trail", type: "line", source: "trail", layout: { "line-cap": "round" }, paint: { "line-color": ["get", "color"], "line-width": 3.5 } });
  drawSelection();
}
map.on("style.load", setupLayers);

function addRadar() {
  if (!radar || map.getSource("radar")) return;
  map.addSource("radar", { type: "raster", tiles: [radar.tiles], tileSize: 256, maxzoom: 7, attribution: tr("Regenradar © RainViewer", "Rain radar © RainViewer") });
  map.addLayer({ id: "radar", type: "raster", source: "radar", paint: { "raster-opacity": 0.6 } }, map.getLayer("route") ? "route" : undefined);
}
function removeRadar() {
  if (map.getLayer("radar")) map.removeLayer("radar");
  if (map.getSource("radar")) map.removeSource("radar");
}
async function updateRadar() {
  if (!prefs.radar) return removeRadar();
  try {
    const r = await fetchRainRadar();
    if (!r) return;
    if (radar?.tiles !== r.tiles) { radar = r; removeRadar(); }
    radar = r;
    if (map.isStyleLoaded()) addRadar();
    setInfo(`${tr("Regenradar: Stand", "Rain radar: as of")} ${new Date(r.time).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}${tr(" Uhr", "")}`);
  } catch (e) { /* nächster Versuch */ }
}
setInterval(updateRadar, 5 * 60000);

// ---------- Zustand ----------
let planes = new Map(); // hex -> Flugzeug (alle geladenen)
let selected = null;
let selRoute, selTrail = [], selTrackSource = null, selPhoto, selInfo;
let lastSource = "";
let home = store.get("home", null);
overlay.home = home;
const announced = new Set();

function visiblePlanes() {
  return [...planes.values()].filter((a) => a.hex === selected || matches(a));
}
function render() {
  overlay.planes = visiblePlanes();
  overlay.selected = selected;
  overlay.invalidate();
}

// ---------- Hinweise oben ----------
let infoTimer = null;
function setStatus(text, warn = false, onClick = null) {
  const s = $("status");
  s.textContent = text || "";
  s.classList.toggle("warn", !!warn);
  s.onclick = onClick;
  s.style.cursor = onClick ? "pointer" : "";
}
function setInfo(text) {
  setStatus(text);
  clearTimeout(infoTimer);
  infoTimer = setTimeout(() => { if ($("status").textContent === text) setStatus(""); }, 4000);
}

// ---------- Abruf ----------
let busy = false, failures = 0;
async function refresh() {
  if (busy || document.hidden) return;
  if (!proxyBase()) return setStatus(tr("Die Zwischenstation ist noch nicht eingerichtet – Flugzeuge können noch nicht geladen werden.", "The relay is not set up yet – aircraft cannot be loaded."), true);
  busy = true;
  try {
    const c = map.getCenter(), b = map.getBounds();
    const radiusKm = Math.max(distanceKm(c.lat, c.lng, b.getNorth(), b.getEast()), distanceKm(c.lat, c.lng, b.getSouth(), b.getWest()));
    const { list, source } = await fetchAircraft(c.lat, c.lng, radiusKm / 1.852 + 5);
    const next = new Map();
    for (const a of list) next.set(a.hex, a);
    if (selected && !next.has(selected) && planes.has(selected)) next.set(selected, planes.get(selected));
    planes = next;
    lastSource = source;
    if (failures >= 2) setStatus("");
    failures = 0;
    const a = selected && planes.get(selected);
    if (a) {
      const last = selTrail[selTrail.length - 1];
      if (!last || last.lat !== a.lat || last.lon !== a.lon) selTrail.push({ lat: a.lat, lon: a.lon, altFt: a.altFt, onGround: a.onGround });
      renderCard(false);
      drawSelection();
    }
    announceEmergencies(list);
    render();
    if (!$("special").hidden && specialTab === "near") renderSpecial();
  } catch (e) {
    failures++;
    if (failures >= 2) setStatus(tr("Flugdaten gerade nicht erreichbar – neuer Versuch läuft …", "Flight data currently unavailable – retrying …"), true);
  } finally {
    busy = false;
  }
}

/** Notfall im Kartenausschnitt: einmal oben melden, antippen öffnet das Flugzeug. */
function announceEmergencies(list) {
  for (const a of list) {
    if (!a.squawk || !SQUAWKS[a.squawk] || announced.has(a.hex + a.squawk)) continue;
    announced.add(a.hex + a.squawk);
    setStatus(`⚠ ${a.callsign || a.registration || a.hex.toUpperCase()}: Squawk ${a.squawk} – ${SQUAWKS[a.squawk]}. ${tr("Antippen zum Anzeigen", "Tap to show")}`, true, () => {
      setStatus("");
      select(a.hex, { fly: true });
    });
    break;
  }
}

let refreshTimer = null;
function scheduleRefresh(delay = 0) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => { await refresh(); scheduleRefresh(5000); }, delay);
}
map.on("moveend", () => {
  const c = map.getCenter();
  store.set("view", { lat: c.lat, lon: c.lng, zoom: map.getZoom() });
  scheduleRefresh(400);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleRefresh(0); });
setInterval(() => { if (!document.hidden) overlay.invalidate(); }, 1000);

// ---------- Antippen ----------
map.on("click", (e) => {
  const hex = overlay.pickPlane(e.point.x, e.point.y);
  if (hex) return select(hex);
  const ap = overlay.pickAirport(e.point.x, e.point.y);
  if (ap) return openAirport(ap);
  if (small()) closePanels();
});

function openPanel(id) {
  for (const p of ["card", "settings", "filters", "special"]) $(p).hidden = p !== id;
  $(id).scrollTop = 0;
}
function closePanels() {
  for (const p of ["card", "settings", "filters", "special"]) $(p).hidden = true;
  if (selected || overlay.openAirport) {
    selected = null;
    overlay.openAirport = null;
    history.replaceState(null, "", location.pathname);
    drawSelection();
    render();
  }
}
document.querySelectorAll(".close").forEach((b) => (b.onclick = closePanels));

// ---------- Flugzeug-Infokarte ----------
async function select(hex, opts = {}) {
  const a = planes.get(hex);
  if (!a) return;
  selected = hex;
  overlay.openAirport = null;
  selRoute = undefined; selPhoto = undefined; selInfo = undefined; selTrackSource = null;
  selTrail = [{ lat: a.lat, lon: a.lon, altFt: a.altFt, onGround: a.onGround }];
  openPanel("card");
  $("cardBody").dataset.hex = "";
  renderCard(true);
  drawSelection();
  render();
  history.replaceState(null, "", "?flug=" + hex);
  if (opts.fly) map.flyTo({ center: [a.lon, a.lat], zoom: Math.max(map.getZoom(), 8) });
  const still = () => selected === hex;
  fetchRoute(a).catch(() => null).then((r) => { if (still()) { selRoute = r; renderCard(true); drawSelection(); } });
  fetchPhoto(hex).then((ph) => { if (still()) { selPhoto = ph; renderCard(true); } });
  if (!(a.registration && a.typeCode)) fetchAircraftInfo(hex).then((i) => { if (still()) { selInfo = i; renderCard(true); } });
  fetchTrack(hex).then((t) => {
    if (still() && t) { selTrail = t.points.concat(selTrail.slice(-1)); selTrackSource = t.source; drawSelection(); renderCard(true); }
  });
}

const rad = (d) => (d * Math.PI) / 180;
function greatCircle(a, b, n = 64) {
  const p1 = [rad(a[1]), rad(a[0])], p2 = [rad(b[1]), rad(b[0])];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2[0] - p1[0]) / 2) ** 2 + Math.cos(p1[0]) * Math.cos(p2[0]) * Math.sin((p2[1] - p1[1]) / 2) ** 2));
  if (d < 1e-6) return [a, b];
  const out = [];
  let prevLon = null;
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1[0]) * Math.cos(p1[1]) + B * Math.cos(p2[0]) * Math.cos(p2[1]);
    const y = A * Math.cos(p1[0]) * Math.sin(p1[1]) + B * Math.cos(p2[0]) * Math.sin(p2[1]);
    const z = A * Math.sin(p1[0]) + B * Math.sin(p2[0]);
    let lon = (Math.atan2(y, x) * 180) / Math.PI;
    // Über die Datumsgrenze ohne Sprung
    if (prevLon != null) while (lon - prevLon > 180) lon -= 360;
    if (prevLon != null) while (lon - prevLon < -180) lon += 360;
    prevLon = lon;
    out.push([lon, (Math.atan2(z, Math.sqrt(x * x + y * y)) * 180) / Math.PI]);
  }
  return out;
}

function drawSelection() {
  if (!map.getSource("trail")) return;
  const a = selected && planes.get(selected);
  const trail = [], route = [];
  if (a) {
    for (let i = 0; i + 1 < selTrail.length; i++) {
      const p = selTrail[i], q = selTrail[i + 1];
      trail.push({ type: "Feature", properties: { color: altitudeColor(p.altFt, p.onGround) }, geometry: { type: "LineString", coordinates: [[p.lon, p.lat], [q.lon, q.lat]] } });
    }
    if (selRoute && selRoute.plausible) {
      const d = selRoute.airports[selRoute.airports.length - 1];
      route.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: greatCircle([a.lon, a.lat], [d.lon, d.lat]) } });
      // Ohne echte Flugspur: geschätzter Weg vom Start (Großkreis)
      if (selTrail.length < 3) {
        const o = selRoute.airports[0];
        route.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: greatCircle([o.lon, o.lat], [a.lon, a.lat]) } });
      }
    }
  }
  map.getSource("trail").setData({ type: "FeatureCollection", features: trail });
  map.getSource("route").setData({ type: "FeatureCollection", features: route });
}

const fmt = {
  alt: (a) => (a.onGround ? tr("am Boden", "on ground") : a.altFt == null ? "–" : altText(a.altFt)),
  speed: (a) => (a.speedKt == null ? "–" : speedText(a.speedKt)),
  vrate: (a) => {
    if (a.onGround || a.vRateFpm == null) return "–";
    if (Math.abs(a.vRateFpm) < 200) return tr("Reiseflug", "level");
    return (a.vRateFpm > 0 ? tr("steigt ", "climbing ") : tr("sinkt ", "descending ")) + climbText(a.vRateFpm);
  },
};
const apCode = (x) => x.iata || x.icao || x.name;

function values(a) {
  const ref = home || (() => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; })();
  const d = distanceKm(ref.lat, ref.lon, a.lat, a.lon);
  return {
    alt: fmt.alt(a),
    speed: fmt.speed(a),
    vrate: fmt.vrate(a),
    squawk: a.squawk ? a.squawk + (SQUAWKS[a.squawk] ? ` – ${SQUAWKS[a.squawk]}` : "") : "–",
    dist: `${distText(d)} ${home ? tr("von deinem Standort", "from your location") : tr("von der Kartenmitte", "from the map centre")}`,
  };
}
function progress(a) {
  if (!selRoute) return 0;
  const o = selRoute.airports[0], d = selRoute.airports[selRoute.airports.length - 1];
  const done = distanceKm(o.lat, o.lon, a.lat, a.lon), left = distanceKm(a.lat, a.lon, d.lat, d.lon);
  return Math.round((done / Math.max(1, done + left)) * 100);
}

function renderCard(full) {
  const a = selected && planes.get(selected);
  if (!a) return;
  const body = $("cardBody");
  if (!full && body.dataset.hex === a.hex) {
    for (const [k, v] of Object.entries(values(a))) {
      const el = body.querySelector(`[data-v="${k}"]`);
      if (el) el.textContent = v;
    }
    const pr = body.querySelector(".progress > div");
    if (pr) pr.style.width = progress(a) + "%";
    return;
  }
  body.dataset.hex = a.hex;
  const al = airlineInfo(a.callsign);
  const sp = specialReason(a);
  const type = typeName(a.typeCode, a.typeDesc) || selInfo?.type || tr("Unbekannter Typ", "Unknown type");
  const reg = a.registration || selInfo?.registration;
  const owner = a.owner || selInfo?.owner;
  const logos = logoUrls(al);
  let html = `<div class="head">
      ${logos.length ? `<img class="logo" src="${esc(logos[0])}" alt="" data-fallback="${esc(logos[1] || "")}" referrerpolicy="no-referrer">` : ""}
      <div><h2>${esc(a.callsign || reg || a.hex.toUpperCase())}</h2>
      <div class="sub">${esc([al?.name, type].filter(Boolean).join(" · "))}</div></div>
    </div>`;
  if (sp) html += `<span class="special ${sp.kind}">${esc(sp.label)}</span>`;
  if (selRoute === undefined) html += `<p class="note">${tr("Strecke wird gesucht …", "Looking up route …")}</p>`;
  else if (selRoute) {
    const o = selRoute.airports[0], d = selRoute.airports[selRoute.airports.length - 1];
    const mid = selRoute.airports.length > 2 ? selRoute.airports.slice(1, -1).map(apCode).join(", ") : "";
    html += `<div class="route">
        <div class="ap"><div class="code">${esc(apCode(o))}</div><div class="city">${esc(o.city || o.name)}</div></div>
        <div class="arrow">✈</div>
        <div class="ap right"><div class="code">${esc(apCode(d))}</div><div class="city">${esc(d.city || d.name)}</div></div>
      </div>`;
    if (selRoute.plausible) html += `<div class="progress"><div style="width:${progress(a)}%"></div></div>`;
    if (mid) html += `<p class="note">${tr("Zwischenlandung: ", "Stopover: ")}${esc(mid)}</p>`;
    if (!selRoute.plausible) html += `<p class="note warn">${tr("Die Strecke aus der Datenbank passt nicht zur Position – vermutlich veraltet.", "The route from the database does not match the position – probably outdated.")}</p>`;
    html += `<p class="note">${tr("Quelle: ", "Source: ")}${esc(selRoute.sources.join("/"))}${selRoute.note ? " · " + esc(selRoute.note) : ""}</p>`;
  } else if (a.callsign) html += `<p class="note">${tr("Keine Strecke bekannt.", "No route known.")}</p>`;
  if (selPhoto) {
    html += `<div class="photo"><img src="${esc(selPhoto.src)}" alt="${tr("Foto des Flugzeugs", "Photo of the aircraft")}" referrerpolicy="no-referrer">
      ${selPhoto.link ? `<a href="${esc(selPhoto.link)}" target="_blank" rel="noopener">© ${esc(selPhoto.photographer || "planespotters.net")}</a>` : ""}</div>`;
  }
  const v = values(a);
  const cell = (k, label, wide) => `<div class="${wide ? "wide" : ""}"><div class="k">${label}</div><div class="v" data-v="${k}">${esc(v[k])}</div></div>`;
  html += `<div class="grid">
      ${cell("alt", tr("Höhe", "Altitude"))}${cell("speed", tr("Geschwindigkeit", "Speed"))}
      ${cell("vrate", tr("Steigen/Sinken", "Climb/descent"))}${cell("squawk", "Squawk")}
      <div><div class="k">${tr("Kennzeichen", "Registration")}</div><div class="v">${esc(reg || "–")}</div></div>
      <div><div class="k">${tr("Typ", "Type")}</div><div class="v">${esc(a.typeCode || "–")}</div></div>
      <div class="wide"><div class="k">${tr("Flugzeug", "Aircraft")}</div><div class="v">${esc(type)}${a.year ? ` (${tr("Baujahr", "built in")} ${esc(a.year)})` : ""}</div></div>
      ${owner ? `<div class="wide"><div class="k">${tr("Halter", "Owner")}</div><div class="v">${esc(owner)}</div></div>` : ""}
      <div><div class="k">${tr("Registriert in", "Registered in")}</div><div class="v">${esc(country(a.hex) || "–")}</div></div>
      <div><div class="k">${tr("ICAO-Adresse", "ICAO address")}</div><div class="v">${esc(a.hex.toUpperCase())}</div></div>
      ${cell("dist", tr("Entfernung", "Distance"), true)}
    </div>
    <button class="action" id="btnShare">${tr("Flug teilen", "Share flight")}</button>
    <p class="small">${tr("Positionen: ", "Positions: ")}${esc(lastSource)}${selTrackSource ? ` · ${tr("Flugspur", "Track")}: ${esc(selTrackSource)}` : ""}</p>`;
  body.innerHTML = html;
  const logo = body.querySelector("img.logo");
  if (logo) logo.onerror = () => { const f = logo.dataset.fallback; if (f) { logo.dataset.fallback = ""; logo.src = f; } else logo.remove(); };
  $("btnShare").onclick = () => share(a);
}

async function share(a) {
  const url = location.origin + location.pathname + "?flug=" + a.hex;
  const title = `${a.callsign || a.registration || tr("Flugzeug", "Aircraft")} in Luftlage`;
  if (navigator.share) {
    try { await navigator.share({ title, url }); } catch (e) { /* abgebrochen */ }
  } else {
    try { await navigator.clipboard.writeText(url); setInfo(tr("Link kopiert", "Link copied")); } catch (e) { prompt(tr("Link zum Flug:", "Link to the flight:"), url); }
  }
}

// ---------- Flughafen ----------
async function openAirport(ap) {
  selected = null;
  overlay.openAirport = ap.icao;
  drawSelection();
  render();
  openPanel("card");
  const body = $("cardBody");
  body.dataset.hex = "";
  const head = `<div class="head"><div class="apbadge">${esc(ap.code)}</div>
    <div><h2>${esc(ap.name)}</h2><div class="sub">${esc([ap.city, ap.icao].filter(Boolean).join(" · "))}</div></div></div>`;
  // Wetter und Abflüge laden unabhängig voneinander
  body.innerHTML = head + "<div></div>";
  const wx = body.lastElementChild;
  showDepartures(ap, body);
  wx.innerHTML = `<p class="note">${tr("Flughafenwetter wird geladen …", "Loading airport weather …")}</p>`;
  let m = null;
  try { m = await fetchMetar(ap.icao); } catch (e) { /* kein Wetter */ }
  if (overlay.openAirport !== ap.icao || !wx.isConnected) return;
  if (!m) {
    wx.innerHTML = `<p class="note">${tr("Für diesen Flughafen gibt es gerade keine Wettermeldung (METAR).", "There is currently no weather report (METAR) for this airport.")}</p>`;
    return;
  }
  const age = Math.round((Date.now() - m.time) / 60000);
  wx.innerHTML = `<h3>${tr("Flughafenwetter", "Airport weather")}</h3>
    <div class="grid">
      <div><div class="k">${tr("Temperatur", "Temperature")}</div><div class="v">${m.temp != null ? m.temp.toLocaleString(LOCALE) + " °C" : "–"}</div></div>
      <div><div class="k">${tr("Taupunkt", "Dew point")}</div><div class="v">${m.dew != null ? m.dew.toLocaleString(LOCALE) + " °C" : "–"}</div></div>
      <div class="wide"><div class="k">Wind</div><div class="v">${esc(m.wind)}</div></div>
      <div><div class="k">${tr("Sicht", "Visibility")}</div><div class="v">${esc(m.vis)}</div></div>
      <div><div class="k">${tr("Luftdruck (QNH)", "Pressure (QNH)")}</div><div class="v">${m.qnh != null ? Math.round(m.qnh) + " hPa" : "–"}</div></div>
      <div class="wide"><div class="k">${tr("Wolken", "Clouds")}</div><div class="v">${esc(m.clouds)}</div></div>
      ${m.wx ? `<div class="wide"><div class="k">${tr("Wetter", "Weather")}</div><div class="v">${esc(m.wx)}</div></div>` : ""}
      <div class="wide"><div class="k">${tr("Flugwetter", "Flying conditions")}</div><div class="v">${esc(m.cat)}</div></div>
    </div>
    <p class="raw">${esc(m.raw)}</p>
    <p class="small">${tr(`Meldung von vor ${age} Minuten`, `Report from ${age} minutes ago`)} · aviationweather.gov</p>`;
}

/** Abflüge der letzten 5 Stunden unter das Wetter hängen (nur Düsseldorf wird mitgeschrieben). */
async function showDepartures(ap, body) {
  if (ap.icao !== DEPARTURES_ICAO) return;
  const box = document.createElement("div");
  body.append(box);
  const title = `<h3>${tr("Abflüge der letzten 5 Stunden", "Departures in the last 5 hours")}</h3>`;
  const time = (ms) => new Date(ms).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
  box.innerHTML = title + `<p class="note">${tr("Abflüge werden geladen …", "Loading departures …")}</p>`;
  while (box.isConnected && overlay.openAirport === ap.icao) {
    try {
      const o = await fetchDepartures(ap.icao);
      const partial = o.since && Date.now() - o.since < o.hours * 3600000;
      box.innerHTML = title + (o.flights.map((f) => `<div class="dep"><b>${time(f.time)}</b>
        <div><div>${f.toCode ? esc(tr("nach ", "to ") + (f.toName || f.toCode)) : tr("Ziel unbekannt", "Destination unknown")}</div>
        <div class="small">${esc([f.callsign, f.type, f.registration].filter(Boolean).join(" · "))}</div></div>
        <span>${esc(f.toCode || "")}</span></div>`).join("") || `<p class="note">${tr("Noch keine Abflüge aufgezeichnet.", "No departures recorded yet.")}</p>`)
        + `<p class="small">${partial ? tr(`Aufgezeichnet seit ${time(o.since)} Uhr, die Liste füllt sich noch. `, `Recorded since ${time(o.since)}, the list is still filling up. `) : ""}${tr("Vom Empfängernetz beobachtet, kein Flugplan. Zeiten geschätzt, Ziele laut Datenbank.", "Observed by the receiver network, not a timetable. Times are estimates, destinations per database.")}</p>`;
    } catch (e) {
      if (!box.querySelector(".dep")) box.innerHTML = title + `<p class="note">${tr("Die Liste ist gerade nicht erreichbar.", "The list is not available right now.")}</p>`;
    }
    await new Promise((r) => setTimeout(r, 60000));
  }
}

// ---------- Suche ----------
$("search").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("q").value.trim().toUpperCase().replace(/\s+/g, "");
  if (!q) return;
  $("q").blur();
  const local = [...planes.values()].find((a) =>
    [a.callsign, a.registration?.replace("-", ""), a.registration, a.hex.toUpperCase()].some((x) => x && x.toUpperCase() === q));
  if (local) return select(local.hex, { fly: true });
  const ap = airports.find((x) => x.iata === q || x.icao === q);
  if (ap) {
    map.flyTo({ center: [ap.lon, ap.lat], zoom: Math.max(map.getZoom(), 10) });
    return openAirport(ap);
  }
  setStatus(tr("Suche weltweit …", "Searching worldwide …"));
  let cs = q;
  try {
    const o = await fetch("https://api.adsbdb.com/v0/callsign/" + encodeURIComponent(q)).then((r) => (r.ok ? r.json() : null));
    cs = o?.response?.flightroute?.callsign_icao || q;
  } catch (err) { /* Eingabe als Rufzeichen nehmen */ }
  let found = await fetchByCallsign(cs);
  if (!found.length && /^[0-9A-F]{6}$/.test(q)) { const h = await fetchByHex(q.toLowerCase()); if (h) found = [h]; }
  if (!found.length) return setInfo(tr(`„${q}“ ist gerade nicht in der Luft (oder nicht zu finden).`, `“${q}” is not in the air right now (or cannot be found).`));
  setStatus("");
  showWorldwide(found[0]);
});

function showWorldwide(a) {
  planes.set(a.hex, a);
  map.jumpTo({ center: [a.lon, a.lat], zoom: Math.max(map.getZoom(), 8) });
  render();
  select(a.hex);
}

// ---------- Standort ----------
$("btnLocate").onclick = () => {
  if (!navigator.geolocation) return setInfo(tr("Standort wird von diesem Browser nicht unterstützt.", "This browser does not support location."));
  setStatus(tr("Standort wird bestimmt …", "Finding your location …"));
  navigator.geolocation.getCurrentPosition(
    (p) => {
      home = { lat: p.coords.latitude, lon: p.coords.longitude };
      store.set("home", home);
      overlay.home = home;
      setStatus("");
      map.flyTo({ center: [home.lon, home.lat], zoom: Math.max(map.getZoom(), 9) });
    },
    () => setInfo(tr("Standort nicht verfügbar – bitte die Freigabe im Browser erlauben.", "Location unavailable – please allow access in the browser.")),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
  );
};

// ---------- Filter ----------
function updateFilterButton() { $("btnFilter").classList.toggle("on", !!filterActive()); }
function renderFilters() {
  const alts = [0, 1000, 2000, 5000, 10000, 20000, 30000, 40000, 45000];
  const opt = (v, cur, last) => `<option value="${v}" ${v === cur ? "selected" : ""}>${v === 45000 && last ? tr("unbegrenzt", "unlimited") : (units.alt === "m" ? `${(Math.round(v * 0.003048) * 100).toLocaleString(LOCALE)} m` : v.toLocaleString(LOCALE) + " ft")}</option>`;
  $("filterBody").innerHTML = `
    <h2>Filter</h2>
    <div class="kinds">${KINDS.map(([k, l]) => `<label class="row check"><input type="checkbox" data-kind="${k}" ${filter.kinds.includes(k) ? "checked" : ""}> ${l}</label>`).join("")}</div>
    <label class="row check"><input type="checkbox" id="fBig" ${filter.bigOnly ? "checked" : ""}> ${tr("Nur Großraumflugzeuge", "Wide-body aircraft only")}</label>
    <label class="row">${tr("Fluggesellschaft (Name oder Kürzel)", "Airline (name or code)")}<input id="fAirline" type="text" value="${esc(filter.airline)}" placeholder="${tr("z. B. Lufthansa oder EWG", "e.g. Lufthansa or EWG")}"></label>
    <label class="row">${tr("Flugzeugtyp", "Aircraft type")}<input id="fType" type="text" value="${esc(filter.type)}" placeholder="${tr("z. B. A320 oder Boeing 777", "e.g. A320 or Boeing 777")}"></label>
    <div class="two">
      <label class="row">${tr("Höhe von", "Altitude from")}<select id="fMin">${alts.slice(0, -1).map((v) => opt(v, filter.altMin)).join("")}</select></label>
      <label class="row">${tr("bis", "to")}<select id="fMax">${alts.slice(1).map((v) => opt(v, filter.altMax, true)).join("")}</select></label>
    </div>
    <button class="action" id="fReset">${tr("Alle Filter zurücksetzen", "Reset all filters")}</button>
    <p class="small" id="fCount"></p>`;
  const save = () => { store.set("filter", filter); updateFilterButton(); render(); countFilter(); };
  document.querySelectorAll("[data-kind]").forEach((cb) => (cb.onchange = () => {
    filter.kinds = [...document.querySelectorAll("[data-kind]:checked")].map((x) => x.dataset.kind);
    save();
  }));
  $("fBig").onchange = (e) => { filter.bigOnly = e.target.checked; save(); };
  $("fAirline").oninput = (e) => { filter.airline = e.target.value; save(); };
  $("fType").oninput = (e) => { filter.type = e.target.value; save(); };
  $("fMin").onchange = (e) => { filter.altMin = +e.target.value; save(); };
  $("fMax").onchange = (e) => { filter.altMax = +e.target.value; save(); };
  $("fReset").onclick = () => { filter = { ...DEFAULT_FILTER, kinds: [...DEFAULT_FILTER.kinds] }; save(); renderFilters(); };
  countFilter();
}
function countFilter() {
  const el = $("fCount");
  if (el) el.textContent = tr(`${visiblePlanes().length} von ${planes.size} Flugzeugen im Ausschnitt werden angezeigt.`, `Showing ${visiblePlanes().length} of ${planes.size} aircraft in view.`);
}
$("btnFilter").onclick = () => { if (!$("filters").hidden) return closePanels(); openPanel("filters"); renderFilters(); };
updateFilterButton();

// ---------- Besonderes und Notfälle weltweit ----------
let specialTab = "near", emergencies = null, emergencyTimer = null;
function renderSpecial() {
  const tabs = `<div class="tabs">
      <button data-tab="near" class="${specialTab === "near" ? "on" : ""}">${tr("In der Nähe", "Nearby")}</button>
      <button data-tab="sos" class="${specialTab === "sos" ? "on" : ""}">${tr("Notfälle weltweit", "Emergencies worldwide")}${emergencies ? ` (${emergencies.length})` : ""}</button>
    </div>`;
  let list = "";
  if (specialTab === "near") {
    const items = [...planes.values()].map((a) => ({ a, r: specialReason(a) })).filter((x) => x.r);
    const order = ["EMERGENCY", "MILITARY", "GOVERNMENT", "RESCUE", "GIANT", "RARE", "VINTAGE"];
    items.sort((x, y) => order.indexOf(x.r.kind) - order.indexOf(y.r.kind));
    list = items.length ? items.map(({ a, r }) => item(a, r.label, r.kind)).join("")
      : `<p class="note">${tr("Gerade nichts Besonderes im Kartenausschnitt. Tipp: Karte verschieben oder herauszoomen.", "Nothing special in the map view right now. Tip: move the map or zoom out.")}</p>`;
  } else if (!emergencies) list = `<p class="note">${tr("Notfälle werden weltweit abgefragt …", "Querying emergencies worldwide …")}</p>`;
  else if (!emergencies.length) list = `<p class="note">${tr("Gerade sendet weltweit kein Flugzeug einen Notfall-Code (7700, 7600, 7500).", "No aircraft worldwide is currently sending an emergency code (7700, 7600, 7500).")}</p>`;
  else list = emergencies.map((a) => item(a, `Squawk ${a.squawk}: ${SQUAWKS[a.squawk]}`, "EMERGENCY", true)).join("");
  $("specialBody").innerHTML = `<h2>${tr("Besonderes in der Luft", "Special aircraft in the air")}</h2>${tabs}<div class="results">${list}</div>`;
  document.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { specialTab = b.dataset.tab; renderSpecial(); if (specialTab === "sos") loadEmergencies(); }));
  document.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => {
    const hex = b.dataset.pick;
    const a = planes.get(hex) || emergencies?.find((x) => x.hex === hex);
    if (a) showWorldwide(a);
  }));
}
function item(a, label, kind, far) {
  const al = airlineInfo(a.callsign);
  const where = far && country(a.hex) ? ` · ${country(a.hex)}` : "";
  return `<button data-pick="${a.hex}"><span class="special ${kind}">${esc(label)}</span>
    <b>${esc(a.callsign || a.registration || a.hex.toUpperCase())}</b> ${esc([al?.name, typeName(a.typeCode, a.typeDesc)].filter(Boolean).join(" · "))}${esc(where)}</button>`;
}
async function loadEmergencies() {
  const res = await Promise.all(Object.keys(SQUAWKS).map(fetchSquawk));
  const seen = new Set();
  emergencies = res.flat().filter((a) => SQUAWKS[a.squawk] && !seen.has(a.hex) && seen.add(a.hex));
  if (!$("special").hidden) renderSpecial();
  clearTimeout(emergencyTimer);
  if (!$("special").hidden && specialTab === "sos") emergencyTimer = setTimeout(loadEmergencies, 30000);
}
$("btnSpecial").onclick = () => { if (!$("special").hidden) return closePanels(); openPanel("special"); renderSpecial(); if (specialTab === "sos") loadEmergencies(); };

// ---------- Einstellungen ----------
$("btnSettings").onclick = () => { if (!$("settings").hidden) return closePanels(); openPanel("settings"); };
$("optLang").value = langMode;
$("optLang").onchange = (e) => setLang(e.target.value);
for (const [id, k] of [["optAlt", "alt"], ["optSpeed", "speed"], ["optDist", "dist"]]) {
  $(id).value = units[k];
  $(id).onchange = (e) => { units[k] = e.target.value; };
}
$("optStyle").value = prefs.style;
$("optStyle").onchange = (e) => { prefs.style = e.target.value; map.setStyle(styleUrl()); };
darkQuery.addEventListener("change", () => { if (prefs.style === "auto") map.setStyle(styleUrl()); });
$("optLabels").value = prefs.labelMode;
$("optLabels").onchange = (e) => { prefs.labelMode = e.target.value; overlay.labelMode = e.target.value; overlay.invalidate(); };
$("optGround").checked = prefs.ground;
$("optGround").onchange = (e) => { prefs.ground = e.target.checked; render(); };
$("optAirports").checked = prefs.airports;
$("optAirports").onchange = (e) => { prefs.airports = e.target.checked; overlay.showAirports = e.target.checked; overlay.invalidate(); };
$("optRadar").checked = prefs.radar;
$("optRadar").onchange = (e) => { prefs.radar = e.target.checked; updateRadar(); };
$("optKey").value = flyItaly.key;
$("optKeySave").onclick = async () => {
  flyItaly.key = $("optKey").value.trim();
  if (!flyItaly.key) { $("optKeyState").textContent = tr("Kein Schlüssel – es werden nur die freien Quellen genutzt.", "No key – only the free sources are used."); return; }
  $("optKeyState").textContent = tr("Wird geprüft …", "Checking …");
  const err = await flyItaly.test();
  $("optKeyState").textContent = err ? "✗ " + err : tr("✓ Schlüssel funktioniert. Strecken und Flugspuren kommen jetzt auch von FlyItalyADSB.", "✓ Key works. Routes and flight tracks now also come from FlyItalyADSB.");
};
$("optKeyState").textContent = flyItaly.key ? tr("Schlüssel gespeichert (nur in diesem Browser).", "Key saved (only in this browser).") : "";
$("optProxy").value = localStorage.getItem("proxy") || "";
$("optProxy").placeholder = proxyBase() || "https://….workers.dev";
$("optProxy").onchange = (e) => {
  const v = e.target.value.trim();
  if (v) localStorage.setItem("proxy", v); else localStorage.removeItem("proxy");
  scheduleRefresh(0);
};
$("version").textContent = `Luftlage Web ${VERSION} · designed by Andreas Bode`;

// Hinweis zum Installieren auf dem Startbildschirm
const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
if (!standalone && ios) $("installHint").textContent = tr("Als App nutzen: In Safari auf „Teilen“ (□↑) tippen und dann „Zum Home-Bildschirm“ wählen.", "Use as an app: in Safari tap “Share” (□↑), then choose “Add to Home Screen”.");
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("installHint").innerHTML = `${tr("Luftlage als App auf dem Startbildschirm:", "Luftlage as an app on your home screen:")} <button class="action" id="btnInstall">${tr("Installieren", "Install")}</button>`;
  $("btnInstall").onclick = () => { installPrompt.prompt(); installPrompt = null; $("installHint").textContent = ""; };
});

// ---------- Start ----------
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
loadTables().catch(() => {}).finally(async () => {
  overlay.airports = airports.filter((a) => a.large || a.iata);
  overlay.invalidate();
  // Geteilter Link: ?flug=<ICAO-Adresse>
  const hex = new URLSearchParams(location.search).get("flug");
  if (hex && /^[0-9a-f]{6}$/i.test(hex) && proxyBase()) {
    const a = await fetchByHex(hex.toLowerCase());
    if (a) showWorldwide(a);
    else setInfo(tr("Dieses Flugzeug ist gerade nicht in der Luft.", "This aircraft is not in the air right now."));
  }
  scheduleRefresh(0);
  updateRadar();
});
if (!saved && !new URLSearchParams(location.search).get("flug")) $("btnLocate").click();
window.lmap = map;
