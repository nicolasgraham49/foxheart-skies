// [RAMP LIFE Phase 5] The Living Airport — the stands either side of home
// run their own turns. Stand 7 keeps the full treatment; neighbours 6 and 8
// are theatre at a distance: a jet taxis in, chocks, belt/fuel/catering
// dock and work, pushback, taxi out, an empty stand breathing for a while,
// then the next arrival. Two staggered clocks so the ramp around the
// captain always has something moving, and the taxi lane behind Stand 7
// sees a neighbour cross on a believable path (wingtip clearance is real:
// the lane sits at z=+78 local, the captain's tail at z=+19, his vehicles
// inside z=+42 — nothing neighbourly ever enters his stand box).
//
// Light by design (the A32 phone gate is load-bearing): one jet (traffic
// geometry, low LOD on low quality), three vehicles and a tug from the
// existing GSE kit, four crew figures in two InstancedMeshes for BOTH
// stands. Distance LOD: full detail near, crew hidden mid, jet-only far,
// with update-rate scaling to match. Kill switch for A/B perf checks:
// localStorage 'foxheart.neighbours.off' = '1'.
//
// Bad days spread: the Phase 4 lightning hold (crewops) freezes neighbour
// clocks, jogs their crew to cover and pulls vehicles back — the whole
// ramp goes quiet together and returns together. Offsets are preserved
// across the freeze, so the stagger (and lane deconfliction) survives it.
// Scope: KTPA home row only. Other airports keep their scenery fleet and
// moving traffic; neighbour turns there are deferred, not faked.
import * as THREE from 'three';
import { atmos } from './sky.js';
import { coneGeometry, gseMats, T } from './env-gse.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { trafficAirliner, trafficGlassMaterial, TRAFFIC_LIVERIES } from './ac-traffic.js';
import { TYPES } from './ac-types.js';
import * as CrewOps from './crewops.js'; // [Phase 5] the lightning hold clears the neighbours too

const clamp01 = v => Math.max(0, Math.min(1, v));
const smooth = v => { v = clamp01(v); return v * v * (3 - 2 * v); };
const lerp = (a, b, k) => a + (b - a) * k;
const easeIO = v => smooth(v);

// the neighbour cycle (seconds). Lane use (taxi-in 0-35, taxi-out 195-225)
// never overlaps between the two stands at the chosen offsets — checked
// in the harness, preserved across lightning freezes.
const CYCLE = 300;
const PHASES = [
  [0, 'taxi-in'], [35, 'settle'], [45, 'vehicles-in'], [70, 'servicing'],
  [150, 'vehicles-out'], [170, 'pushback'], [195, 'taxi-out'], [225, 'empty'],
];
const phaseAt = c => { let p = 'empty'; for (const [t, n] of PHASES) if (c >= t) p = n; return p; };

const S = {
  built: null,          // standB identity the neighbours were built for
  root: null, list: [], // per-neighbour state
  t: 0, hold: false, holdWas: false,
  events: [],           // neighbour happenings June/Dana may mention {kind, gate, at}
  lastLineAt: -999, lineN: 0,
  acc: 0,
};

function foxG() { const t = TYPES.find(x => x.id === 'fox') || TYPES[0]; return { G: t.gse, D: t.dim }; }

// ---------------------------------------------------------------- the jet
function buildJet(q, liv) {
  const g = new THREE.Group(); g.name = 'neighbour-jet';
  let geo; try { geo = trafficAirliner(q === 'low' ? 'low' : 'high', liv % 2 ? 'stretch' : 'std'); } catch (e) { return g; }
  const L = TRAFFIC_LIVERIES[liv % TRAFFIC_LIVERIES.length];
  const bodyM = atmos(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.3, envMapIntensity: 1.8 }));
  bodyM.color.setRGB(L.body[0], L.body[1], L.body[2]);
  const finM = atmos(new THREE.MeshStandardMaterial({ roughness: 0.24, metalness: 0.25, side: THREE.DoubleSide, envMapIntensity: 1.6 }));
  finM.color.setRGB(L.fin[0], L.fin[1], L.fin[2]);
  const body = new THREE.Mesh(geo.body, bodyM); body.castShadow = q !== 'low';
  const fin = new THREE.Mesh(geo.fin, finM); fin.castShadow = q !== 'low';
  g.add(body, fin);
  if (geo.glass && geo.glass.attributes.position.count) g.add(new THREE.Mesh(geo.glass, trafficGlassMaterial()));
  // anti-collision beacon: blinks whenever the jet is moving or about to
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xff2a1a, transparent: true, opacity: 0 }));
  beacon.position.set(0, 2.35, 2); g.add(beacon); g.userData.beacon = beacon;
  g.position.y = 3.6;
  return g;
}

// crew figure geometry: hi-vis body + head, instanced across both stands
function crewGeos() {
  const body = new THREE.CapsuleGeometry(0.21, 0.95, 3, 8); body.translate(0, 0.85, 0);
  const head = new THREE.SphereGeometry(0.14, 8, 6); head.translate(0, 1.62, 0);
  const cap = new THREE.CylinderGeometry(0.15, 0.16, 0.09, 8); cap.translate(0, 1.74, 0);
  return { body, head, cap };
}
const CREW_COLS = [0xff7a1a, 0xc6e33c, 0xc6e33c, 0x3c8ee3]; // marshaller, loaders, agent
const SKIN = [0x8a5a3b, 0xc98e64, 0x6e4530, 0xe0b08a];

// per-neighbour crew keyframe spots (stand-local): [x, z] by phase group
const CREW_SPOTS = {
  guide: [[0, -26], [6, -20], [-6, -20], [10, -28]],       // taxi-in: marshaller on the line
  work: [[4, -16], [3.2, -6], [3.2, 8], [12, -24]],        // servicing
  clear: [[14, -30], [18, -26], [-14, -26], [10, -32]],    // pushback clear
  cover: [[-22, -33], [-19, -34], [-25, -32], [-16, -33]], // lightning cover (jetbridge side)
  rest: [[24, -30], [26, -27], [22, -27], [20, -31]],      // empty stand
};
function crewSpots(phase, hold) {
  if (hold) return CREW_SPOTS.cover;
  if (phase === 'taxi-in' || phase === 'settle') return CREW_SPOTS.guide;
  if (phase === 'vehicles-in' || phase === 'servicing' || phase === 'vehicles-out') return CREW_SPOTS.work;
  if (phase === 'pushback' || phase === 'taxi-out') return CREW_SPOTS.clear;
  return CREW_SPOTS.rest;
}


// Stylized neighbour vehicles (Phase 4 rig precedent): merged vertex-colour
// boxes, 2 meshes each (body + moving part) — the full GSE kit vehicles
// carry ~12 sub-meshes apiece, too heavy to duplicate beside the phone gate.
const vehMat = atmos(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15 }));
function box(list, w, h, d, x, y, z, col, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); g.rotateY(ry); g.translate(x, y, z);
  const c = new THREE.Color(col), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); list.push(g);
}
function wheels(list, zs, x = 0.95, r = 0.42) {
  for (const z of zs) for (const sd of [-1, 1]) {
    const g = new THREE.CylinderGeometry(r, r, 0.3, 10); g.rotateZ(Math.PI / 2); g.translate(sd * x, r, z);
    const c = new THREE.Color(0x17181a), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); list.push(g);
  }
}
function meshOf(list, q) { const m = new THREE.Mesh(mergeGeometries(list), vehMat); m.castShadow = q !== 'low'; return m; }
function buildVehicle(id, q) {
  const g = new THREE.Group(); const L = [];
  if (id === 'belt') {
    box(L, 2.0, 0.9, 5.6, 0, 0.85, 0.6, 0xe8b13a); box(L, 1.9, 1.1, 1.6, 0, 1.5, 2.9, 0x2a2f38);
    box(L, 1.7, 0.7, 0.1, 0, 1.75, 2.08, 0x9fd8f5); wheels(L, [-1.2, 2.6]);
    g.add(meshOf(L, q));
    const B = []; box(B, 0.95, 0.22, 7.6, 0, 0, -3.4, 0x3a3f47); box(B, 0.8, 0.1, 7.6, 0, 0.16, -3.4, 0x22252a);
    const boom = meshOf(B, q); boom.position.set(0, 0.95, 2.6); g.add(boom); g.userData.boom = boom;
  } else if (id === 'fuel') {
    box(L, 2.3, 1.5, 6.4, 0, 1.35, 0.4, 0xf1f2f3); box(L, 2.34, 0.35, 6.44, 0, 1.9, 0.4, 0xc4161c);
    box(L, 2.1, 1.3, 1.7, 0, 1.15, -3.6, 0xc4161c); box(L, 1.9, 0.65, 0.1, 0, 1.5, -4.42, 0x9fd8f5);
    wheels(L, [-3.4, 1.8, 3.2], 1.05, 0.5);
    g.add(meshOf(L, q));
    const P = []; box(P, 1.5, 0.14, 1.5, 0, 0, 0, 0x8e99a8);
    const plat = meshOf(P, q); plat.position.set(0, 1.0, -1.2); g.add(plat); g.userData.plat = plat;
  } else if (id === 'cat') {
    box(L, 2.4, 0.8, 8.6, 0, 0.85, 0, 0xdfe5ea); box(L, 2.2, 1.2, 1.8, 0, 1.3, -3.9, 0x2a7a8c);
    box(L, 2.0, 0.6, 0.1, 0, 1.6, -4.78, 0x9fd8f5); wheels(L, [-3.6, 3.2], 1.05, 0.48);
    g.add(meshOf(L, q));
    const B = []; box(B, 2.3, 2.2, 4.6, 0, 1.1, 0, 0xf4f6f8); box(B, 2.34, 0.4, 4.64, 0, 2.0, 0, 0x2a7a8c);
    const boxG = meshOf(B, q); boxG.position.set(0, 1.25, 0.8); g.add(boxG); g.userData.boxG = boxG;
  } else if (id === 'tug') {
    box(L, 1.9, 0.85, 3.6, 0, 0.75, 0, 0xe8b13a); box(L, 1.7, 0.85, 1.5, 0, 1.55, -0.3, 0x2a2f38);
    box(L, 1.5, 0.5, 0.1, 0, 1.7, -1.03, 0x9fd8f5); wheels(L, [-1.2, 1.2], 0.9, 0.4);
    g.add(meshOf(L, q));
  } else { // gpu
    box(L, 1.3, 1.25, 2.3, 0, 1.05, 0, 0xd5d9dc); box(L, 1.34, 0.2, 2.34, 0, 1.55, 0, 0xf2762e);
    wheels(L, [-0.75, 0.75], 0.62, 0.26);
    g.add(meshOf(L, q));
  }
  return { obj: g };
}

// vehicle dock / staging spots (stand-local), from the fox GSE spec
function vehSpots(G, D) {
  const tip = { z: -2.2 };
  return {
    belt: { dock: [1.55 - tip.z, G.belt1z, Math.PI / 2], stage: [27, 16, 0], pose: (v, k) => { v.obj.userData.boom.rotation.x = -0.30 * k; } }, // boom rises to the hold sill
    fuel: { dock: [G.fuelX, G.fuelz, 0], stage: [27, 2, 0], pose: (v, k) => { v.obj.userData.plat.position.y = 1.0 + 0.9 * k; } },
    cat: { dock: [G.catX, G.doorR1z, Math.PI / 2], stage: [27, -24, 0], pose: (v, k) => { v.obj.userData.boxG.position.y = 1.25 + 1.8 * k; } },
  };
}

function buildNeighbour(env, standB, st, gate, offset, dir, liv) {
  const fr = standB.b.frame;
  const fx = standB.x + st.x - fr.nx * 2, fz = standB.z + st.z - fr.nz * 2;
  const g = new THREE.Group(); g.name = 'neighbour-' + gate;
  g.position.set(fx, env.ground(fx, fz).h, fz);
  g.rotation.y = Math.atan2(fr.nx, fr.nz);
  const { G, D } = foxG();
  const jet = buildJet(env.q, liv); g.add(jet);
  const spots = vehSpots(G, D);
  const vehs = {};
  for (const id of ['belt', 'fuel', 'cat']) { const v = buildVehicle(id, env.q); g.add(v.obj); vehs[id] = v; }
  const tug = buildVehicle('tug', env.q); g.add(tug.obj);
  const gpu = buildVehicle('gpu', env.q).obj; gpu.position.set(4.2, 0, D.noseGearZ - 3.9); gpu.rotation.y = 0.4; g.add(gpu);
  const cones = new THREE.InstancedMesh(coneGeometry(), gseMats(env.q).paint, 6);
  [[0, D.noseZ - 2.5], [-D.span / 2 - 0.6, 4], [D.span / 2 + 0.6, 4], [0, D.tailZ + 2], [-6.5, -1.05], [6.5, -1.05]]
    .forEach((p, i) => cones.setMatrixAt(i, T(p[0], 0, p[1])));
  cones.frustumCulled = false; g.add(cones);
  // taxi paths (stand-local). Lane z=+78 behind the stands.
  const V3 = (x, z) => new THREE.Vector3(x, 3.6, z);
  const inCurve = new THREE.CatmullRomCurve3([V3(dir * 220, 78), V3(dir * 90, 78), V3(dir * 40, 74), V3(dir * 16, 56), V3(dir * 4, 30), V3(0, 10), V3(0, 0)]);
  const outCurve = new THREE.CatmullRomCurve3([V3(0, 46), V3(dir * 14, 62), V3(dir * 44, 75), V3(dir * 110, 78), V3(dir * 220, 78)]);
  const n = {
    gate, dir, offset, g, jet, vehs, spots, tug, gpu, cones, inCurve, outCurve,
    c: offset, phase: 'empty', prevPhase: 'empty', lod: 0, acc: 0,
    crewPos: CREW_SPOTS.rest.map(p => [...p]), world: new THREE.Vector3(fx, 0, fz),
    late: gate === '8', // one neighbour runs late on a deterministic cycle — Dana notices
  };
  env.scene.add(g);
  return n;
}

function build(env) {
  teardown(env);
  const stands = env.standB.b.stands;
  S.root = new THREE.Group(); S.root.name = 'neighbours';
  // crew instancing shared across both stands: 4 figures each
  const { body, head, cap } = crewGeos();
  const crewN = env.q === 'low' ? 4 : 8;
  const mat = c => atmos(new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }));
  S.crewBody = new THREE.InstancedMesh(body, mat(0xffffff), crewN);
  S.crewHead = new THREE.InstancedMesh(head, mat(0xffffff), crewN);
  S.crewCap = new THREE.InstancedMesh(cap, mat(0xffffff), crewN);
  for (const im of [S.crewBody, S.crewHead, S.crewCap]) { im.frustumCulled = false; im.castShadow = env.q !== 'low'; }
  const C = new THREE.Color();
  for (let i = 0; i < crewN; i++) {
    S.crewBody.setColorAt(i, C.setHex(CREW_COLS[i % 4]));
    S.crewHead.setColorAt(i, C.setHex(SKIN[i % 4]));
    S.crewCap.setColorAt(i, C.setHex(i % 4 === 3 ? 0x1c2f4a : 0x2a2f38));
  }
  S.crewPer = crewN / 2;
  S.list = [
    buildNeighbour(env, env.standB, stands[5], '6', 40, -1, 3),
    buildNeighbour(env, env.standB, stands[7], '8', 190, 1, 7),
  ];
  env.scene.add(S.crewBody, S.crewHead, S.crewCap);
  S.built = env.standB;
  for (const n of S.list) pose(n, 0, false);
  commitCrew();
}

function teardown(env) {
  if (!S.built) return;
  const scene = env && env.scene;
  for (const n of S.list) if (scene) scene.remove(n.g);
  if (scene) for (const im of [S.crewBody, S.crewHead, S.crewCap]) if (im) scene.remove(im);
  S.list = []; S.built = null; S.crewBody = S.crewHead = S.crewCap = null;
}
export function reset() { S.events = []; S.lastLineAt = -999; } // new flight: events clear; geometry rebuilds on standB change

// ---------------------------------------------------------------- posing
const _p = new THREE.Vector3(), _tan = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1), _e = new THREE.Euler();
function jetOnCurve(n, curve, u) {
  curve.getPointAt(clamp01(u), _p); curve.getTangentAt(clamp01(u), _tan);
  n.jet.position.set(_p.x, 3.6, _p.z);
  n.jet.rotation.y = Math.atan2(-_tan.x, -_tan.z); // nose is -z local
}
function vehPose(n, id, k, pullBack) {
  const v = n.vehs[id], sp = n.spots[id];
  const e = easeIO(k);
  const x = lerp(sp.stage[0], sp.dock[0], e), z = lerp(sp.stage[1], sp.dock[1], e) + (pullBack ? 5 * pullBack : 0);
  let yaw = lerp(sp.stage[2], sp.dock[2], e);
  v.obj.position.set(x, 0, z); v.obj.rotation.y = yaw;
  sp.pose(v, smooth((k - 0.75) / 0.25));
}
function pose(n, dt, hold) {
  const c = n.c, phase = phaseAt(c); n.phase = phase;
  const pull = hold ? 1 : 0; // lightning: vehicles pulled back off the jet
  // jet
  if (phase === 'taxi-in') { n.jet.visible = true; jetOnCurve(n, n.inCurve, easeIO(c / 35) * 0.999); }
  else if (phase === 'pushback') {
    n.jet.visible = true;
    const k = easeIO((c - 170) / 25);
    n.jet.position.set(0, 3.6, lerp(0, 46, k));
    n.jet.rotation.y = lerp(0, n.dir * 0.32, smooth((k - 0.55) / 0.45)); // tail swings toward the lane
  } else if (phase === 'taxi-out') { n.jet.visible = true; jetOnCurve(n, n.outCurve, easeIO((c - 195) / 30)); }
  else if (phase === 'empty') { n.jet.visible = false; }
  else { n.jet.visible = true; n.jet.position.set(0, 3.6, 0); n.jet.rotation.y = 0; }
  // beacon blinks while moving / pushing; dark parked, dark empty
  const moving = phase === 'taxi-in' || phase === 'pushback' || phase === 'taxi-out' || phase === 'vehicles-out';
  if (n.jet.userData.beacon) n.jet.userData.beacon.material.opacity = moving && !hold ? (Math.sin(S.t * 7 + n.offset) > 0.55 ? 0.95 : 0.05) : 0;
  // vehicles: dock k by phase
  let k = 0;
  if (phase === 'vehicles-in') k = (c - 45) / 25;
  else if (phase === 'servicing') k = 1;
  else if (phase === 'vehicles-out') k = 1 - (c - 150) / 20;
  const stagger = { belt: 0, fuel: 0.18, cat: 0.36 };
  for (const id of ['belt', 'fuel', 'cat']) vehPose(n, id, clamp01(k * 1.36 - stagger[id]), pull);
  // tug: stages clear, hooks up for pushback, follows the nose, then parks
  const tug = n.tug.obj;
  if (phase === 'pushback') {
    const kk = easeIO((c - 170) / 25), jz = lerp(0, 46, kk), yaw = n.jet.rotation.y;
    tug.position.set(Math.sin(yaw) * 15.5, 0, jz - Math.cos(yaw) * 15.5); tug.rotation.y = yaw;
    tug.visible = true;
  } else if (phase === 'vehicles-out') { tug.visible = true; tug.position.set(9, 0, -22); tug.rotation.y = 0.5; }
  else { tug.visible = phase !== 'empty' || true; tug.position.set(24, 0, -18); tug.rotation.y = 0.2; }
  n.gpu.visible = phase !== 'taxi-in' && phase !== 'taxi-out' && phase !== 'empty' && phase !== 'pushback';
  n.cones.visible = phase !== 'taxi-in' && phase !== 'taxi-out' && phase !== 'empty';
  // crew spots ease toward their phase keyframes (jog when holding)
  const spots = crewSpots(phase, hold);
  const rate = hold ? 3.4 : 0.55; // lightning jog is brisk: cover in ~6 s from the farthest spot
  for (let i = 0; i < 4; i++) {
    const cur = n.crewPos[i], tgt = spots[i];
    const dx = tgt[0] - cur[0], dz = tgt[1] - cur[1], d = Math.hypot(dx, dz);
    if (d > 0.05 && dt > 0) { const step = Math.min(d, rate * dt * (hold ? 2.2 : 1.6)); cur[0] += dx / d * step; cur[1] += dz / d * step; cur.moving = true; }
    else cur.moving = false;
  }
}
function commitCrew() {
  if (!S.crewBody) return;
  let idx = 0;
  for (const n of S.list) {
    for (let i = 0; i < S.crewPer; i++) {
      const [x, z] = n.crewPos[i];
      const bob = n.crewPos[i].moving ? Math.abs(Math.sin(S.t * 9 + i * 1.7)) * 0.06 : Math.sin(S.t * 1.4 + i) * 0.012;
      _p.set(x, bob, z); n.g.localToWorld(_p);
      _e.set(0, n.g.rotation.y + (i % 2 ? 0.5 : -0.4), 0); _q.setFromEuler(_e);
      _m.compose(_p, _q, _s);
      S.crewBody.setMatrixAt(idx, _m); S.crewHead.setMatrixAt(idx, _m); S.crewCap.setMatrixAt(idx, _m);
      idx++;
    }
  }
  S.crewBody.instanceMatrix.needsUpdate = true;
  S.crewHead.instanceMatrix.needsUpdate = true;
  S.crewCap.instanceMatrix.needsUpdate = true;
  const vis = S.list.some(n => n.lod === 0);
  S.crewBody.visible = S.crewHead.visible = S.crewCap.visible = vis;
}

// ---------------------------------------------------------------- events / lines
function note(kind, gate) { S.events.push({ kind, gate, at: S.t }); if (S.events.length > 6) S.events.shift(); }
const NEIGHBOUR_LINES = {
  june: {
    pushback: g => [`There goes Stand ${g}.`, "I always wave. They never see it, but I always wave."],
    arrival: g => [`Stand ${g}'s in. Right on the line, too — Sam would approve.`],
    late: g => [`Stand ${g} is running late again.`, "Their crew's doing the fast walk. You know the fast walk."],
    allclear: () => ["Whole ramp's back, Captain. Every stand, same second.", "That's my favourite sound — everybody moving again."],
  },
  dana: {
    pushback: g => [`Stand ${g} is pushing. Their turn ran clean — ours will too.`],
    arrival: g => [`Neighbour's in at ${g}. Ramp's full up, Captain — good day for it.`],
    late: g => [`Stand ${g} is behind. If their bags spill onto our lane, I'll have words.`],
    allclear: () => ["All-clear across the ramp, Captain. Neighbours are rolling again too."],
  },
};
// occasional neighbour colour for June/Dana — never ahead of ops/memory
// lines that matter more; crewtalk asks ops first, then us, then crew7.
export function lineFor(person) {
  if (!S.built || (person.id !== 'june' && person.id !== 'dana')) return null;
  if (S.t - S.lastLineAt < 150) return null;
  const ev = S.events.find(e => S.t - e.at < 120);
  if (!ev) return null;
  S.events = S.events.filter(e => e !== ev);
  S.lastLineAt = S.t; S.lineN++;
  const book = NEIGHBOUR_LINES[person.id];
  return { c: book[ev.kind] ? book[ev.kind](ev.gate) : book.arrival(ev.gate) };
}

// ---------------------------------------------------------------- per-frame
// env: { scene, ground, standB, apt, camPos, q }
export function frame(dt, env) {
  if (!env) return;
  S.offT = (S.offT || 0) - dt; if (S.offT <= 0) { S.offT = 1; try { S.off = localStorage.getItem('foxheart.neighbours.off') === '1'; } catch (e) { S.off = false; } } if (S.off) { teardown(env); return; }
  if (env.apt !== 'KTPA' || !env.standB || !env.standB.b || !env.standB.b.stands || env.standB.b.stands.length < 8) { teardown(env); return; }
  if (S.built !== env.standB) build(env);
  S.t += dt;
  const hold = CrewOps.holdActive(); // cheap flag — state() allocates + touches DOM
  if (hold && !S.holdWas) note('hold', null);
  if (!hold && S.holdWas) note('allclear', null);
  S.holdWas = hold; S.hold = hold;
  let crewDirty = false;
  for (const n of S.list) {
    // LOD by camera distance + update-rate scaling
    const d = env.camPos ? env.camPos.distanceTo(n.world) : 0;
    n.lod = d < 220 ? 0 : d < 520 ? 1 : 2;
    n.acc += dt;
    const step = n.lod === 0 ? 0 : n.lod === 1 ? 0.1 : 0.5;
    if (n.acc < step) continue;
    const sdt = n.acc; n.acc = 0;
    if (!hold) { // lightning freezes neighbour clocks with everyone else's
      const prev = phaseAt(n.c);
      n.c = (n.c + sdt) % CYCLE;
      const now = phaseAt(n.c);
      if (now !== prev) {
        if (now === 'pushback') note('pushback', n.gate);
        if (now === 'settle') note(n.late && Math.floor(S.t / CYCLE) % 2 === 0 ? 'late' : 'arrival', n.gate);
      }
    }
    // LOD visibility: far = jet only; mid = jet + vehicles
    pose(n, sdt, hold);
    const detail = n.lod < 2; // far LOD: jet only
    for (const id of ['belt', 'fuel', 'cat']) n.vehs[id].obj.visible = detail;
    if (!detail) { n.tug.obj.visible = false; n.gpu.visible = false; n.cones.visible = false; }
    if (n.lod === 0) crewDirty = true;
  }
  if (crewDirty || hold) commitCrew();
  else if (S.crewBody) { const vis = S.list.some(n => n.lod === 0); S.crewBody.visible = S.crewHead.visible = S.crewCap.visible = vis; }
}

export function state() {
  let meshes = 0;
  for (const n of S.list) n.g.traverse(o => { if (!o.isMesh) return; for (let a = o; a; a = a.parent) if (!a.visible) return; meshes++; });
  if (S.crewBody && S.crewBody.visible) meshes += 3;
  return {
    built: !!S.built, hold: S.hold, t: +S.t.toFixed(1), meshes,
    neighbours: S.list.map(n => ({
      gate: n.gate, phase: n.phase, c: +n.c.toFixed(1), lod: n.lod,
      jet: n.jet.visible ? [+n.jet.position.x.toFixed(1), +n.jet.position.z.toFixed(1), +n.jet.rotation.y.toFixed(2)] : null,
      crew: n.crewPos.map(p => [+p[0].toFixed(1), +p[1].toFixed(1)]),
    })),
    events: S.events.map(e => e.kind + (e.gate ? ':' + e.gate : '')),
  };
}
