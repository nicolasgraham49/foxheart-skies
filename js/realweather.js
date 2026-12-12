// [Real Weather] The sky over the airport being flown is that airport's
// actual sky.
//
// Nicolas's design (Dec 12, 2026): real time, real weather — Tampa being
// Tampa in the sim for real. Live conditions for the airport being flown,
// following the player from departure to arrival, crew living in it.
//
// Data source, chosen honestly: aviationweather.gov METAR was first choice
// (real station reports, TS codes, the works) but it sends NO
// Access-Control-Allow-Origin header (verified Dec 12, 2026 with an Origin
// probe), so a browser fetch from the GitHub Pages origin is CORS-blocked.
// Open-Meteo current weather is free, keyless, CORS-open
// (access-control-allow-origin: *), coordinate-based — which also solves
// small airports with no METAR station: every field gets its own sky from
// its lat/lon, nearest-model-grid style. Cadence is the model's ~15 min
// current step; we refresh on airport change and every 30 min, never
// per-frame. Offline / no data: silent fallback to sim weather, last good
// report cached per place.
//
// This module owns the preference, the fetch and the WMO→sim mapping.
// main.js owns applying a report (setWeather, wind, ramp temperature) and
// decides per flight whether real weather drives it — authored scenarios
// (challenges, routes, charters, explicit cfg.wx) keep their written sky,
// mirroring Real Time's law; free flight + the menu backdrop follow the
// player when the preference is on.

const KEY = 'foxheart.realweather';
let on = null; // null = not read yet
let last = null; // last good report (any place) — the silent-fallback cache
const cache = new Map(); // "lat,lon" rounded -> { report, at }

function load() {
  if (on !== null) return on;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw != null) { const v = JSON.parse(raw); on = !!(v && v.on); return on; }
  } catch (e) { }
  on = true; // new player (or no saved preference): real weather is the default
  return on;
}

export function isOn() { return load(); }
export function config() { return { on: load() }; }
export function setOn(v) {
  on = !!v;
  try { localStorage.setItem(KEY, JSON.stringify({ on })); } catch (e) { }
  return on;
}
export function lastReport() { return last; }

// WMO weather codes (Open-Meteo) → the sim's six kinds + flags.
//   0 clear · 1 mainly clear · 2 partly cloudy · 3 overcast
//   45/48 fog · 51/53/55 drizzle · 56/57 freezing drizzle
//   61/63/65 rain · 66/67 freezing rain · 71/73/75/77 snow
//   80/81/82 rain showers · 85/86 snow showers · 95/96/99 thunderstorm
export function mapCode(code, cover, visM) {
  let kind = 'clear', ts = false;
  if (code === 2) kind = 'scattered';
  else if (code === 3) kind = 'overcast';
  else if (code === 45 || code === 48) kind = 'fog';
  else if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) kind = 'rain';
  else if ([71, 73, 75, 77, 85, 86].includes(code)) kind = 'snow';
  else if (code === 95 || code === 96 || code === 99) { kind = 'rain'; ts = true; }
  // the model's cloud cover refines the dry codes (a "mainly clear" report
  // under 80% cover should not wear a clear sky)
  if (kind === 'clear' || kind === 'scattered' || kind === 'overcast') {
    if (cover != null) kind = cover < 25 ? 'clear' : cover < 70 ? 'scattered' : 'overcast';
  }
  // genuinely low visibility reads as fog whatever the code says, unless
  // precipitation already owns the sky
  if (visM != null && visM < 1000 && kind !== 'rain' && kind !== 'snow') kind = 'fog';
  return { kind, ts };
}

const FIELDS = 'temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,visibility,precipitation';
export function urlFor(lat, lon) {
  return 'https://api.open-meteo.com/v1/forecast?latitude=' + (+lat).toFixed(4) + '&longitude=' + (+lon).toFixed(4) +
    '&current=' + FIELDS + '&wind_speed_unit=kn';
}

// Fetch current conditions for a place. Resolves to a report or null
// (offline / bad data → null, caller falls back silently). A fresh cached
// report (< 20 min, same rounded place) is returned without a fetch
// unless force is set — airport changes always fetch.
export async function fetchFor(lat, lon, force) {
  if (lat == null || lon == null) return null;
  const ck = (+lat).toFixed(2) + ',' + (+lon).toFixed(2);
  const hit = cache.get(ck);
  if (!force && hit && Date.now() - hit.at < 20 * 60000) { last = hit.report; return hit.report; }
  try {
    const res = await fetch(urlFor(lat, lon));
    if (!res.ok) return null;
    const j = await res.json();
    const c = j && j.current; if (!c || c.weather_code == null) return null;
    const { kind, ts } = mapCode(c.weather_code, c.cloud_cover, c.visibility);
    const report = {
      kind, ts, code: c.weather_code,
      tempC: c.temperature_2m != null ? Math.round(c.temperature_2m) : null,
      windFrom: c.wind_direction_10m != null ? Math.round(c.wind_direction_10m) % 360 : null,
      windKt: c.wind_speed_10m != null ? Math.min(40, Math.round(c.wind_speed_10m)) : null,
      gustKt: c.wind_gusts_10m != null ? Math.round(c.wind_gusts_10m) : null,
      cover: c.cloud_cover != null ? Math.round(c.cloud_cover) : null,
      visM: c.visibility != null ? Math.round(c.visibility) : null,
      precipMm: c.precipitation != null ? c.precipitation : null,
      lat: +lat, lon: +lon, at: Date.now(), source: 'open-meteo',
    };
    cache.set(ck, { report, at: report.at });
    last = report;
    return report;
  } catch (e) { return null; } // offline: the sim sky carries on, no error in the captain's face
}

export function state() {
  return { on: load(), last: last ? { kind: last.kind, ts: last.ts, tempC: last.tempC, windFrom: last.windFrom, windKt: last.windKt, gustKt: last.gustKt, code: last.code, visM: last.visM, source: last.source } : null };
}
