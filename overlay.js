// Zeichenebene über der Karte: Flugzeuge mit Kontur, Triebwerken und drehendem Rotor, Beschriftung
// (Rufzeichen oder Airline-Logo), Flughafen-Fähnchen, gewähltes Flugzeug und eigener Standort.
// Gleiche Formen und Farben wie in der Android-App.
import { T } from "./lookup.js";
import { airlineInfo, logoUrls, isHelicopter, planeClass, positionAt, SQUAWKS } from "./data.js";

export const SCALE = { LIGHT: 0.8, NORMAL: 1, WIDE: 1.35, QUAD: 1.45, A380: 1.5, HELI: 1.15 };
const ROTOR_PERIOD = 1200;
const ROTOR_Y = -0.16;

function bodyPath(right) {
  const p = new Path2D();
  p.moveTo(right[0][0], right[0][1]);
  for (const [x, y] of right.slice(1)) p.lineTo(x, y);
  for (const [x, y] of right.slice().reverse().slice(1)) p.lineTo(-x, y);
  p.closePath();
  return p;
}
function roundRect(x1, y1, x2, y2, r) {
  const p = new Path2D();
  p.roundRect(x1, y1, x2 - x1, y2 - y1, r);
  return p;
}

// Formen aus der App
const SHAPES = {};
for (const cls of ["NORMAL", "WIDE", "QUAD", "A380"]) {
  const s = T.shapes[cls];
  const engines = [];
  for (const [x, y, w, h] of s.engines) {
    engines.push(roundRect(x - w, y - h, x + w, y + h, w), roundRect(-x - w, y - h, -x + w, y + h, w));
  }
  SHAPES[cls] = { body: bodyPath(s.body), engines };
}
SHAPES.LIGHT = SHAPES.NORMAL;

const HELI = (() => {
  const parts = [];
  const rect = (x1, y1, x2, y2) => roundRect(x1, y1, x2, y2, Math.min(x2 - x1, y2 - y1) / 4);
  for (const [x1, y1, x2, y2] of [[0.3, -0.32, 0.38, 0.43], [0.2, -0.21, 0.33, -0.14], [0.15, 0.27, 0.33, 0.34]]) {
    parts.push(rect(x1, y1, x2, y2), rect(-x2, y1, -x1, y2));
  }
  parts.push(bodyPath([[0, -0.78], [0.1, -0.76], [0.17, -0.7], [0.21, -0.6], [0.225, -0.45], [0.21, -0.1], [0.19, 0.17], [0.12, 0.27], [0.07, 0.37], [0.06, 0.85], [0.045, 1.13], [0, 1.13]]));
  parts.push(rect(-0.28, 0.83, 0.28, 0.99), rect(0.09, 0.7, 0.15, 1.16));
  const rotor = [];
  for (const ang of [45, -45]) {
    const p = new Path2D();
    const m = new DOMMatrix().translate(0, ROTOR_Y).rotate(ang).translate(0, -ROTOR_Y);
    p.addPath(roundRect(-0.86, ROTOR_Y - 0.075, 0.86, ROTOR_Y + 0.075, 0.04), m);
    rotor.push(p);
  }
  const hub = new Path2D();
  hub.arc(0, ROTOR_Y, 0.11, 0, Math.PI * 2);
  rotor.push(hub);
  return { parts, rotor };
})();

export function altitudeColor(ft, ground) {
  if (ground) return "rgb(140,140,140)";
  if (ft == null) return "rgb(170,170,170)";
  const t = Math.min(1, Math.max(0, ft / 40000));
  const h = 25 + t * 245, s = 0.85, v = 0.95, c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `rgb(${Math.round((r + m) * 255)},${Math.round((g + m) * 255)},${Math.round((b + m) * 255)})`;
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h & 0x3ff;
}

// Airline-Logos: einmal laden, dann aus dem Speicher
const logos = new Map();
function logo(info, onLoad) {
  if (logos.has(info.icao)) return logos.get(info.icao);
  const entry = { img: null };
  logos.set(info.icao, entry);
  const urls = logoUrls(info);
  const tryNext = (i) => {
    if (i >= urls.length) return;
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.onload = () => { if (img.naturalWidth > 4) { entry.img = img; onLoad(); } else tryNext(i + 1); };
    img.onerror = () => tryNext(i + 1);
    img.src = urls[i];
  };
  tryNext(0);
  return entry;
}

export class Overlay {
  constructor(map, canvas) {
    this.map = map;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.planes = [];
    this.airports = [];
    this.selected = null;
    this.home = null;
    this.labelMode = "logo";
    this.showAirports = true;
    this.openAirport = null;
    this.drawnPlanes = [];
    this.drawnAirports = [];
    this.heliOnScreen = false;
    this.pending = false;
    this.resize();
    window.addEventListener("resize", () => this.resize());
    map.on("move", () => this.invalidate());
    map.on("resize", () => this.resize());
    const loop = () => {
      if (this.heliOnScreen && !document.hidden) this.draw();
      setTimeout(() => requestAnimationFrame(loop), 50);
    };
    loop();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth, h = window.innerHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + "px";
    this.canvas.style.height = h + "px";
    this.dpr = dpr;
    this.invalidate();
  }

  invalidate() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.draw(); });
  }

  draw() {
    const c = this.ctx, map = this.map;
    const W = window.innerWidth, H = window.innerHeight;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const now = Date.now();
    const zoom = map.getZoom();
    this.placed = [];
    this.drawnPlanes = [];
    this.heliOnScreen = false;

    if (this.showAirports) this.drawAirports(c, zoom, W, H);

    const drawLabels = this.labelMode !== "off" && zoom >= 6.5 && this.planes.length < 250;
    const size = 12, margin = 40;
    let sel = null;
    // Größere zuletzt, damit sie oben liegen
    for (const a of this.planes) {
      const [lat, lon] = positionAt(a, now);
      const p = map.project([lon, lat]);
      if (a.hex === this.selected) { sel = { a, p }; continue; }
      if (p.x < -margin || p.y < -margin || p.x > W + margin || p.y > H + margin) continue;
      this.drawnPlanes.push({ hex: a.hex, x: p.x, y: p.y });
      this.drawPlane(c, a, p.x, p.y, size, now);
      if (drawLabels) this.drawLabel(c, a, p.x, p.y, size * this.scaleOf(a));
    }
    if (sel) {
      const { a, p } = sel;
      c.beginPath();
      c.arc(p.x, p.y, 26, 0, Math.PI * 2);
      c.fillStyle = "rgba(255,255,255,0.35)";
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = "#fff";
      c.stroke();
      this.drawPlane(c, a, p.x, p.y, 17, now);
      this.drawnPlanes.push({ hex: a.hex, x: p.x, y: p.y });
    }
    if (this.home) {
      const p = map.project([this.home.lon, this.home.lat]);
      c.beginPath();
      c.arc(p.x, p.y, 8, 0, Math.PI * 2);
      c.fillStyle = "rgb(30,136,229)";
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = "#fff";
      c.stroke();
    }
  }

  scaleOf(a) {
    return isHelicopter(a) ? SCALE.HELI : SCALE[planeClass(a)];
  }

  drawPlane(c, a, x, y, base, now) {
    const heli = isHelicopter(a);
    const cls = heli ? "HELI" : planeClass(a);
    const size = base * SCALE[cls];
    const fill = a.squawk && SQUAWKS[a.squawk] ? "rgb(255,0,0)" : altitudeColor(a.altFt, a.onGround);
    c.save();
    c.translate(x, y);
    c.rotate(((a.track ?? 0) * Math.PI) / 180);
    c.scale(size, size);
    c.fillStyle = fill;
    c.strokeStyle = "rgba(20,20,30,0.78)";
    c.lineWidth = 1.2 / size;
    c.lineJoin = "round";
    const paint = (p) => { c.fill(p); c.stroke(p); };
    if (heli) {
      HELI.parts.forEach(paint);
      const parked = a.onGround && (a.speedKt ?? 0) < 3;
      let angle = 0;
      if (!parked) {
        this.heliOnScreen = true;
        angle = (((now + hash(a.hex)) % ROTOR_PERIOD) * 360) / ROTOR_PERIOD;
      }
      c.translate(0, ROTOR_Y);
      c.rotate((angle * Math.PI) / 180);
      c.translate(0, -ROTOR_Y);
      HELI.rotor.forEach(paint);
    } else {
      const s = SHAPES[cls];
      // Triebwerke zuerst, damit nur der Teil vor der Flügelvorderkante zu sehen ist
      s.engines.forEach(paint);
      paint(s.body);
    }
    c.restore();
  }

  overlaps(r) {
    if (this.placed.some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y)) return true;
    this.placed.push(r);
    return false;
  }

  drawLabel(c, a, x, y, size) {
    if (this.labelMode === "logo") {
      const info = airlineInfo(a.callsign);
      const e = info && logo(info, () => this.invalidate());
      if (e?.img) {
        const img = e.img, h = 20, pad = 3;
        const w = Math.min(3.2 * h, Math.max(h, (h * img.naturalWidth) / Math.max(1, img.naturalHeight)));
        const r = { x: x - w / 2 - pad, y: y - size - h - 2 * pad, w: w + 2 * pad, h: h + 2 * pad };
        if (this.overlaps(r)) return;
        c.save();
        c.shadowColor = "rgba(0,0,0,0.35)";
        c.shadowBlur = 3;
        c.shadowOffsetY = 1;
        c.fillStyle = "#fff";
        c.beginPath();
        c.roundRect(r.x, r.y, r.w, r.h, 5);
        c.fill();
        c.restore();
        const sc = Math.min(w / img.naturalWidth, h / img.naturalHeight);
        const dw = img.naturalWidth * sc, dh = img.naturalHeight * sc;
        c.drawImage(img, r.x + r.w / 2 - dw / 2, r.y + r.h / 2 - dh / 2, dw, dh);
        return;
      }
    }
    const cs = a.callsign;
    if (!cs) return;
    c.font = "bold 11.5px -apple-system, Roboto, sans-serif";
    const tx = x + size * 1.1, ty = y + size * 1.2;
    const w = c.measureText(cs).width;
    if (this.overlaps({ x: tx, y: ty - 11.5, w, h: 13.5 })) return;
    c.lineWidth = 3;
    c.strokeStyle = "rgba(255,255,255,0.9)";
    c.lineJoin = "round";
    c.strokeText(cs, tx, ty);
    c.fillStyle = "rgb(20,24,35)";
    c.fillText(cs, tx, ty);
  }

  drawAirports(c, zoom, W, H) {
    this.drawnAirports = [];
    if (zoom < 4.5) return;
    const showMedium = zoom >= 7;
    const glyph = SHAPES.NORMAL.body;
    c.font = "bold 11.5px -apple-system, Roboto, sans-serif";
    const pad = 5;
    for (const ap of this.airports) {
      if (!ap.large && !showMedium) continue;
      const p = this.map.project([ap.lon, ap.lat]);
      if (p.x < -60 || p.y < -30 || p.x > W + 60 || p.y > H + 30) continue;
      const open = ap.icao === this.openAirport;
      const r = ap.large ? 9 : 7;
      const tw = c.measureText(ap.code).width;
      const th = 13.5;
      const tx = p.x + r + 4 + pad;
      const right = tx + tw + pad;
      const half = Math.max(r, th / 2 + pad / 2);
      const rect = { x: p.x - r - 2, y: p.y - half, w: right - (p.x - r - 2), h: 2 * half };
      if (!open && this.overlaps(rect)) continue;
      if (open) this.placed.push(rect);
      this.drawnAirports.push({ ap, x: p.x, y: p.y, rect });
      // Kürzel-Fähnchen
      const lx = p.x + r * 0.4, pillH = th + pad;
      c.beginPath();
      c.roundRect(lx, p.y - pillH / 2, right - lx, pillH, 6);
      c.fillStyle = "rgb(28,58,102)";
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = "#fff";
      c.stroke();
      c.fillStyle = "#fff";
      c.fillText(ap.code, tx, p.y + 11.5 * 0.36);
      // Kreis mit Flugzeug
      c.beginPath();
      c.arc(p.x, p.y, r, 0, Math.PI * 2);
      c.fillStyle = "rgb(28,58,102)";
      c.fill();
      c.stroke();
      if (open) {
        c.beginPath();
        c.arc(p.x, p.y, r + 3, 0, Math.PI * 2);
        c.lineWidth = 3;
        c.strokeStyle = "rgb(255,176,32)";
        c.stroke();
      }
      c.save();
      c.translate(p.x, p.y);
      c.rotate(Math.PI / 4);
      c.scale(r * 0.62, r * 0.62);
      c.fillStyle = "#fff";
      c.fill(glyph);
      c.restore();
    }
  }

  /** Flugzeug an einer Bildschirmposition (ICAO-Adresse) oder null. */
  pickPlane(x, y) {
    let best = null, bd = 24;
    for (const p of this.drawnPlanes) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) { bd = d; best = p.hex; }
    }
    return best;
  }

  /** Flughafen an einer Bildschirmposition oder null. */
  pickAirport(x, y) {
    const t = 8;
    const hit = this.drawnAirports.find(({ rect: r }) => x >= r.x - t && x <= r.x + r.w + t && y >= r.y - t && y <= r.y + r.h + t);
    return hit ? hit.ap : null;
  }
}
