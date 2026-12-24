// Datenabruf und Aufbereitung: Flugzeuge, Strecken, Fotos, Flugspur.
// Positionen, hexdb, OpenSky und METAR laufen über die Zwischenstation (Browser dürfen sie nicht direkt abrufen),
// adsbdb, VRS-Routen und Planespotters direkt.
import { T } from "./lookup.js";
import { CONFIG } from "./config.js";
import { EN, LOCALE, tr } from "./i18n.js";
import { units, speedText, distText, atLeastText } from "./units.js";

export function proxyBase() {
  return (localStorage.getItem("proxy") || CONFIG.proxy || "").replace(/\/+$/, "");
}

class HttpError extends Error {
  constructor(status) { super("HTTP " + status); this.status = status; }
}

async function getJson(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), opts.timeout || 15000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: opts.headers });
    if (!r.ok) throw new HttpError(r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// ---------- Tabellen ----------
const airlineDb = new Map();
export const airports = [];
const airportByIcao = new Map();

export async function loadTables() {
  const [al, ap] = await Promise.all([
    fetch("assets/airlines.tsv").then((r) => r.text()),
    fetch("assets/airports.tsv").then((r) => r.text()),
  ]);
  for (const line of al.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length >= 3) airlineDb.set(f[0], { icao: f[0], iata: f[1] || null, name: f[2], country: f[3] || null });
  }
  for (const line of ap.split("\n")) {
    const f = line.split("\t");
    if (f.length < 6) continue;
    const a = { icao: f[0], iata: f[1] || null, large: f[2] === "L", lat: +f[3], lon: +f[4], name: f[5], city: f[6] || null };
    a.code = a.iata || a.icao;
    airports.push(a);
    airportByIcao.set(a.icao.toUpperCase(), a);
  }
}

export function airlineCode(cs) {
  cs = (cs || "").trim().toUpperCase();
  return cs.length >= 4 && /^[A-Z]{3}\d/.test(cs) ? cs.slice(0, 3) : null;
}

export function airlineInfo(cs) {
  const code = airlineCode(cs);
  if (!code) return null;
  const db = airlineDb.get(code);
  const name = (EN && T.airlinesEn[code]) || T.airlines[code] || db?.name;
  if (!name) return null;
  return { icao: code, iata: T.iataOverrides[code] || db?.iata || null, name, country: db?.country || null };
}

export function logoUrls(info) {
  if (!info) return [];
  const out = [`https://raw.githubusercontent.com/Jxck-S/airline-logos/main/flightaware_logos/${info.icao}.png`];
  if (info.iata && info.iata.length === 2) out.push(`https://images.kiwi.com/airlines/64x64/${info.iata}.png`);
  return out;
}

export function typeName(code, desc) {
  if (code && T.types[code.toUpperCase()]) return T.types[code.toUpperCase()];
  const d = (desc || "").trim();
  if (!d) return code || null;
  return d.split(" ").map((w) => (w.length > 3 && /^[A-Z]+$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w)).join(" ");
}

export function country(hex) {
  const v = parseInt((hex || "").replace(/^~/, ""), 16);
  if (isNaN(v)) return null;
  const c = T.countries.find(([a, b]) => v >= a && v <= b)?.[2] || null;
  return (EN && T.countriesEn[c]) || c;
}

export function isHelicopter(a) {
  return a.category === "A7" || (a.typeCode && T.helicopters.includes(a.typeCode.toUpperCase()));
}

export function planeClass(a) {
  const t = (a.typeCode || "").toUpperCase();
  if (T.a380.includes(t)) return "A380";
  if (T.quad.includes(t)) return "QUAD";
  if (T.wide.includes(t)) return "WIDE";
  if (!t && a.category === "A5") return "WIDE";
  if (["A1", "B1", "B4"].includes(a.category)) return "LIGHT";
  return "NORMAL";
}

export const SQUAWKS = { "7700": tr("Allgemeiner Notfall", "General emergency"), "7600": tr("Funkausfall", "Radio failure"), "7500": tr("Entführung", "Hijacking") };

export function specialReason(a) {
  if (a.squawk && SQUAWKS[a.squawk]) return { label: `Squawk ${a.squawk}: ${SQUAWKS[a.squawk]}`, kind: "EMERGENCY" };
  const cs = (a.callsign || "").toUpperCase();
  const type = (a.typeCode || "").toUpperCase();
  if ((a.category === "A7" || /helicopter/i.test(a.typeDesc || "")) && T.rescuePrefixes.some((p) => cs.startsWith(p))) {
    return { label: tr("Rettungs-/Polizeihubschrauber", "Rescue/police helicopter"), kind: "RESCUE" };
  }
  if (cs.startsWith("NATO") || (a.registration || "").toUpperCase().startsWith("LX-N")) {
    return { label: type === "E3TF" || type === "E3CF" ? tr("Militär (NATO-AWACS)", "Military (NATO AWACS)") : tr("Militär (NATO)", "Military (NATO)"), kind: "MILITARY" };
  }
  if (T.governmentPrefixes.some((p) => cs.startsWith(p)) || /Flugbereitschaft/i.test(a.owner || "")) {
    return { label: tr("Regierung / Flugbereitschaft", "Government / air force VIP flight"), kind: "GOVERNMENT" };
  }
  if (a.military) return { label: tr("Militär", "Military"), kind: "MILITARY" };
  if (T.giants[type]) return { label: tr(T.giants[type], T.giants[type].replace("Iljuschin", "Ilyushin")), kind: "GIANT" };
  if (T.vintage.includes(type)) return { label: tr("Oldtimer", "Vintage aircraft"), kind: "VINTAGE" };
  const y = parseInt(a.year, 10);
  if (y >= 1900 && y <= 1980) return { label: tr(`Baujahr ${y}`, `Built in ${y}`), kind: "VINTAGE" };
  if (T.rareTypes.includes(type)) return { label: tr("Seltener Typ", "Rare type"), kind: "RARE" };
  return null;
}

// ---------- Geometrie ----------
const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
export function distanceKm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Position jetzt, aus Geschwindigkeit und Kurs fortgeschrieben (höchstens 20 s). */
export function positionAt(a, now) {
  if (a.speedKt == null || a.track == null || a.onGround || a.speedKt < 30) return [a.lat, a.lon];
  const dt = Math.min(20, Math.max(0, (now - a.fetchedAt) / 1000 + a.seenPos));
  const dNm = (a.speedKt * dt) / 3600;
  const t = rad(a.track);
  const lat = a.lat + (dNm / 60) * Math.cos(t);
  const lon = a.lon + ((dNm / 60) * Math.sin(t)) / Math.max(0.01, Math.cos(rad(a.lat)));
  return [lat, lon];
}

// ---------- Flugzeuge ----------
function parseAircraft(json, now) {
  const arr = json.ac || json.aircraft || [];
  const out = [];
  for (const o of arr) {
    let lat = o.lat, lon = o.lon, seen = o.seen_pos ?? 0;
    if (lat == null || lon == null) {
      const last = o.lastPosition;
      if (!last) continue;
      lat = last.lat; lon = last.lon; seen = last.seen_pos ?? 60;
    }
    if (lat == null || lon == null || seen > 120 || !o.hex) continue;
    const onGround = o.alt_baro === "ground";
    const alt = typeof o.alt_baro === "number" ? o.alt_baro : o.alt_geom ?? null;
    const trim = (s) => (s == null ? null : String(s).trim() || null);
    out.push({
      hex: o.hex.toLowerCase(),
      callsign: trim(o.flight),
      registration: trim(o.r),
      typeCode: trim(o.t),
      typeDesc: trim(o.desc),
      owner: trim(o.ownOp),
      year: o.year && o.year !== "0000" ? String(o.year) : null,
      lat, lon,
      altFt: onGround ? 0 : alt,
      onGround,
      speedKt: o.gs ?? null,
      track: o.track ?? o.true_heading ?? null,
      vRateFpm: o.baro_rate ?? o.geom_rate ?? null,
      squawk: trim(o.squawk),
      category: trim(o.category),
      military: ((o.dbFlags || 0) & 1) !== 0,
      seenPos: seen,
      fetchedAt: now,
      emergency: o.emergency && o.emergency !== "none" ? String(o.emergency).toLowerCase() : null,
    });
  }
  return out;
}

const sources = [
  { name: "adsb.lol", path: (lat, lon, r) => `/adsblol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${r}`, blockedUntil: 0, backoff: 0 },
  { name: "adsb.fi", path: (lat, lon, r) => `/adsbfi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${r}`, blockedUntil: 0, backoff: 0 },
];

/** Flugzeuge im Umkreis (Seemeilen). Wechselt bei Überlastung die Quelle. */
export async function fetchAircraft(lat, lon, radiusNm) {
  const base = proxyBase();
  if (!base) throw new Error("keine Zwischenstation");
  const r = Math.max(1, Math.min(250, Math.round(radiusNm)));
  let last = null;
  for (const s of sources) {
    const now = Date.now();
    if (now < s.blockedUntil) continue;
    try {
      const json = await getJson(base + s.path(lat, lon, r));
      s.backoff = 0;
      return { list: parseAircraft(json, Date.now()), source: s.name };
    } catch (e) {
      last = e;
      if (e.status === 429 || e.status === 503) {
        s.backoff = Math.min(180000, s.backoff ? s.backoff * 2 : 20000);
        s.blockedUntil = now + s.backoff;
      } else s.blockedUntil = now + 10000;
    }
  }
  throw last || new Error("Quellen ausgelastet");
}

/** Flugzeuge mit diesem Rufzeichen, weltweit. */
export async function fetchByCallsign(cs) {
  const base = proxyBase();
  cs = encodeURIComponent(cs.trim().toUpperCase());
  for (const p of [`/adsblol/v2/callsign/${cs}`, `/adsbfi/api/v2/callsign/${cs}`]) {
    try { return parseAircraft(await getJson(base + p), Date.now()); } catch (e) { /* nächste Quelle */ }
  }
  return [];
}

// ---------- Strecke ----------
const airportCache = new Map();

function placeOf(city, name, icao) {
  const local = icao && airportByIcao.get(icao.toUpperCase());
  if (local?.city) return local.city;
  const regions = /^(baden-württemberg|baden-wurttemberg|bayern|bavaria|berlin|brandenburg|bremen|hamburg|hessen|hesse|mecklenburg-vorpommern|mecklenburg-western pomerania|niedersachsen|lower saxony|nordrhein-westfalen|north rhine-westphalia|rheinland-pfalz|rhineland-palatinate|saarland|sachsen|saxony|sachsen-anhalt|saxony-anhalt|schleswig-holstein|thüringen|thuringia|niederösterreich|lower austria|oberösterreich|upper austria|steiermark|styria|kärnten|carinthia|tirol|tyrol|vorarlberg|salzburg|burgenland|wien|vienna)$/i;
  const c = (city || "").trim();
  if (c && !regions.test(c)) return c;
  const n = (name || "")
    .replace(/\b(international|regional|airport|airfield|aerodrome|airpark|flugplatz|flughafen|verkehrslandeplatz|sonderlandeplatz)\b/gi, "")
    .split("/")[0].split(" - ")[0].replace(/^[\s,-]+|[\s,-]+$/g, "");
  return n.length >= 2 ? n : c || null;
}

async function fetchAirport(icao) {
  icao = icao.toUpperCase();
  const local = airportByIcao.get(icao);
  if (local) return { name: local.name, city: local.city, iata: local.iata, icao, lat: local.lat, lon: local.lon };
  if (airportCache.has(icao)) return airportCache.get(icao);
  let a = null;
  try {
    const o = await getJson(proxyBase() + "/hexdb/api/v1/airport/icao/" + encodeURIComponent(icao));
    if (o.latitude != null) {
      a = { name: o.airport || icao, city: placeOf(o.region_name, o.airport, icao), iata: o.iata || null, icao, lat: +o.latitude, lon: +o.longitude };
    }
  } catch (e) { /* unbekannt */ }
  airportCache.set(icao, a);
  return a;
}

async function routeAdsbdb(cs) {
  const o = await getJson("https://api.adsbdb.com/v0/callsign/" + encodeURIComponent(cs));
  const fr = o?.response?.flightroute;
  if (!fr) return null;
  const ap = (a) => a && a.latitude != null ? {
    name: a.name || a.icao_code, city: placeOf(a.municipality, a.name, a.icao_code), iata: a.iata_code || null,
    icao: a.icao_code || null, lat: +a.latitude, lon: +a.longitude,
  } : null;
  const list = [ap(fr.origin), ap(fr.midpoint), ap(fr.destination)].filter(Boolean);
  return list.length >= 2 ? { airports: list } : null;
}

async function routeVrs(cs) {
  const o = await getJson(`https://vrs-standing-data.adsb.lol/routes/${cs.slice(0, 2)}/${encodeURIComponent(cs)}.json`);
  const arr = o._airports || [];
  const list = arr.map((a) => a.lat != null ? {
    name: a.name || a.icao, city: placeOf(a.location, a.name, a.icao), iata: a.iata || null, icao: a.icao || null, lat: +a.lat, lon: +a.lon,
  } : null);
  if (list.length < 2 || list.some((x) => !x)) return null;
  return { airports: list };
}

async function routeHexdb(cs) {
  const o = await getJson(proxyBase() + "/hexdb/api/v1/route/icao/" + encodeURIComponent(cs));
  const codes = (o.route || "").split("-").map((s) => s.trim()).filter((s) => s.length >= 3 && s.length <= 4);
  if (codes.length < 2) return null;
  const list = await Promise.all(codes.map(fetchAirport));
  return list.every(Boolean) ? { airports: list } : null;
}

function score(r, a) {
  const o = r.airports[0], d = r.airports[r.airports.length - 1];
  const direct = distanceKm(o.lat, o.lon, d.lat, d.lon);
  if (direct < 5) return 100000;
  if (r.airports.length > 2) {
    let best = Infinity;
    for (let i = 0; i + 1 < r.airports.length; i++) {
      const x = r.airports[i], y = r.airports[i + 1];
      best = Math.min(best, distanceKm(x.lat, x.lon, a.lat, a.lon) + distanceKm(a.lat, a.lon, y.lat, y.lon) - distanceKm(x.lat, x.lon, y.lat, y.lon));
    }
    return best;
  }
  const dDest = distanceKm(a.lat, a.lon, d.lat, d.lon);
  let p = distanceKm(o.lat, o.lon, a.lat, a.lon) + dDest - direct;
  if (a.track != null && !a.onGround && dDest > 150 && distanceKm(o.lat, o.lon, a.lat, a.lon) > 60) {
    const diff = Math.abs(((a.track - bearing(a.lat, a.lon, d.lat, d.lon) + 540) % 360) - 180);
    if (diff > 100) p += 1500; else if (diff > 60) p += 400;
  }
  return p;
}

function plausible(r, a) {
  const o = r.airports[0], d = r.airports[r.airports.length - 1];
  const direct = distanceKm(o.lat, o.lon, d.lat, d.lon);
  if (direct < 5) return false;
  if (r.airports.length > 2) return true;
  const dDest = distanceKm(a.lat, a.lon, d.lat, d.lon);
  if (a.track != null && !a.onGround && dDest > 150 && distanceKm(o.lat, o.lon, a.lat, a.lon) > 60) {
    const diff = Math.abs(((a.track - bearing(a.lat, a.lon, d.lat, d.lon) + 540) % 360) - 180);
    if (diff > 100) return false;
  }
  return distanceKm(o.lat, o.lon, a.lat, a.lon) + dDest <= direct * 1.3 + 150;
}

const routeCache = new Map();

/** Strecke zum Rufzeichen aus drei Datenbanken; die zur Position passende wird gewählt. */
export async function fetchRoute(a) {
  const cs = (a.callsign || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{2,7}$/.test(cs)) return null;
  if (!routeCache.has(cs)) {
    routeCache.set(cs, (async () => {
      const observed = flyItaly.key ? flyItaly.usual(cs).then((list) => Promise.all(list.slice(0, 3).map(async (u) => {
        const [o, d] = await Promise.all([fetchAirport(u.from), fetchAirport(u.to)]);
        return o && d ? { airports: [o, d], count: u.count } : null;
      }))).catch(() => []) : Promise.resolve([]);
      const res = await Promise.allSettled([routeAdsbdb(cs), routeVrs(cs), routeHexdb(cs)]);
      const names = ["adsbdb", "VRS", "hexdb"];
      const out = res.map((r, i) => (r.status === "fulfilled" && r.value ? { ...r.value, source: names[i] } : null)).filter(Boolean);
      for (const o of (await observed).filter(Boolean)) out.push({ ...o, source: tr(`beobachtet ${o.count}×`, `observed ${o.count}×`) });
      return out;
    })());
  }
  const found = await routeCache.get(cs);
  if (!found.length) return null;
  const key = (r) => r.airports.map((x) => x.icao || x.iata || x.name).join("-");
  const groups = new Map();
  for (const r of found) {
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const scored = [...groups.values()].map((g) => {
    const seen = g.find((x) => x.count)?.count || 0;
    const bonus = seen ? 400 + Math.min(seen, 10) * 30 : 0;
    return { r: g[0], names: g.map((x) => x.source), s: score(g[0], a) - (g.length - 1) * 250 - bonus };
  })
    .sort((x, y) => x.s - y.s);
  const best = scored[0];
  const code = (x) => x.iata || x.icao || x.name;
  const note = groups.size > 1
    ? tr("Quellen uneinig: ", "Sources disagree: ") + scored.map((x) => `${x.names.join("/")} ${code(x.r.airports[0])} → ${code(x.r.airports[x.r.airports.length - 1])}`).join("; ")
    : null;
  return { airports: best.r.airports, plausible: plausible(best.r, a), sources: best.names, note };
}

// ---------- Foto, Typdaten, Flugspur ----------
export async function fetchPhoto(hex) {
  try {
    const o = await getJson("https://api.planespotters.net/pub/photos/hex/" + encodeURIComponent(hex));
    const p = o.photos?.[0];
    const img = p?.thumbnail_large || p?.thumbnail;
    return img?.src ? { src: img.src, photographer: p.photographer || null, link: p.link || null } : null;
  } catch (e) {
    return null;
  }
}

export async function fetchAircraftInfo(hex) {
  try {
    const o = await getJson(proxyBase() + "/hexdb/api/v1/aircraft/" + encodeURIComponent(hex));
    const type = [o.Manufacturer, o.Type].filter(Boolean).join(" ") || null;
    return { type, owner: o.RegisteredOwners || null, registration: o.Registration || null };
  } catch (e) {
    return null;
  }
}

/** Bisherige Flugspur seit dem Start (OpenSky). */
export async function fetchTrack(hex) {
  if (flyItaly.key) {
    try { const t = await flyItaly.track(hex); if (t) return { points: t, source: "FlyItalyADSB" }; } catch (e) { /* OpenSky versuchen */ }
  }
  const t = await fetchTrackOpenSky(hex);
  return t ? { points: t, source: "OpenSky" } : null;
}

async function fetchTrackOpenSky(hex) {
  try {
    const o = await getJson(proxyBase() + "/opensky/api/tracks/all?time=0&icao24=" + encodeURIComponent(hex.toLowerCase()));
    const pts = (o.path || []).filter((p) => p[1] != null && p[2] != null)
      .map((p) => ({ lat: p[1], lon: p[2], altFt: p[3] == null ? null : Math.round(p[3] / 0.3048), onGround: !!p[5], time: p[0] * 1000 }));
    return pts.length >= 2 ? pts : null;
  } catch (e) {
    return null;
  }
}

// ---------- Kategorien für den Filter ----------
export const KINDS = [
  ["PASSENGER", tr("Passagiere", "Passenger")], ["CARGO", tr("Fracht", "Cargo")], ["MILITARY", tr("Militär und Regierung", "Military and government")], ["BUSINESS", tr("Geschäftsflugzeuge", "Business jets")],
  ["GENERAL", tr("Allgemeine Luftfahrt", "General aviation")], ["HELICOPTER", tr("Hubschrauber", "Helicopters")], ["BALLOON", tr("Leichter als Luft", "Lighter than air")], ["GLIDER", tr("Segelflugzeuge", "Gliders")],
  ["DRONE", tr("Drohnen", "Drones")], ["GROUND", tr("Bodenfahrzeuge", "Ground vehicles")], ["OTHER", tr("Sonstige", "Other")],
];

export function kindOf(a) {
  const cat = (a.category || "").toUpperCase();
  const type = (a.typeCode || "").toUpperCase();
  const code = airlineCode(a.callsign);
  const al = airlineInfo(a.callsign);
  if (["C1", "C2", "C3"].includes(cat)) return "GROUND";
  if (cat === "B2") return "BALLOON";
  if (cat === "B1" || cat === "B4") return "GLIDER";
  if (cat === "B6") return "DRONE";
  if (isHelicopter(a)) return "HELICOPTER";
  if (a.military || T.military.includes(code)) return "MILITARY";
  if (T.cargo.includes(code) || /cargo/i.test(al?.name || "")) return "CARGO";
  if (T.businessOperators.includes(code) || T.bizjets.includes(type)) return "BUSINESS";
  if (al) return "PASSENGER";
  if (T.generalTypes.includes(type) || cat === "A1") return "GENERAL";
  if (["A3", "A4", "A5"].includes(cat)) return "PASSENGER";
  if (planeClass(a) === "LIGHT") return "GENERAL";
  return "OTHER";
}

// ---------- Notfälle weltweit ----------
export async function fetchSquawk(sq) {
  const base = proxyBase();
  for (const p of [`/adsblol/v2/sqk/${sq}`, `/adsbfi/api/v2/sqk/${sq}`]) {
    try { return parseAircraft(await getJson(base + p), Date.now()); } catch (e) { /* nächste Quelle */ }
  }
  return [];
}

// ---------- Mitgeschriebene Abflüge ----------
export const DEPARTURES_ICAO = "EDDL";
export async function fetchDepartures(icao) {
  const o = await getJson(proxyBase() + "/departures/" + encodeURIComponent(icao));
  o.flights = o.flights.sort((a, b) => b.time - a.time).map((f) => {
    const ap = f.to && airportByIcao.get(f.to);
    return { ...f, toCode: ap?.iata || f.to, toName: ap ? ap.city || ap.name : null };
  });
  return o;
}

// ---------- Flughafenwetter ----------
const PHEN = EN ? { TS: "thunderstorm", SH: "showers", FZ: "freezing", BL: "blowing snow", DR: "drifting", MI: "shallow", BC: "patches", PR: "partial",
  DZ: "drizzle", RA: "rain", SN: "snow", SG: "snow grains", PL: "ice pellets", GR: "hail", GS: "small hail", UP: "precipitation",
  BR: "mist", FG: "fog", FU: "smoke", VA: "volcanic ash", DU: "dust", SA: "sand", HZ: "haze", SQ: "squall", FC: "funnel cloud", SS: "sandstorm", DS: "dust storm" } : { TS: "Gewitter", SH: "Schauer", FZ: "gefrierend", BL: "Schneetreiben", DR: "Verwehungen", MI: "flach", BC: "Schwaden", PR: "teilweise",
  DZ: "Nieselregen", RA: "Regen", SN: "Schnee", SG: "Schneegriesel", PL: "Eiskörner", GR: "Hagel", GS: "Graupel", UP: "Niederschlag",
  BR: "Dunst", FG: "Nebel", FU: "Rauch", VA: "Vulkanasche", DU: "Staub", SA: "Sand", HZ: "Trübung", SQ: "Böenwalze", FC: "Trichterwolke", SS: "Sandsturm", DS: "Staubsturm" };
const COMPASS = EN ? ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
  : ["Nord", "Nordost", "Ost", "Südost", "Süd", "Südwest", "West", "Nordwest"];

export async function fetchMetar(icao) {
  const arr = await getJson(proxyBase() + "/metar/api/data/metar?format=json&ids=" + encodeURIComponent(icao));
  const o = arr?.[0];
  if (!o) return null;
  const n = (v) => (v == null || v === "" ? null : Number(v));
  const kt = n(o.wspd);
  const dir = typeof o.wdir === "number" ? o.wdir : null;
  let wind = "–";
  if (kt === 0) wind = tr("windstill", "calm");
  else if (kt != null) wind = (dir != null ? `${tr("aus", "from")} ${COMPASS[Math.round(dir / 45) % 8]} (${dir}°)` : tr("umlaufend", "variable")) + `, ${kt} kt${units.speed === "kt" ? "" : ` (${speedText(kt)})`}` + (o.wgst ? tr(`, Böen ${o.wgst} kt`, `, gusts ${o.wgst} kt`) : "");
  const vis = o.visib == null ? "–" : /^(6\+|10)/.test(String(o.visib)) ? atLeastText(10) : (() => {
    const km = parseFloat(o.visib) * 1.609; return isNaN(km) ? String(o.visib) : km < 1 && units.dist === "km" ? `${Math.round(km * 20) * 50} m` : distText(km);
  })();
  const names = { FEW: tr("vereinzelt", "few clouds"), SCT: tr("aufgelockert", "scattered clouds"), BKN: tr("stark bewölkt", "broken clouds"), OVC: tr("bedeckt", "overcast"), VV: tr("Himmel nicht sichtbar", "sky not visible") };
  const clouds = o.cover === "CAVOK" ? tr("keine Wolken unter 5.000 ft, gute Sicht (CAVOK)", "no clouds below 5,000 ft, good visibility (CAVOK)")
    : !(o.clouds || []).length || ["CLR", "SKC", "NSC", "NCD"].includes(o.cover) ? tr("keine nennenswerten Wolken", "no significant clouds")
    : o.clouds.map((c) => (names[c.cover] || c.cover) + (c.base != null ? ` ${tr("in", "at")} ${c.base.toLocaleString(LOCALE)} ft` : "")).join(", ");
  const wx = (o.wxString || "").split(" ").filter(Boolean).map((t) => {
    let pre = "";
    if (t[0] === "+") { pre = tr("starker ", "heavy "); t = t.slice(1); } else if (t[0] === "-") { pre = tr("leichter ", "light "); t = t.slice(1); } else if (t.startsWith("VC")) { pre = tr("in der Nähe: ", "nearby: "); t = t.slice(2); }
    const parts = [];
    while (t.length >= 2) { if (!PHEN[t.slice(0, 2)]) return pre + t; parts.push(PHEN[t.slice(0, 2)]); t = t.slice(2); }
    return pre + parts.join(" ").replace("showers rain", "rain showers").replace("showers snow", "snow showers").replace("patches fog", "fog patches");
  }).join(", ");
  const cat = { VFR: tr("Gute Sicht (VFR)", "Good visibility (VFR)"), MVFR: tr("Eingeschränkte Sicht (MVFR)", "Reduced visibility (MVFR)"), IFR: tr("Schlechte Sicht (IFR)", "Poor visibility (IFR)"), LIFR: tr("Sehr schlechte Sicht (LIFR)", "Very poor visibility (LIFR)") }[o.fltCat] || o.fltCat || "–";
  return { time: o.obsTime * 1000, temp: n(o.temp), dew: n(o.dewp), wind, vis, qnh: n(o.altim), clouds, wx, cat, raw: o.rawOb || "" };
}

// ---------- Regenradar ----------
export async function fetchRainRadar() {
  const o = await getJson("https://api.rainviewer.com/public/weather-maps.json");
  const last = o?.radar?.past?.[o.radar.past.length - 1];
  return last ? { tiles: `${o.host}${last.path}/256/{z}/{x}/{y}/2/1_1.png`, time: last.time * 1000 } : null;
}

// ---------- FlyItalyADSB (nur mit eigenem Schlüssel) ----------
export const flyItaly = {
  get key() { return localStorage.getItem("flyItalyKey") || ""; },
  set key(v) { if (v) localStorage.setItem("flyItalyKey", v); else localStorage.removeItem("flyItalyKey"); },
  recent: [],
  async get(path) {
    if (!this.key) throw new HttpError(401);
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < 60000);
    if (this.recent.length >= 25) throw new HttpError(429);
    this.recent.push(now);
    return getJson(proxyBase() + "/flyitaly/v2" + path, { headers: { "X-Api-Key": this.key } });
  },
  async test() {
    try { await this.get("/flights/callsign/DLH400?days=1"); return null; } catch (e) {
      return e.status === 401 || e.status === 403 ? tr("Schlüssel ungültig", "Key invalid") : e.status === 429 ? tr("Zu viele Anfragen, später erneut prüfen", "Too many requests, check again later") : tr("Nicht erreichbar", "Not reachable");
    }
  },
  /** Übliche Strecken der letzten 7 Tage: [{from, to, count}] (ICAO) */
  async usual(cs) {
    const o = await this.get("/flights/callsign/" + encodeURIComponent(cs));
    return (o.usual || []).filter((u) => u.from && u.to && u.from !== u.to).map((u) => ({ from: u.from, to: u.to, count: u.count || 1 }));
  },
  /** Spur des laufenden Flugs aus der heutigen Tagesspur */
  async track(hex) {
    const day = new Date().toISOString().slice(0, 10);
    const o = await this.get(`/history/${encodeURIComponent(hex.toLowerCase())}/${day}`);
    const base = o.timestamp || 0;
    const pts = (o.trace || []).filter((p) => p[1] != null && p[2] != null).map((p) => ({
      lat: p[1], lon: p[2], onGround: p[3] === "ground", altFt: p[3] === "ground" ? 0 : typeof p[3] === "number" ? p[3] : null, time: (base + p[0]) * 1000,
    }));
    if (pts.length < 2) return null;
    let start = 0;
    for (let i = pts.length - 1; i >= 0; i--) {
      if (pts[i].onGround) { start = i; break; }
      if (i > 0 && pts[i].time - pts[i - 1].time > 30 * 60000) { start = i; break; }
    }
    const out = pts.slice(start);
    return out.length >= 2 ? out : null;
  },
};

/** Ein bestimmtes Flugzeug nach ICAO-Adresse, weltweit. */
export async function fetchByHex(hex) {
  const base = proxyBase();
  for (const p of [`/adsblol/v2/hex/${encodeURIComponent(hex)}`, `/adsbfi/api/v2/hex/${encodeURIComponent(hex)}`]) {
    try { const l = parseAircraft(await getJson(base + p), Date.now()); if (l.length) return l[0]; } catch (e) { /* nächste Quelle */ }
  }
  return null;
}
