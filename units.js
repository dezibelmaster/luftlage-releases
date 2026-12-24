// Gewählte Einheiten der Web-App (nur in diesem Browser gespeichert).
import { LOCALE, tr } from "./i18n.js";
const get = (k, d) => localStorage.getItem(k) || d;
export const units = {
  get alt() { return get("unitAlt", "both"); },
  set alt(v) { localStorage.setItem("unitAlt", v); },
  get speed() { return get("unitSpeed", "km/h"); },
  set speed(v) { localStorage.setItem("unitSpeed", v); },
  get dist() { return get("unitDist", "km"); },
  set dist(v) { localStorage.setItem("unitDist", v); },
};
const KNOT = { "km/h": 1.852, mph: 1.150779, kt: 1 };
const KM = { km: 1, mi: 0.621371, NM: 1 / 1.852 };
export const speedText = (kt) => `${Math.round(kt * KNOT[units.speed]).toLocaleString(LOCALE)} ${units.speed}`;
export function distText(km) {
  const v = km * KM[units.dist];
  return (v < 10 ? v.toLocaleString(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : Math.round(v).toLocaleString(LOCALE)) + " " + units.dist;
}
export function altText(ft) {
  const f = `${ft.toLocaleString(LOCALE)} ft`, m = `${Math.round(ft * 0.3048).toLocaleString(LOCALE)} m`;
  return units.alt === "ft" ? f : units.alt === "m" ? m : `${f} · ${m}`;
}
export const climbText = (fpm) => (units.alt === "ft" ? `${Math.abs(fpm).toLocaleString(LOCALE)} ft/min`
  : `${(Math.round(Math.abs(fpm) * 0.0508) / 10).toLocaleString(LOCALE)} m/s`);
export const atLeastText = (km) => { const t = `${Math.round(km * KM[units.dist])} ${units.dist}`; return tr(`${t} und mehr`, `${t} or more`); };
