// Sprache der Web-App: automatisch nach Browser (alles außer Deutsch wird Englisch), Deutsch oder Englisch.
// Beim Umschalten wird die Seite neu geladen, deshalb genügt ein fester Wert.
export const langMode = localStorage.getItem("lang") || "auto";
export const EN = langMode === "auto" ? !(navigator.language || "de").toLowerCase().startsWith("de") : langMode === "en";
export const LOCALE = EN ? "en-GB" : "de-DE";
export const tr = (de, en) => (EN ? en : de);
export function setLang(mode) {
  localStorage.setItem("lang", mode);
  location.reload();
}

/** Feste Texte aus index.html. */
const STATIC = {
  "Flug, Kennzeichen, Flughafen": "Flight, registration, airport",
  "Besonderes und Notfälle": "Special aircraft and emergencies",
  "Einstellungen": "Settings",
  "Mein Standort": "My location",
  "Schließen": "Close",
  "Karte": "Map",
  "Sprache": "Language",
  "Automatisch": "Automatic",
  "Automatisch (hell/dunkel wie das Gerät)": "Automatic (light/dark like the device)",
  "Hell": "Light",
  "Dunkel": "Dark",
  "Nachtblau": "Midnight blue",
  "Satellit": "Satellite",
  "Höhe": "Altitude",
  "Fuß und Meter": "Feet and metres",
  "Meter": "Metres",
  "Fuß": "Feet",
  "Geschwindigkeit": "Speed",
  "mph (Meilen pro Stunde)": "mph (miles per hour)",
  "kt (Knoten)": "kt (knots)",
  "Entfernung": "Distance",
  "Kilometer": "Kilometres",
  "Meilen": "Miles",
  "Seemeilen": "Nautical miles",
  "Beschriftung der Flugzeuge": "Aircraft labels",
  "Airline-Logo (sonst Rufzeichen)": "Airline logo (otherwise callsign)",
  "Rufzeichen": "Callsign",
  "Aus": "Off",
  "Flughäfen auf der Karte": "Airports on the map",
  "Regenradar": "Rain radar",
  "Flugzeuge am Boden zeigen": "Show aircraft on the ground",
  "Eigener FlyItalyADSB-Schlüssel (freiwillig)": "Your own FlyItalyADSB key (optional)",
  "Schlüssel einfügen": "Paste key",
  "Schlüssel speichern und prüfen": "Save and check key",
  "Der Schlüssel bleibt nur in diesem Browser gespeichert und wird nur über die Luftlage-Zwischenstation an FlyItalyADSB geschickt. Kostenlos erhältlich auf flyitalyadsb.com.":
    "The key is stored only in this browser and is sent only to FlyItalyADSB via the Luftlage relay. Available free of charge at flyitalyadsb.com.",
  "Erweitert": "Advanced",
  "Zwischenstation": "Relay",
  "Daten: adsb.lol, adsb.fi (ODbL), adsbdb, VRS, hexdb, OpenSky, Planespotters. Karte © OpenFreeMap, © OpenStreetMap-Mitwirkende.":
    "Data: adsb.lol, adsb.fi (ODbL), adsbdb, VRS, hexdb, OpenSky, Planespotters. Map © OpenFreeMap, © OpenStreetMap contributors.",
};
if (EN) {
  document.documentElement.lang = "en";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode, t = n.nodeValue.trim();
    if (STATIC[t]) n.nodeValue = n.nodeValue.replace(t, STATIC[t]);
  }
  for (const el of document.querySelectorAll("[title],[aria-label],[placeholder]"))
    for (const at of ["title", "aria-label", "placeholder"]) {
      const v = el.getAttribute(at);
      if (v && STATIC[v]) el.setAttribute(at, STATIC[v]);
    }
}
