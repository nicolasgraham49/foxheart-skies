// [Real Time] The sim clock follows the player's own clock.
//
// Nicolas's design (Dec 11, 2026): load in and the sun is where your sun
// is; time flows 1:1 while you fly, so a sunset departure lands in dusk.
// The toggle is the player's: "Real time" (default) or "Pick your hour"
// (the existing time slider). The choice persists on this device.
//
// Timezone law: the DEVICE timezone rules. W.tod is minutes since midnight
// on the player's clock, wherever they are — home keeps the player's hours
// even on a cruise ship. The sun is then placed for that local time at the
// airport being flown (main.js setTimeOfDay), so the light matches the
// player's hour, not the airport's wall clock.
//
// This module only owns the preference and the clock reading. main.js owns
// W.tod / the sun, and decides per flight whether real time drives it
// (authored scenarios — challenges, routes, charters — keep their written
// hour; free flight and the menu backdrop follow the player).

const KEY = 'foxheart.realtime';
let on = null; // null = not read yet

function load() {
  if (on !== null) return on;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw != null) { const v = JSON.parse(raw); on = !!(v && v.on); return on; }
  } catch (e) { }
  on = true; // new player (or no saved preference): real time is the default
  return on;
}

export function isOn() { return load(); }
export function config() { return { on: load() }; }
export function setOn(v) {
  on = !!v;
  try { localStorage.setItem(KEY, JSON.stringify({ on })); } catch (e) { }
  return on;
}
// Minutes since midnight on the player's clock, fractional (seconds count,
// so the sun creeps instead of stepping once a minute).
export function nowMinutes(d = new Date()) {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}
export function state() { return { on: load(), nowMin: nowMinutes() }; }
