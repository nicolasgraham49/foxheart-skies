// [RAMP LIFE Phase 4] Bad-Day Ops — the crew react.
// A reaction state machine layered on the existing crew/turnaround. The ramp
// has rules and now the people enforce them, because they care about the
// captain and the aeroplane:
//   BEACON DISCIPLINE — beacon on (or an engine start) with crew close to the
//     aircraft: June (home) / Dana (away) call it and step clear to safe
//     spots; Ray warns on the interphone if equipment is still docked when an
//     engine starts. Nobody blocks flying; the crew protect, never punish.
//   LIGHTNING HOLD — a storm cell over the field: the ramp clears (crew jog
//     to cover, the turnaround rig pulls back), the turn FREEZES, Dana briefs
//     the hold; all-clear, everyone returns and the turn resumes exactly
//     where it left off. The hold always releases: timer, captain pushback,
//     stand change, or reset — it can never soft-lock the ramp.
//   DE-ICE — snow / freezing departure: a rig rolls up to the right wing,
//     boom over the wing, orange spray arc, crew talk the captain through it.
//   MEDICAL CALL — a rare arrival variant: quieter, faster, professional.
//     Dana coordinates, June at the door, an ambulance meets the aircraft.
// Bad days at Stand 7 are remembered (crew7 badDays) and June may mention
// them on a later visit. KTPA Stand 7 gets the full treatment (June); other
// stands get the same reactions with Dana as the voice — June is never
// invented on a foreign ramp.
//
// How it layers: crewtalk.frame calls CrewOps.frame(dt, env) after crew7 /
// crewvoice. Choreography (env-turnaround) has already posed everyone for
// this frame; ops overrides the slots it owns (positions/mode/visibility)
// and re-commits the instanced crew. The lightning freeze is one flag —
// crew.opsHold — read by GroundCrew.update, which then advances the
// turnaround by 0. Vehicle pull-back shifts the whole turnaround group
// (turn.svc) sideways as one rig — vehicles, hoses and bags stay coherent —
// and restores its exact base position on release.
//
// Triggers: organic from env (beacon/engine switches, rain, snow/cold,
// arrival roll). For the harness (and curious captains) a deterministic
// dev seam: localStorage 'foxheart.ops.force' = 'lightning' | 'lightning:8'
// (seconds) | 'clear' | 'deice' | 'medical' — consumed on read, documented
// in the Phase 4 gate report. Medical/de-ice forces arm and fire on the
// next suitable stand if set early.
import * as THREE from 'three';
import { atmos } from './sky.js';
import * as CrewVoice from './crewvoice.js';
import * as Crew7 from './crew7.js';
import { wingSec } from './ac-model.js'; // [Phase 4 rime] frost shell follows the real wing planform

const FORCE_KEY = 'foxheart.ops.force';
const clamp01 = v => Math.max(0, Math.min(1, v));
const smooth = v => { v = clamp01(v); return v * v * (3 - 2 * v); };
const lerp = (a, b, k) => a + (b - a) * k;

const S = {
  env: null, session: null,          // session key: mode + turn start identity
  beaconPrev: false, engPrev: false,
  clear: null,                       // beacon clear { t, from: {14:Vector3,15:Vector3}, home }
  hold: null,                        // lightning { t, dur, svcBase, shift, from: {slot:Vector3}, turnT }
  deice: null,                       // { state:'in'|'spray'|'out', t, rig, spray, pts }
  medical: null,                     // { state:'in'|'dwell'|'out', t, amb, light }
  pending: {},                       // armed forces: { medical:true, deice:true }
  rainT: 0, holdRolled: false, holdDone: false, deiceDone: false, medRolled: false,
  events: [], lastEvent: null, cardAt: 0, settle: 0,
  ice: 0, frost: null, frostAc: null, frostSpotted: false, iceWarned: false, buffetWarned: false, // [Phase 4 rime] accretion 0..1
};
function logEvent(kind, detail) {
  S.lastEvent = kind;
  S.events.push({ kind, detail: detail || null, at: Date.now() });
  if (S.events.length > 12) S.events.shift();
}
export function reset() {
  endHold(true); endDeice(true); endMedical(true);
  S.session = null; S.beaconPrev = false; S.engPrev = false; S.clear = null;
  S.pending = {}; S.rainT = 0; S.holdRolled = false; S.holdDone = false; S.deiceDone = false; S.medRolled = false;
  S.ice = 0; S.frostSpotted = false; S.iceWarned = false; S.buffetWarned = false; S.settle = 0; S.lastTurnT = null;
  if (S.env && S.env.crew) S.env.crew.opsJune = false;
  closeCard();
}

// ------------------------------------------------------------ the ops card
// Same card family as crewtalk's interphone (bottom-left), amber edge: this
// is the ramp talking about the day, not the pushback. Spoken lines ride
// crewvoice (ramp channel) — June/Dana clear, Ray on the radio.
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
function opsCard(who, title, name, lines, radio) {
  const old = document.getElementById('opsCard'); if (old) old.remove(); // never reuse: a pending fade-out removal would eat the new card
  const el = document.createElement('div'); el.id = 'opsCard';
  {
    el.style.cssText = 'position:fixed;left:18px;bottom:84px;width:344px;background:#10161f;color:#eef2f6;border-radius:10px;box-shadow:0 10px 34px rgba(0,0,0,.45);font:13px/1.55 system-ui,sans-serif;padding:0 0 10px;overflow:hidden;opacity:0;transition:opacity .45s;pointer-events:none;z-index:61;border-top:3px solid #e8a33a';
    document.body.appendChild(el);
  }
  el.innerHTML = '<div style="background:#0d2b4c;color:#fff;padding:7px 12px;font-weight:700;letter-spacing:.06em">⚠ ' + esc(title) + ' <span style="float:right;font-weight:400;color:#f2c078">' + esc(name) + '</span></div>'
    + lines.map(l => '<div style="padding:7px 14px 0">“' + esc(l) + '”</div>').join('');
  S.cardAt = performance.now();
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  CrewVoice.speak(who, lines, { radio: !!radio });
}
function closeCard() { const el = document.getElementById('opsCard'); if (el) { el.style.opacity = '0'; setTimeout(() => el.remove(), 600); } }

// ------------------------------------------------------------ stand-frame helpers
// env-turnaround's svc group IS the stand frame (x right wing, z aft).
function fromStand(crew, x, z, y = 0) { const p = new THREE.Vector3(x, y, z); return crew.turn.svc.localToWorld(p); }
function dims(crew) { const GT = crew.turn.GT; return GT ? GT.dim : { noseZ: -18.6, tailZ: 19, span: 35.8, engX: 5.75 }; }
function slotPos(crew, i) { return crew.crew.p[i].pos.clone(); }
function applySlot(crew, i, world, yaw, mode) {
  const p = crew.crew.p[i]; p.vis = true; p.pos.copy(world); if (yaw != null) p.yaw = yaw; p.mode = mode;
}
function applyProxy(obj, world, yaw, mode) {
  obj.visible = true; obj.position.copy(world); if (yaw != null) obj.rotation.y = yaw; obj.userData.mode = mode;
}
const faceYaw = (crew, fromStandXZ, toStandXZ) => crew.turn.svc.rotation.y + Math.atan2(-(toStandXZ[0] - fromStandXZ[0]), -(toStandXZ[1] - fromStandXZ[1]));

// ------------------------------------------------------------ beacon discipline
function beginClear(env, why) {
  const crew = env.crew, D = dims(crew);
  if (S.clear || S.hold) return;
  const from = {};
  for (const i of [14, 15]) if (crew.crew.p[i].vis) from[i] = slotPos(crew, i);
  if (!Object.keys(from).length) return;
  S.clear = { t: 0, from, home: !!env.home, why };
  logEvent('beacon-clear', why);
  if (S.medical || S.deice) return; // crew still clears, but the medical/de-ice brief owns the card
  if (env.home && from[15]) {
    opsCard('june', 'RAMP · BEACON', 'JUNE CALLOWAY', why === 'engine'
      ? ["Engine start — clearing the stand, Captain.", "Dana and I are stepping back to the safe spots. Ray's on the headset, he's got you."]
      : ["Beacon's on — clearing the stand, Captain.", "Dana and I are stepping back where it's safe. Shout if you need us; we'll be watching."]);
  } else {
    opsCard('dana', 'RAMP · BEACON', 'DANA WHITFIELD', ["Beacon's on — ramp is clearing, Captain.", "Headset stays with you; everyone else is stepping back to the safe spots."]);
  }
}
function updateClear(dt, env) {
  const crew = env.crew, D = dims(crew), C = S.clear;
  C.t += dt;
  const k = smooth(C.t / 2.5);
  const spots = { 15: [-9.5, D.noseZ - 7], 14: [9.5, D.noseZ - 7] };
  let moved = false;
  for (const i of [14, 15]) {
    if (!C.from[i]) continue;
    // June only exists at home; if we left home mid-clear, let her go
    if (i === 15 && !env.home) continue;
    const target = fromStand(crew, spots[i][0], spots[i][1]);
    const pos = C.from[i].clone().lerp(target, k);
    applySlot(crew, i, pos, faceYaw(crew, spots[i], [0, D.noseZ]), k < 1 ? 'walk' : 'idle');
    moved = true;
  }
  return moved;
}
function engineWarning(env) {
  const crew = env.crew, T = crew.turn;
  const names = { belt1: 'the forward belt loader', belt2: 'the aft belt loader', cat1: 'the front catering truck', cat2: 'the aft catering truck', fuel: 'the fuel truck', cont: 'the container loader' };
  const docked = [];
  if (T && T.mode) for (const id in names) if (T.vstate(T.V[id]) === 'working') docked.push(names[id]);
  logEvent('engine-start', docked.join(', ') || 'stand clear');
  if (S.ice > 0.35 && !S.deice) { // [Phase 4 rime] leaving frosty gets called, never blocked
    S.iceWarned = true;
    opsCard('ray', 'GROUND · INTERPHONE', 'RAY DELGADO', [
      "Captain, Ray — wing's still frosted, leading edge to mid-chord.",
      "She'll fly, but she'll climb like she's tired and buffet early. De-ice first is my strong advice — your aeroplane, your call.",
    ], true);
    return;
  }
  if (docked.length) {
    const list = docked.length === 1 ? docked[0] : docked.slice(0, -1).join(', ') + ' and ' + docked[docked.length - 1];
    opsCard('ray', 'GROUND · INTERPHONE', 'RAY DELGADO', [
      "Captain, Ray — engine's turning and " + list + (docked.length === 1 ? ' is' : ' are') + " still docked on the right.",
      "We're clear of the intake down here, nobody's in danger. Just don't let her move till the stand's clear — I'll call it.",
    ], true);
  }
}

// ------------------------------------------------------------ lightning hold
function beginHold(env, dur, forced) {
  const crew = env.crew, T = crew.turn, D = dims(crew);
  if (S.hold || !T || !T.mode || crew.state !== 'parked') return false;
  const from = {};
  for (let i = 3; i < 16; i++) if (crew.crew.p[i].vis) from[i] = slotPos(crew, i);
  const proxies = {};
  for (const [k, o] of [['headset', crew.headset], ['wing', crew.wing], ['marsh', crew.marsh]]) if (o.visible) proxies[k] = o.position.clone();
  S.hold = {
    t: 0, dur: dur || (45 + Math.random() * 25), phase: 'clearing',
    svcBase: T.svc.position.clone(), shift: 0, from, proxies, turnT: T.t, home: !!env.home, briefed: false,
  };
  crew.opsHold = true; // GroundCrew.update advances the turnaround by 0
  S.holdDone = true;
  logEvent('lightning-hold', forced ? 'forced' : 'organic');
  if (env.home) Crew7.recordBadDay('lightning');
  opsCard('dana', 'RAMP · LIGHTNING HOLD', 'DANA WHITFIELD', [
    "Lightning within five miles, Captain — ramp is clearing, this is a hold.",
    "Crew's going under cover, equipment's pulling back, and the turn is frozen right where it is. Nobody touches the aeroplane till it passes.",
    env.home ? "June's got the headcount. Coffee's on us when it clears." : "I'll call the all-clear the moment it's safe.",
  ]);
  S.hold.briefed = true;
  return true;
}
function coverSpot(crew, i) {
  const D = dims(crew);
  if (i === 15) return [-14, D.noseZ - 6];            // June, left side, watching the nose
  if (i === 14) return [17.5, D.noseZ - 4];           // Dana, head of the line
  return [17.5, D.noseZ - 1 + (i - 3) * 2.1];         // the rest along the equipment lane edge
}
function updateHold(dt, env) {
  const crew = env.crew, T = crew.turn, H = S.hold, D = dims(crew);
  H.t += dt;
  const release = H.t >= H.dur || crew.state !== 'parked' || !T.mode || T.t < H.turnT - 0.01;
  if (release && H.phase !== 'returning') {
    H.phase = 'returning'; H.t = 0;
    crew.opsHold = false; // the turn resumes the moment the all-clear is called
    logEvent('lightning-clear', 'turn resumed at t=' + (T ? T.t.toFixed(1) : '?'));
    opsCard('dana', 'RAMP · ALL CLEAR', 'DANA WHITFIELD', [
      "All clear, Captain — cell's passed us by.",
      "Crew's coming back out and the turn picks up exactly where it froze. We'll make the time back, don't you worry.",
    ]);
  }
  if (H.phase === 'returning') {
    const k = smooth(H.t / 3);
    H.shift = 5 * (1 - k);
    applyShift(crew, H);
    // walk back toward wherever choreography wants them now (captured pre-override)
    let done = k >= 1;
    for (const i in H.from) {
      const p = crew.crew.p[i]; if (!p.vis && i !== '15') continue;
      const choreo = slotPos(crew, +i);
      const cover = standToWorldBase(crew, H, ...coverSpot(crew, +i));
      applySlot(crew, +i, cover.lerp(choreo, k), null, k < 1 ? 'walk' : 'idle');
    }
    for (const key in H.proxies) {
      const o = crew[key], choreo = H.proxies[key].clone(); // their pre-hold spots (parked choreography never moves proxies)
      const cover = standToWorldBase(crew, H, key === 'wing' ? -16 : 15.5, key === 'wing' ? 0 : D.noseZ - 9);
      applyProxy(o, cover.lerp(choreo, k), null, k < 1 ? 'walk' : 'idle');
    }
    if (done) { endHold(false); return false; }
    return true;
  }
  // clearing / holding: jog to cover over ~3.5 s, rig pulls back 5 m
  const k = smooth(H.t / 3.5);
  H.shift = 5 * k;
  applyShift(crew, H);
  for (const i in H.from) {
    if (+i === 15 && !env.home) continue;
    const spot = coverSpot(crew, +i);
    // cover world pos must not ride the svc shift: compute from base frame
    const target = standToWorldBase(crew, H, spot[0], spot[1]);
    const pos = H.from[i].clone().lerp(target, k);
    applySlot(crew, +i, pos, faceYaw(crew, spot, [0, 0]), k < 1 ? 'walk' : 'idle');
  }
  for (const key in H.proxies) {
    const spot = key === 'wing' ? [-16, 0] : [15.5, D.noseZ - 9];
    const target = standToWorldBase(crew, H, spot[0], spot[1]);
    const pos = H.proxies[key].clone().lerp(target, k);
    applyProxy(crew[key], pos, faceYaw(crew, spot, [0, 0]), k < 1 ? 'walk' : 'idle');
  }
  return true;
}
function applyShift(crew, H) {
  const T = crew.turn, yaw = T.svc.rotation.y;
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  T.svc.position.copy(H.svcBase).addScaledVector(right, H.shift);
}
function standToWorldBase(crew, H, x, z) {
  // stand-frame point in the UNSHIFTED frame (cover spots stay put while the rig pulls back)
  const yaw = crew.turn.svc.rotation.y;
  const v = new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  return v.add(H.svcBase);
}
function endHold(silent) {
  const env = S.env, crew = env && env.crew;
  if (S.hold && crew) {
    crew.opsHold = false;
    if (crew.turn && crew.turn.svc) crew.turn.svc.position.copy(S.hold.svcBase);
  }
  S.hold = null;
}

// ------------------------------------------------------------ de-ice rig
const M = (c, o = {}) => atmos(new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.08, ...o }));
function box(w, h, d, c, x = 0, y = 0, z = 0, o) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M(c, o)); m.position.set(x, y, z); m.castShadow = true; return m; }
function wheel(r, x, z) { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.32, 14).rotateX(Math.PI / 2), M(0x1a1c20, { roughness: 0.9 })); m.position.set(x, r, z); return m; }

function buildDeiceRig() {
  const g = new THREE.Group(); g.name = 'deice-rig';
  // truck: cab + tank body, orange/white de-ice livery (Type I fluid is orange)
  g.add(box(2.3, 1.5, 1.9, 0xf2f2f2, 0, 1.35, -2.6));                    // cab
  g.add(box(2.1, 0.7, 0.1, 0x22303e, 0, 1.75, -3.56));                   // windshield
  g.add(box(2.4, 1.9, 4.6, 0xe8762a, 0, 1.65, 0.6));                     // tank body
  g.add(box(2.44, 0.5, 4.64, 0xf2f2f2, 0, 2.35, 0.6));                   // white band
  g.add(box(2.2, 0.5, 6.8, 0x2a2f38, 0, 0.55, 0));                       // chassis
  for (const [x, z] of [[-1.05, -2.5], [1.05, -2.5], [-1.05, 1.9], [1.05, 1.9]]) g.add(wheel(0.48, x, z));
  // boom: pedestal + arm reaching up-left over the wing, nozzle at the end
  const boom = new THREE.Group(); boom.position.set(0, 2.6, 0.4);
  boom.add(box(0.7, 0.9, 0.7, 0x2a2f38, 0, 0.3, 0));
  const arm = box(0.28, 0.28, 5.6, 0xe8762a, 0, 0, 0);
  arm.position.set(-2.2, 1.9, 0); arm.rotation.z = 0.72;
  boom.add(arm);
  const basket = box(0.9, 0.8, 0.9, 0xf2f2f2, -4.3, 3.7, 0);
  boom.add(basket);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff8a1a, emissive: 0xff6a00, emissiveIntensity: 2 }));
  beacon.position.set(0, 2.35, -2.6); g.add(beacon);
  g.add(boom);
  g.userData = { boom, beacon, nozzleLocal: new THREE.Vector3(-4.3, 6.3, 0.4) };
  g.visible = false;
  return g;
}
function buildSpray() {
  const N = 650, pos = new Float32Array(N * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: 0xffb066, size: 0.22, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false; pts.visible = false;
  pts.userData = { N, seed: Array.from({ length: N }, () => Math.random()) };
  return pts;
}
function beginDeice(env, forced) {
  const crew = env.crew, T = crew.turn;
  if (S.deice || !T || !T.mode || crew.state !== 'parked' || T.mode !== 'dep') return false;
  if (!S._rig) { S._rig = buildDeiceRig(); S._spray = buildSpray(); }
  const rig = S._rig, spray = S._spray;
  if (rig.parent !== T.svc) { T.svc.add(rig); T.svc.add(spray); }
  rig.visible = true; spray.visible = false;
  S.deice = { state: 'in', t: 0, rig, spray, home: !!env.home, briefed: false };
  S.deiceDone = true;
  logEvent('deice', forced ? 'forced' : 'organic');
  if (env.home) Crew7.recordBadDay('deice');
  const snow = env.wx === 'snow';
  if (env.home) {
    opsCard('june', 'RAMP · DE-ICE', 'JUNE CALLOWAY', snow
      ? ["De-ice rig's rolling up, Captain. Yes, in Tampa. I checked twice too.", "They'll spray the wing orange and she'll be clean as a whistle. Dana's running it — just sit tight and enjoy the show."]
      : ["De-ice rig's on its way, Captain — cold enough out here to grow frost on the wing.", "Dana's running the spray. Sit tight; she'll call it when you're clean."]);
  } else {
    opsCard('dana', 'RAMP · DE-ICE', 'DANA WHITFIELD', [
      "De-ice rig is rolling up to the right wing, Captain.",
      "We'll spray her down and call you clean. Brakes set, and nobody moves till I say the word.",
    ]);
  }
  S.deice.briefed = true;
  return true;
}
function updateDeice(dt, env) {
  const crew = env.crew, D = S.deice, rig = D.rig;
  D.t += dt;
  const park = { x: 13.8, z: 1.5 }, lane = { x: 21, z: 34 }; // rear service road in, cab forward, boom over the right wing
  if (D.state === 'in') {
    const k = smooth(D.t / 11);
    rig.position.set(lerp(lane.x, park.x, k), 0, lerp(lane.z, park.z, k));
    rig.rotation.y = lerp(0.35, 0, k); // settles parallel to the fuselage, boom reaching left over the wing
    rig.userData.beacon.material.emissiveIntensity = (D.t % 1) < 0.5 ? 2.4 : 0.3;
    if (D.t >= 11) { D.state = 'spray'; D.t = 0; D.spray.visible = true; logEvent('deice-spray'); }
  } else if (D.state === 'spray') {
    rig.position.set(park.x, 0, park.z); rig.rotation.y = 0;
    rig.userData.beacon.material.emissiveIntensity = (D.t % 1) < 0.5 ? 2.4 : 0.3;
    // spray arc: nozzle (rig-local, transformed to stand frame) -> sweeping wing target
    const nozzle = rig.userData.nozzleLocal.clone();
    rig.localToWorld(nozzle); crew.turn.svc.worldToLocal(nozzle);
    const sweep = Math.sin(D.t * 0.45) * 0.5 + 0.5;               // slow sweep root->tip
    const target = new THREE.Vector3(lerp(4.5, 12.5, sweep), 3.3, lerp(-1.5, 3.5, sweep));
    const pos = D.spray.geometry.attributes.position, seed = D.spray.userData.seed;
    for (let i = 0; i < D.spray.userData.N; i++) {
      const u = (D.t * 1.6 + seed[i]) % 1;                        // particle cycle along the arc
      const x = lerp(nozzle.x, target.x, u) + (seed[(i + 37) % seed.length] - 0.5) * 1.6 * u;
      const z = lerp(nozzle.z, target.z, u) + (seed[(i + 91) % seed.length] - 0.5) * 2.2 * u;
      const y = lerp(nozzle.y, target.y, u) + Math.sin(u * Math.PI) * 1.1 - u * u * 0.8;
      pos.setXYZ(i, x, Math.max(0.15, y), z);
    }
    pos.needsUpdate = true;
    S.ice = Math.max(0, S.ice - dt / 10); // [Phase 4 rime] the spray visibly eats the accretion
    if (D.t >= 28) {
      D.state = 'out'; D.t = 0; D.spray.visible = false; S.ice = 0; S.frostSpotted = false;
      logEvent('deice-done');
      opsCard('dana', 'RAMP · DE-ICE', 'DANA WHITFIELD', [
        "Wing's clean, Captain — orange and dripping, exactly as she should be.",
        "Rig's clearing the stand. You're good to go when the rest of the turn is.",
      ]);
    }
  } else if (D.state === 'out') {
    const k = smooth(D.t / 10);
    rig.position.set(lerp(park.x, lane.x + 8, k), 0, lerp(park.z, -34, k));
    rig.rotation.y = lerp(0, -0.45, k); // drives out forward, up the equipment lane
    if (D.t >= 10) { endDeice(false); return false; }
  }
  return true;
}
function endDeice(silent) {
  if (S.deice) { S.deice.rig.visible = false; S.deice.spray.visible = false; }
  S.deice = null;
}

// ------------------------------------------------------------ medical call
function buildAmbulance() {
  const g = new THREE.Group(); g.name = 'ambulance';
  g.add(box(2.2, 1.9, 5.2, 0xf4f6f8, 0, 1.5, 0.4));                      // box body
  g.add(box(2.05, 1.25, 1.7, 0xf4f6f8, 0, 1.15, -2.9));                  // cab
  g.add(box(1.9, 0.6, 0.1, 0x22303e, 0, 1.45, -3.76));                   // windshield
  g.add(box(2.24, 0.42, 5.24, 0xc8261c, 0, 1.35, 0.4));                  // red stripe
  g.add(box(2.0, 0.4, 7.0, 0x2a2f38, 0, 0.45, -0.2));                    // chassis
  for (const [x, z] of [[-0.95, -2.7], [0.95, -2.7], [-0.95, 1.9], [0.95, 1.9]]) g.add(wheel(0.44, x, z));
  const bar = new THREE.Group(); bar.position.set(0, 2.62, -1.6);
  const red = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.34), new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff1a00, emissiveIntensity: 2 }));
  red.position.x = -0.42;
  const blue = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.34), new THREE.MeshStandardMaterial({ color: 0x2a6aff, emissive: 0x1a4aff, emissiveIntensity: 0.2 }));
  blue.position.x = 0.42;
  bar.add(red, blue); g.add(bar);
  g.userData = { red, blue };
  g.visible = false;
  return g;
}
function beginMedical(env, forced) {
  const crew = env.crew, T = crew.turn;
  if (S.medical || !T || !T.mode || crew.state !== 'parked' || T.mode !== 'arr') return false;
  if (!S._amb) S._amb = buildAmbulance();
  const amb = S._amb;
  if (amb.parent !== T.svc) T.svc.add(amb);
  amb.visible = true;
  S.medical = { state: 'in', t: 0, amb, home: !!env.home, juneFrom: crew.crew.p[15].vis ? slotPos(crew, 15) : null };
  logEvent('medical', forced ? 'forced' : 'organic');
  if (env.home) Crew7.recordBadDay('medical');
  opsCard('dana', 'RAMP · MEDICAL', 'DANA WHITFIELD', [
    "Captain, Dana. We've got a medical call on your arrival — paramedics are meeting the aircraft.",
    env.home ? "June's at the door, stand's quiet and clear, and we'll keep everything else out of their way. You just look after your passengers." : "Stand's quiet and clear, and we'll keep everything else out of their way. You just look after your passengers.",
  ]);
  return true;
}
function updateMedical(dt, env) {
  const crew = env.crew, D = dims(crew), Md = S.medical, amb = Md.amb;
  Md.t += dt;
  const park = { x: -9.5, z: D.noseZ - 9 }, lane = { x: -24, z: D.noseZ - 34 };
  const flash = (Md.t % 0.9) < 0.45;
  amb.userData.red.material.emissiveIntensity = flash ? 2.6 : 0.15;
  amb.userData.blue.material.emissiveIntensity = flash ? 0.15 : 2.6;
  let moved = false;
  // June to the forward door (home only), quiet and professional
  if (env.home && Md.juneFrom) {
    const doorZ = (crew.turn.GT && crew.turn.GT.gse.doorR1z) || -13;
    const k = smooth(Math.min(Md.t, 4) / 4);
    const target = fromStand(crew, -4.4, doorZ);
    applySlot(crew, 15, Md.juneFrom.clone().lerp(target, k), faceYaw(crew, [-4.4, doorZ], [0, doorZ]), k < 1 ? 'walk' : 'idle');
    moved = true;
  }
  if (Md.state === 'in') {
    const k = smooth(Md.t / 12);
    amb.position.set(lerp(lane.x, park.x, k), 0, lerp(lane.z, park.z, k));
    amb.rotation.y = lerp(-2.62, 0.35, k); // swings in off the head-of-stand road, parks nose-out
    if (Md.t >= 12) { Md.state = 'dwell'; Md.t = 0; logEvent('medical-dwell'); }
  } else if (Md.state === 'dwell') {
    amb.position.set(park.x, 0, park.z); amb.rotation.y = 0.35;
    if (Md.t >= 34) {
      Md.state = 'out'; Md.t = 0;
      opsCard('dana', 'RAMP · MEDICAL', 'DANA WHITFIELD', [
        "Paramedics have them, Captain — they're in good hands now.",
        "Stand's yours again. Thank you for keeping her steady coming in.",
      ]);
      logEvent('medical-done');
    }
  } else if (Md.state === 'out') {
    const k = smooth(Md.t / 11);
    amb.position.set(lerp(park.x, lane.x - 10, k), 0, lerp(park.z, lane.z - 12, k));
    amb.rotation.y = lerp(0.35, 0.58, k);
    if (Md.t >= 11) { endMedical(false); return moved; }
  }
  return true;
}
function endMedical(silent) {
  if (S.medical) S.medical.amb.visible = false;
  S.medical = null;
}

// ------------------------------------------------------------ walk-up lines during ops
export function lineFor(person) {
  const id = person.id;
  if (S.hold && S.hold.phase !== 'returning') {
    if (id === 'dana') return { c: ["Still holding, Captain. Lightning rule is lightning rule — nobody touches the aeroplane.", "The turn's frozen, not lost. We pick it up the second it clears."] };
    if (id === 'june') return { c: ["Headcount's done, Captain — everyone's under cover, including me.", "Florida sky showing off. It'll pass; it always does."] };
    if (id === 'ray') return { c: ["Ray. Headset's quiet till the all-clear, Captain.", "Storm cell right over the field. Dana will call it."] };
    return null;
  }
  if (S.deice && S.deice.state === 'spray') {
    if (id === 'dana') return { c: ["Spray's on, Captain. Orange wing, clean wing.", "Give the rig its room and we'll call you clean in a minute."] };
    if (id === 'june') return { c: ["Look at her — wearing orange like she means it.", "De-ice in Tampa. I'm putting this in the stand logbook, Captain."] };
    return null;
  }
  if (S.medical) {
    if (id === 'dana') return { c: ["Paramedics have the door, Captain. Everything else waits.", "Your passengers are in good hands. That's the whole brief."] };
    if (id === 'june') return { c: ["I'm right here at the door, Captain.", "Quiet stand, clear path. Whatever they need, they've got it."] };
    return null;
  }
  if (S.clear) {
    if (id === 'june') return { c: ["Safe spot, Captain — beacon rules.", "I can see the whole stand from here. Nobody's near her but Ray, exactly as it should be."] };
    if (id === 'dana') return { c: ["Ramp's clear, Captain. Beacon discipline.", "Say the word when she's shut down and we'll come back in."] };
    return null;
  }
  return null;
}


// ------------------------------------------------------------ rime ice (Nicolas-requested addition)
// Accretion 0..1. Grows on the ground in freezing/snow conditions and in
// cloud at altitude when the air up there is at/below freezing (surface temp
// minus a standard lapse); melts/sheds in warm air; de-ice spray eats it.
// The frost shell follows the real wing planform (ac-model wingSec): a
// leading-edge tube that appears first, then a surface ribbon whose draw
// range creeps aft as accretion builds. The FDM penalty (lift/drag/stall
// angle) lives in fdm.js via fdm.ice — sluggish and buffet-prone, never a
// hard block.
function buildFrost() {
  const g = new THREE.Group(); g.name = 'rime-frost';
  const matLE = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, transparent: true, opacity: 0, depthWrite: false, emissive: 0x8fb8d8, emissiveIntensity: 0.65 });
  const matSurf = new THREE.MeshStandardMaterial({ color: 0xdceeff, roughness: 0.98, metalness: 0, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, emissive: 0x7fa8c8, emissiveIntensity: 0.6 });
  const stations = []; for (let b = 1.8; b <= 16.6; b += 1.05) stations.push(b);
  for (const sd of [1, -1]) {
    // leading-edge rime tube
    const pts = stations.map(b => { const s = wingSec(b); return new THREE.Vector3(sd * b, s.le.y + s.t * s.chord * 0.24, s.le.z - 0.03); });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.11, 7), matLE);
    tube.frustumCulled = false; tube.renderOrder = 5; g.add(tube);
    // surface ribbon, indices chord-row-major so drawRange creeps LE -> TE
    const NC = 8, pos = [], idx = [];
    for (let ci = 0; ci < NC; ci++) {
      const c = 0.02 + (ci / (NC - 1)) * 0.88;
      for (const b of stations) {
        const s = wingSec(b);
        const y = s.le.y + s.t * s.chord * 0.64 * Math.pow(Math.sin(Math.PI * Math.min(c * 1.18, 1)), 0.8) + 0.05; // sits proud of the airfoil upper surface (afY max ~0.5*t*chord + camber)
        pos.push(sd * b, y, s.le.z + c * s.chord);
      }
    }
    const NS = stations.length;
    for (let ci = 0; ci < NC - 1; ci++) for (let si = 0; si < NS - 1; si++) {
      const a = ci * NS + si, b2 = a + 1, c2 = a + NS, d = c2 + 1;
      if (sd > 0) idx.push(a, c2, b2, b2, c2, d); else idx.push(a, b2, c2, b2, d, c2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    const surf = new THREE.Mesh(geo, matSurf);
    surf.frustumCulled = false; surf.renderOrder = 5; surf.userData.full = idx.length;
    g.add(surf);
  }
  g.visible = false;
  g.userData = { matLE, matSurf };
  return g;
}
function iceTick(dt, env) {
  if (!env || dt <= 0) return;
  const wx = env.wx, temp = env.temp != null ? env.temp : 18;
  if (env.onGround) {
    if (wx === 'snow' || temp <= 2) S.ice += dt / 240;                    // freezing ground: full coat ~4 min
    else if (temp <= 5 && (wx === 'rain' || wx === 'fog')) S.ice += dt / 600;
    else if (temp > 6) S.ice -= dt / 180;                                 // warm ramp melts it
  } else {
    const tempAloft = temp - (env.altFt || 0) * 0.002;                    // ~2C per 1000 ft
    const inCloud = (wx === 'overcast' || wx === 'rain' || wx === 'snow') && env.altFt > 1500 && env.altFt < 20000;
    if (inCloud && tempAloft <= 0) S.ice += dt / 150;                     // rime in cloud, faster
    else if (tempAloft > 4) S.ice -= dt / 240;                            // warm air sheds it
  }
  S.ice = Math.max(0, Math.min(1, S.ice));
  if (env.fdm) env.fdm.ice = S.ice;
  // buffet warning once per flight if she climbs away frosty
  if (!env.onGround && S.ice > 0.5 && !S.buffetWarned) {
    S.buffetWarned = true; logEvent('ice-buffet', S.ice.toFixed(2));
    if (env.toast) env.toast('⚠ Buffet — rime ice on the wing. Climb gently, find warm air.', 5000);
  }
  // frost shell on the aircraft
  if (env.ac) {
    if (S.frostAc !== env.ac) { S.frost = buildFrost(); env.ac.add(S.frost); S.frostAc = env.ac; }
    const f = S.frost;
    f.visible = S.ice > 0.02;
    if (f.visible) {
      f.userData.matLE.opacity = Math.min(1, S.ice * 2.4) * 0.95;
      f.userData.matSurf.opacity = Math.max(0, Math.min(1, (S.ice - 0.22) * 1.7)) * 0.82;
      const creep = Math.max(0, Math.min(1, S.ice * 1.35));
      f.traverse(o => { if (o.geometry && o.userData.full) o.geometry.setDrawRange(0, Math.floor(o.userData.full * creep / 3) * 3); });
    }
  }
}

// ------------------------------------------------------------ per-frame
function readForce(env) {
  let f = null;
  try { f = localStorage.getItem(FORCE_KEY); if (f) localStorage.removeItem(FORCE_KEY); } catch (e) { }
  if (!f) return;
  const [kind, arg] = String(f).split(':');
  if (kind === 'lightning') { if (!beginHold(env, arg ? +arg : 0, true)) S.pending.lightning = arg ? +arg : 45; }
  else if (kind === 'clear') { if (S.hold) S.hold.t = Math.max(S.hold.t, S.hold.dur); }
  else if (kind === 'deice') { if (!beginDeice(env, true)) S.pending.deice = true; }
  else if (kind === 'medical') { if (!beginMedical(env, true)) S.pending.medical = true; }
  else if (kind === 'ice') { S.ice = Math.max(0, Math.min(1, +arg || 0.8)); logEvent('ice-force', S.ice.toFixed(2)); }
  logEvent('force', f);
}

export function frame(dt, env) {
  if (!env || !env.crew) return;
  S.env = env;
  const crew = env.crew, T = crew.turn;
  if (crew.state === 'off' || !env.onGround) iceTick(dt, env); // [Phase 4 rime] airborne/off-stand: render clock; at the stand apply() ticks it on sim time
  // stand gone: restore everything, never leak a freeze or a shifted rig.
  // (The state machines themselves tick in apply(), from GroundCrew.update —
  // between the turnaround posing everyone and the instanced commit, so ops
  // overrides are what actually renders. frame() only carries the env in.)
  if (crew.state === 'off' || !T || !T.mode) {
    if (S.hold) endHold(true);
    if (S.deice) endDeice(true);
    if (S.medical) endMedical(true);
    S.clear = null; S.session = null;
    readForce(env); // forces can arm before the stand exists
  }
}

export function apply(crew, dt) {
  const env = S.env; if (!env || !crew) return;
  if (env.onGround) iceTick(dt, env); // [Phase 4 rime] sim-time accretion at the stand
  const T = crew.turn;
  if (crew.state === 'off' || !T || !T.mode) return;
  // new stand session: re-arm the once-per-stand reactions. Detected by mode
  // change or the turnaround clock restarting — NOT by svc position, which
  // the lightning pull-back itself moves.
  const sessKey = T.mode;
  const restarted = S.lastTurnT != null && T.t < S.lastTurnT - 1;
  S.lastTurnT = T.t;
  if ((S.session !== sessKey || restarted) && crew.state === 'parked') {
    if (S.session !== null) { // a genuinely new stand, not the first frame
      if (S.hold) endHold(true);
      if (S.deice) endDeice(true);
      if (S.medical) endMedical(true);
      S.clear = null;
    }
    S.session = sessKey;
    S.settle = 3; S.beaconPrev = !!env.beacon; S.engPrev = !!(env.eng && (env.eng[0] || env.eng[1])); // spawn transients are not the captain's doing
    S.frostSpotted = false; S.iceWarned = false;
    S.rainT = 0; S.holdDone = false; S.deiceDone = false; S.medRolled = false;
    S.holdRolled = Math.random() < 0.6; // rain cell may or may not park over us
  }
  readForce(env);
  // armed forces fire when the stand is suitable
  if (S.pending.lightning && crew.state === 'parked') { const d = S.pending.lightning; S.pending.lightning = null; beginHold(env, d, true); }
  if (S.pending.deice && crew.state === 'parked' && T.mode === 'dep') { S.pending.deice = false; beginDeice(env, true); }
  if (S.pending.medical && crew.state === 'parked' && T.mode === 'arr') { S.pending.medical = false; beginMedical(env, true); }

  const parked = crew.state === 'parked';
  if (S.settle > 0) S.settle -= dt;
  crew.opsJune = !!(S.hold || S.medical || S.clear); // crew7 yields June's placement while ops owns her
  // ---- beacon / engine edges (never during a hold: the ramp is already clear)
  const beacon = !!env.beacon, eng = !!(env.eng && (env.eng[0] || env.eng[1]));
  if (parked && !S.hold && S.settle <= 0) {
    // level-triggered, not edge-only: a beacon already on when the crew
    // arrive (or carried across a restart) still clears the stand
    if ((beacon || eng) && !S.clear) beginClear(env, eng && !beacon ? 'engine' : 'beacon');
    if (eng && !S.engPrev) engineWarning(env);
    if (!beacon && !eng && S.clear) { S.clear = null; logEvent('beacon-off', 'crew returns'); }
  }
  S.beaconPrev = beacon; S.engPrev = eng;

  // ---- organic triggers
  if (parked && !env.hold && !S.hold) {
    if (env.ts && !S.holdDone) { // [Real Weather] a real thunderstorm over the field holds the ramp — no dice roll, the sky already decided
      S.rainT += dt;
      if (S.rainT > 8) beginHold(env, 0, false);
    } else if (env.wx === 'rain' && !S.holdDone && S.holdRolled) {
      S.rainT += dt;
      if (S.rainT > 50) beginHold(env, 0, false);
    }
    if (T.mode === 'dep' && !S.deiceDone && !S.deice && T.t > 15 && (env.wx === 'snow' || (env.temp != null && env.temp <= 2))) beginDeice(env, false);
  }
  // [Phase 4 rime] crew spot accretion and call it before departure — even
  // before sign-in: June is standing there looking at the wing
  if (parked && !S.hold) {
    if (T.mode === 'dep' && S.ice > 0.35 && !S.frostSpotted && !S.deice) {
      S.frostSpotted = true; logEvent('frost-spotted', S.ice.toFixed(2));
      if (env.home) opsCard('june', 'RAMP · FROST', 'JUNE CALLOWAY', ["Captain — frost on the wing, leading edge first, creeping back.", "She wants a spray before she flies. Dana can have the rig here in minutes; say the word, or just wait and it'll come to you."]);
      else opsCard('dana', 'RAMP · FROST', 'DANA WHITFIELD', ["Frost building on the wing, Captain — leading edges first.", "De-ice rig will sort her before departure. Nobody flies frosty on my stand."]);
    }
    if (T.mode === 'arr' && !S.medRolled && T.t > 4) {
      S.medRolled = true;
      if (Math.random() < 0.125) beginMedical(env, false); // rare: about one arrival in eight
    }
  }

  // ---- run the state machines; overrides re-commit the instanced crew
  let moved = false;
  if (S.hold) moved = updateHold(dt, env) || moved;
  else {
    if (S.clear) moved = updateClear(dt, env) || moved;   // Dana clears on beacon...
    if (S.deice) moved = updateDeice(dt, env) || moved;
    if (S.medical) moved = updateMedical(dt, env) || moved; // ...but June at the door wins slot 15
  }
  // no commit here: GroundCrew.update commits right after apply()
  if (S.cardAt && performance.now() - S.cardAt > 30000 && !S.hold && !S.clear && !S.medical && !S.deice) { closeCard(); S.cardAt = 0; } // brief stays up while its event is live
}

export function holdActive() { return !!S.hold; } // [RAMP LIFE Phase 5] cheap lightning flag for neighbours
export function state() {
  const el = document.getElementById('opsCard');
  return {
    cleared: !!S.clear,
    hold: S.hold ? { phase: S.hold.phase, t: +S.hold.t.toFixed(1), dur: +S.hold.dur.toFixed(1), shift: +S.hold.shift.toFixed(2) } : null,
    deice: S.deice ? { state: S.deice.state, t: +S.deice.t.toFixed(1) } : null,
    medical: S.medical ? { state: S.medical.state, t: +S.medical.t.toFixed(1) } : null,
    pending: { ...S.pending }, ice: +S.ice.toFixed(3),
    frost: S.frost ? { visible: S.frost.visible, kids: S.frost.children.length, opLE: +S.frost.userData.matLE.opacity.toFixed(2), opSurf: +S.frost.userData.matSurf.opacity.toFixed(2), parent: S.frost.parent ? (S.frost.parent.name || S.frost.parent.type) : null } : null,
    lastEvent: S.lastEvent,
    events: S.events.map(e => e.kind + (e.detail ? ':' + e.detail : '')),
    cardText: el ? el.textContent.replace(/\s+/g, ' ').trim() : null,
  };
}
