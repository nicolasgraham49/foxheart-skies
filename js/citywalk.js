// [Walkable cities] v1 — a world you can live in, first step. At each featured
// airport the downtown the game already paints as a skyline (the qualifying
// wld-cities core nearest the airport) gains a GROUND level: a walkable district
// of real streets on the shared hood grid — building frontages from the same
// instanced kits as the far ring and the near tiles (genTall / genLowRise into
// fresh lists + makeKits), ground-floor shop canopies, street lamps, sidewalk
// trees in the airport's own vegetation, a few walking pedestrians and slow
// street cars, and a signposted CITY SHUTTLE at the terminal landside that
// fades the captain to the district and back. Walking the city is a pre-flight /
// post-flight pleasure: it never gates sign-in, the walk-around or boarding,
// and a district that cannot be built (no qualifying core, no honest land)
// simply does not exist — the flight flow is untouched either way.
// The generated 1,532 airports keep their skylines as scenery in v1: no
// walkable districts there (their towns are generic blobs, not cores).
// Perf: the district is built inside the on-foot session only, from instanced
// kits with computed bounding spheres (culled when out of frame); a gate start
// never builds one, so the standing flight-scene perf probe is untouched.
import * as THREE from 'three';
import { HOOD, B, RW, SW, blockInfo, genTall, genLowRise, lists, makeKits, KIT_NAMES, toGrid, toLocal } from './wld-hood.js';
import { skylineStyle, regionIdOf, SKYLINE_LANDMARKS } from './wld-cities.js';
import { identityFor } from './env-identity.js';

const R_DIST = 340;            // district radius (m) around its centre block
const ZONE_HW = 8.6;           // street walk-zone half width: asphalt + sidewalk + frontage margin
const STOP_R = 2.6;            // shuttle-stop prompt / ride radius (m)
const CITY_NAMES = { tampa: 'Tampa', miami: 'Miami', seoul: 'Seoul', la: 'Los Angeles', sf: 'San Francisco', nyc: 'New York', panama: 'Panama City', tokyo: 'Tokyo', london: 'London', dubai: 'Dubai', singapore: 'Singapore' };
// ---- Tampa landmarks: the real downtown towers at their real coordinates,
// from the sourced reference pack (fsim-harness/citywalk-refs/tampa/REFERENCE.md).
// Heights and lat/lon are sourced there; footprints are modelled (typical floor
// plates) and tints follow the pack's material notes. Two corrections the pack
// proved against the original brief: Tampa's Bank of America Plaza has NO spire
// (flat top with setbacks — the spired BoA Plaza is Atlanta's), and the
// "Regions Building" IS 100 North Tampa (tan granite, green Gothic crown).
// The table itself lives in wld-cities.js (SKYLINE_LANDMARKS) — the far ring
// builds the same towers at ring fidelity, and step 3b below retires those
// ring copies while this district stands.
const TAMPA_LM = SKYLINE_LANDMARKS.tampa || [];
function rivergateTexture(THREE) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
  const g = cv.getContext('2d');
  // repeat (3,3): one tile covers ~40 m around x ~46 m up, so a 5x4 px window
  // lands ~0.78 x 0.72 m (the first cut stretched them into 2.2 m tall slots)
  // and 10 rows per tile x 3 = 30 window rows over 138 m ~ the real 31 floors.
  g.fillStyle = '#d6cbaf'; g.fillRect(0, 0, 256, 256); // French/Texas limestone
  g.fillStyle = 'rgba(120,108,84,0.5)'; for (let y = 0; y < 256; y += 25.6) g.fillRect(0, y, 256, 1.5); // floor light-shelves
  g.fillStyle = 'rgba(38,44,50,0.88)';
  for (let r = 0; r < 10; r++) for (let c = 0; c < 24; c++) g.fillRect(c * 10.67 + 3, r * 25.6 + 9, 5, 4); // small square punched windows
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3); t.anisotropy = 4; t.colorSpace = THREE.SRGBColorSpace; return t;
}

// ---------------------------------------------------------------- small utils
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const yawFacing = (dx, dz) => Math.atan2(-dx, -dz); // onfoot yaw convention: forward = (-sin yaw, -cos yaw)

// ---------------------------------------------------------------- the sign boards
function makeSign(title, sub, idn, faceDir) {
  const g = new THREE.Group();
  try {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256;
    const cx = cv.getContext('2d');
    cx.fillStyle = idn.signBg || '#1d232b'; cx.fillRect(0, 0, 512, 256);
    cx.fillStyle = idn.signFg || '#f3f4f5'; cx.fillRect(0, 216, 512, 10);
    cx.textAlign = 'center'; cx.fillStyle = idn.signFg || '#f3f4f5';
    let fs = 54; cx.font = '700 ' + fs + 'px system-ui, sans-serif';
    while (cx.measureText(title).width > 478 && fs > 24) { fs -= 4; cx.font = '700 ' + fs + 'px system-ui, sans-serif'; }
    cx.fillText(title, 256, 108);
    cx.font = '400 33px system-ui, sans-serif'; cx.globalAlpha = 0.85; cx.fillText(sub, 256, 168);
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.05, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.32 });
    const board = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.9, 0.1), new THREE.MeshStandardMaterial({ color: 0x2a2e33, roughness: 0.8 }));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 1.8), mat); face.position.set(0, 3.0, 0.06);
    const postM = new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.7, metalness: 0.4 });
    // [Proportions fix — Nov 30] board centre 2.45 -> 3.0 m: the bottom edge was
    // at 1.50 m, BELOW the captain's 1.80 m cap top — a head-strike at the exact
    // two spots he must stand (both shuttle stops). Now the edge clears at 2.05 m.
    for (const px of [-1.5, 1.5]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.0, 6), postM); p.position.set(px, 1.5, -0.05); g.add(p); }
    board.position.y = 3.0; g.add(board, face);
  } catch (e) { /* a sign that fails is dressing lost, never a broken district */ }
  g.quaternion.setFromAxisAngle(V3(0, 1, 0), Math.atan2(faceDir.x, faceDir.z));
  return g;
}

// ---------------------------------------------------------------- pedestrians + cars (a handful, plain boxes, no per-frame allocation)
const PED_SKINS = [0xd9b48f, 0xb98a5e, 0x8a5a3b, 0xe8c39a];
const PED_CLOTH = [[0x31517d, 0x2b2b30], [0x7d3131, 0x3a3f45], [0x2e6b4f, 0x22262b], [0xc7a23a, 0x4a4238], [0x5b4a8a, 0x2b2b30], [0xd8d3c8, 0x31517d], [0x22262b, 0x5a4632], [0x2a7d8c, 0x2b2b30]];
function makePed(i) {
  const g = new THREE.Group();
  const [cT, cL] = PED_CLOTH[i % PED_CLOTH.length];
  const mT = new THREE.MeshStandardMaterial({ color: cT, roughness: 0.92 });
  const mL = new THREE.MeshStandardMaterial({ color: cL, roughness: 0.95 });
  const mS = new THREE.MeshStandardMaterial({ color: PED_SKINS[i % PED_SKINS.length], roughness: 0.8 });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.62, 0.26), mT); torso.position.y = 1.07;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.27, 0.23), mS); head.position.y = 1.53;
  const legGeo = new THREE.BoxGeometry(0.15, 0.78, 0.17); legGeo.translate(0, -0.39, 0);
  const legL = new THREE.Mesh(legGeo, mL); legL.position.set(-0.11, 0.79, 0);
  const legR = new THREE.Mesh(legGeo.clone(), mL); legR.position.set(0.11, 0.79, 0);
  const armGeo = new THREE.BoxGeometry(0.11, 0.58, 0.13); armGeo.translate(0, -0.24, 0);
  const armL = new THREE.Mesh(armGeo, mT); armL.position.set(-0.29, 1.32, 0);
  const armR = new THREE.Mesh(armGeo.clone(), mT); armR.position.set(0.29, 1.32, 0);
  g.add(torso, head, legL, legR, armL, armR);
  // [Proportions fix — Nov 30] the kit pedestrian topped out at 1.665 m (head
  // centre 1.53 + half 0.135) — 13 cm shorter than the 1.80 m captain, so every
  // passer-by read as a child next to him. Scaled about the feet: 1.80 m.
  g.scale.setScalar(1.08);
  return { g, legL, legR, armL, armR, ph: Math.random() * 6.28, speed: 1.15 + (i % 4) * 0.13, path: null, s: 0 };
}
function makeCar(colHex) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.62, 4.35), new THREE.MeshStandardMaterial({ color: colHex, roughness: 0.35, metalness: 0.5 }));
  body.position.y = 0.58;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.52, 2.2), new THREE.MeshStandardMaterial({ color: 0x232a31, roughness: 0.2, metalness: 0.4 }));
  cab.position.set(0, 1.12, -0.15);
  g.add(body, cab);
  return { g, path: null, s: 0, speed: 5.2 };
}
// a closed rectangular loop sampled into a dense polyline with per-point ground heights
function loopPath(pts, heightAt, close = true) {
  const out = [];
  const P = close ? [...pts, pts[0]] : pts;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(2, Math.ceil(d / 4));
    for (let k = 0; k < n; k++) { const t = k / n, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t; out.push({ x, z, y: heightAt(x, z).h }); }
  }
  let total = 0; for (let i = 0; i < out.length; i++) { const a = out[i], b = out[(i + 1) % out.length]; a.len = Math.hypot(b.x - a.x, b.z - a.z); total += a.len; }
  return { pts: out, total };
}
function loopPos(path, s) {
  let d = ((s % path.total) + path.total) % path.total;
  for (let i = 0; i < path.pts.length; i++) { const p = path.pts[i]; if (d <= p.len || p.len === 0) { const q = path.pts[(i + 1) % path.pts.length], t = p.len ? d / p.len : 0; return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t, dx: q.x - p.x, dz: q.z - p.z }; } d -= p.len; }
  const p = path.pts[0]; return { x: p.x, y: p.y, z: p.z, dx: 1, dz: 0 };
}

// ---------------------------------------------------------------- district build (called from OnFoot.build; returns info or null, never throws out)
export function buildDistrict(foot, world, o) {
  try { return buildInner(foot, world, o); } catch (e) { console.warn('citywalk district failed', e); return null; }
}
function buildInner(foot, world, o) {
  if (!world || !world.geo || !world.terrain || !o.apt || !o.apt.featured || !foot.walk || !foot.parts || !foot.parts.term) return null;
  const terrain = world.terrain, geo = world.geo, term = foot.parts.term;
  const idn = identityFor(o.apt);
  // ---- 1. the core: nearest qualifying skyline blob to this airport
  const aptC = { x: o.b.x + (o.b.geom?.cx || 0), z: o.b.z + (o.b.geom?.cz || 0) };
  let core = null, bestD = 1e12;
  for (const c of (terrain.masks?.near?.cities || [])) {
    if (!skylineStyle(c)) continue;
    const x = geo.x(c.lon), z = geo.z(c.lat), d = Math.hypot(x - aptC.x, z - aptC.z);
    if (d < bestD) { bestD = d; core = { x, z, rB: c.r * 1000, h: c.h, ref: c }; }
  }
  if (!core) return null;
  // ---- 2. the centre: the land-majority block nearest the core (a downtown on a
  // river mouth must not centre the district in the river)
  const [cgu, cgv] = toGrid(core.x, core.z), bi0 = Math.floor(cgu / B), bj0 = Math.floor(cgv / B);
  let best = null;
  for (let i = bi0 - 6; i <= bi0 + 6; i++) for (let j = bj0 - 6; j <= bj0 + 6; j++) {
    const info = blockInfo(i, j), d = Math.hypot(info.x - core.x, info.z - core.z); if (d > 700) continue;
    let land = 0, tot = 0;
    for (let dx = -300; dx <= 300; dx += 60) for (let dz = -300; dz <= 300; dz += 60) { const t = terrain.heightAt(info.x + dx, info.z + dz); tot++; if (!t.water) land++; }
    const lf = land / tot;
    if (!best || lf > best.landFrac + 0.001 || (Math.abs(lf - best.landFrac) <= 0.001 && d < best.dCore)) best = { bi: i, bj: j, x: info.x, z: info.z, dCore: d, landFrac: lf };
  }
  if (!best || best.landFrac < 0.55) return null;
  const C = { x: best.x, z: best.z, bi: best.bi, bj: best.bj };
  const groundAt = (x, z) => terrain.heightAt(x, z);
  { const t = groundAt(C.x, C.z); C.groundY = t.water ? terrain.heightAt(C.x + 60, C.z).h : t.h; }
  // ---- 2b. real landmarks (Tampa this pass): world spots from the sourced
  // lat/lon table; kept out to R_DIST + 280 so the whole real cluster stands
  // (Truist sits ~590 m from the picked centre). Generic generation avoids
  // their footprints through blockedAt below.
  const regionId = regionIdOf(core.ref) || '';
  const LM = [];
  if (regionId === 'tampa') for (const m of TAMPA_LM) {
    const x = geo.x(m.lon), z = geo.z(m.lat);
    if (Math.hypot(x - C.x, z - C.z) > R_DIST + 280) continue;
    LM.push({ ...m, x, z, r: m.cyl || 0.5 * Math.hypot(m.w, m.d) });
  }
  // ---- 3. existing far-ring buildings near the district (avoid + collide)
  const existing = [];
  if (world.cityGroup) for (const m of world.cityGroup.children) {
    if (!m.isInstancedMesh || !m.geometry.getAttribute('aStyle')) continue;
    const a = m.instanceMatrix.array;
    for (let i = 0; i < m.count; i++) {
      const x = a[i * 16 + 12], z = a[i * 16 + 14]; if (Math.hypot(x - C.x, z - C.z) > R_DIST + 130) continue;
      const sx = Math.hypot(a[i * 16], a[i * 16 + 1], a[i * 16 + 2]), sz = Math.hypot(a[i * 16 + 8], a[i * 16 + 9], a[i * 16 + 10]);
      existing.push({ x, z, r: Math.max(sx, sz) / 2, ux: sx ? a[i * 16] / sx : 1, uz: sx ? a[i * 16 + 2] / sx : 0, hl: sx / 2, hw: sz / 2 });
    }
  }
  // ---- 3b. far-ring towers straddling a district street: the skyline grid is
  // not the street grid, so some ring towers land across a road — their walk
  // blocks then seal the street shut (the resumption gate's loop walk stalled
  // after 24.8 m against one at the centre block). Retire those instances for
  // this session only: zero their matrices in the city kits and drop them from
  // `existing`. Same spirit as the hood-tile retirement in step 11 — streaming
  // rebuilds them on the next flight as usual.
  let retiredRing = 0, retiredFarLM = 0;
  if (world.cityGroup) {
    const dead = new Set();
    if (existing.length) {
      const groups = new Map(); // one far-ring tower = several stacked instances at one x/z
      for (const e of existing) { const k = Math.round(e.x) + ':' + Math.round(e.z); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
      for (const [k, es] of groups) {
        const e0 = es[0], rMax = Math.max(...es.map(e => e.r));
        if (Math.hypot(e0.x - C.x, e0.z - C.z) > R_DIST) continue;
        const [gu2, gv2] = toGrid(e0.x, e0.z);
        const du = Math.abs(gu2 - Math.round(gu2 / B) * B), dv = Math.abs(gv2 - Math.round(gv2 / B) * B);
        if (du < rMax + RW || dv < rMax + RW) { dead.add(k); retiredRing++; }
      }
    }
    // [Far-ring landmarks] the ring now builds this city's real towers
    // (wld-hood genSkylineLandmarks) at the very coordinates this district
    // builds its own detailed landmarks from — left standing, the two would
    // coincide exactly and z-fight. Retire the ring's copies for the session,
    // same treatment as the street-straddlers (streaming rebuilds them on the
    // next flight). The zeroing pass below walks every instanced city kit by
    // position, so the ring's stacked tiers, hip crown and cylinder instance
    // at a landmark's coordinates are all retired together.
    for (const m of LM) { const k = Math.round(m.x) + ':' + Math.round(m.z); if (!dead.has(k)) { dead.add(k); retiredFarLM++; } }
    if (dead.size) {
      for (const m of world.cityGroup.children) {
        if (!m.isInstancedMesh) continue;
        const a = m.instanceMatrix.array; let dirty = false;
        for (let i = 0; i < m.count; i++) {
          const x = a[i * 16 + 12], z = a[i * 16 + 14];
          if (dead.has(Math.round(x) + ':' + Math.round(z))) { a[i * 16] = a[i * 16 + 1] = a[i * 16 + 2] = a[i * 16 + 4] = a[i * 16 + 5] = a[i * 16 + 6] = a[i * 16 + 8] = a[i * 16 + 9] = a[i * 16 + 10] = 0; dirty = true; }
        }
        if (dirty) m.instanceMatrix.needsUpdate = true;
      }
      for (let i = existing.length - 1; i >= 0; i--) if (dead.has(Math.round(existing[i].x) + ':' + Math.round(existing[i].z))) existing.splice(i, 1);
    }
  }
  const blockedAt = (x, z, mgn) => { for (const e of existing) { const dx = x - e.x, dz = z - e.z, rr = e.r + mgn; if (dx * dx + dz * dz < rr * rr) return true; } for (const e of LM) { const dx = x - e.x, dz = z - e.z, rr = e.r + mgn; if (dx * dx + dz * dz < rr * rr) return true; } return false; };
  const ctx = { heightAt: (x, z) => terrain.heightAt(x, z), blocked: (x, z) => blockedAt(x, z, 9) };
  // ---- 4. generate the blocks into fresh kit lists
  const L = lists(), gridYaw = Math.atan2(HOOD.s, HOOD.c);
  const lampHeads = []; // world positions of lamp heads, for the lit-glow pass below
  const blocksIn = [];
  for (let i = C.bi - 4; i <= C.bi + 4; i++) for (let j = C.bj - 4; j <= C.bj + 4; j++) {
    const info = blockInfo(i, j); if (Math.hypot(info.x - C.x, info.z - C.z) > R_DIST + 40) continue;
    blocksIn.push({ i, j, info });
    if (info.park) parkDress(i, j, info, L, ctx, idn, lampHeads);
    else if (info.cls >= 4) genTall(i, j, info, ctx, L);
    else if (info.cls >= 2) genLowRise(i, j, info, ctx, L);
    else parkDress(i, j, info, L, ctx, idn, lampHeads);
  }
  streetFurniture(L, C, ctx, idn, blockedAt, groundAt, lampHeads);
  // ---- 4b. landmark bodies into the same kit lists — they inherit collision
  // blocks (step 9) and ground-floor frontage (step 7) from the L.body passes
  const lmCyl = [];
  if (LM.length) {
    const gridYaw2 = Math.atan2(HOOD.s, HOOD.c);
    const q0 = new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), gridYaw2);
    const q45 = new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), gridYaw2 + Math.PI / 4);
    const pushB = (x, y, z, w, h, d, col, st, q) => { L.body.push(new THREE.Matrix4().compose(V3(x, y, z), q || q0, V3(w, h, d)), new THREE.Color(col[0], col[1], col[2]), st); };
    const pushFlat = (x, y, z, w, d) => { L.flat.push(new THREE.Matrix4().compose(V3(x, y, z), q0, V3(w, 0.8, d)), new THREE.Color(0.45, 0.45, 0.46), 0); };
    for (const m of LM) {
      const gt = groundAt(m.x, m.z); if (gt.water) continue;
      const y = gt.h - 0.5;
      if (m.cyl) { // Rivergate: the can itself is a custom mesh (below); add its low cube annex as a kit body
        lmCyl.push({ x: m.x, z: m.z, y: gt.h, h: m.h, r: m.cyl });
        const ax = m.x - m.cyl - 15, az = m.z + 8;
        if (!groundAt(ax, az).water) pushB(ax, groundAt(ax, az).h - 0.5, az, 26, 9, 26, [0.78, 0.72, 0.60], 3);
        continue;
      }
      if (m.tiers) {
        const h1 = m.h * 0.55, hTop = m.crown ? m.h - 11 : m.h * 0.85;
        pushB(m.x, y, m.z, m.w, h1, m.d, m.col, m.st);
        pushB(m.x, y + h1, m.z, m.w * 0.8, hTop - h1, m.d * 0.8, m.col, m.st);
        if (m.pyramid) { pushB(m.x, y + hTop, m.z, m.w * 0.62, m.h * 0.93 - hTop, m.d * 0.62, m.col, m.st, q45); pushB(m.x, y + m.h * 0.93, m.z, m.w * 0.4, m.h * 0.07, m.d * 0.4, m.col, m.st, q45); pushFlat(m.x, y + m.h, m.z, m.w * 0.42, m.d * 0.42); }
        else if (m.crown) { L.hip.push(new THREE.Matrix4().compose(V3(m.x, y + hTop, m.z), q0, V3(m.w * 0.66, 11, m.d * 0.66)), new THREE.Color(0.15, 0.30, 0.22), 0); }
        else { pushB(m.x, y + hTop, m.z, m.w * 0.62, m.h - hTop, m.d * 0.62, m.col, m.st); pushFlat(m.x, y + m.h, m.z, m.w * 0.64, m.d * 0.64); }
      } else { pushB(m.x, y, m.z, m.w, m.h, m.d, m.col, m.st); pushFlat(m.x, y + m.h, m.z, m.w + 0.4, m.d + 0.4); }
    }
  }
  // ---- 5. the shuttle stop: nearest street corner to the centre
  const [gu, gv] = toGrid(C.x, C.z), kS = Math.round(gu / B), mS = Math.round(gv / B);
  const [stopU, stopV] = [kS * B + RW + SW - 0.6, mS * B + RW + SW - 0.6];
  const [stopX, stopZ] = toLocal(stopU, stopV);
  const stopY = groundAt(stopX, stopZ).h;
  const cityStop = V3(stopX, stopY, stopZ), cityYaw = yawFacing(C.x - stopX, C.z - stopZ);
  // a parked shuttle at the stop (a still car instance by the kerb)
  { const [px, pz] = toLocal(stopU - 4.5, stopV - RW - 0.4); const t = groundAt(px, pz); if (!t.water) L.car.push(new THREE.Matrix4().compose(V3(px, t.h - 0.05, pz), new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), gridYaw), V3(1.15, 1.1, 1.3)), new THREE.Color(0xe8e8e8), 0); }
  // ---- 6. fill the kits (own geometries — disposed with the session)
  const group = new THREE.Group(); group.name = 'citywalk';
  const kits = makeKits(group, 6000, HOOD.S.roofKind), counts = {};
  for (const name of KIT_NAMES) { counts[name] = kits[name].fill([L[name]]); const mesh = kits[name].mesh; if (mesh.count) { try { mesh.computeBoundingSphere(); } catch (e) { } mesh.frustumCulled = true; } }
  // the Rivergate cylinder(s): one custom mesh each — a kit box cannot be a can
  for (const m of lmCyl) {
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(m.r, m.r, m.h, 28), new THREE.MeshStandardMaterial({ map: rivergateTexture(THREE), roughness: 0.9 }));
    cyl.position.set(m.x, m.y + m.h / 2, m.z); group.add(cyl);
  }
  counts.landmarks = LM.length; counts.retiredRing = retiredRing; counts.retiredFarLM = retiredFarLM;
  // ---- 7. ground-floor dressing: shopfront strips + canopies + planters on
  // every district body (the air-view kits leave a blank plinth band at street
  // level — glass towers grow no windows below 4 m), plus lit lamp heads
  const dress = addFrontage(group, L, idn, blockedAt, groundAt);
  addLampGlow(group, lampHeads);
  counts.frontage = dress.frontage; counts.canopies = dress.canopies; counts.planters = dress.planters; counts.lampHeads = lampHeads.length;
  // ---- 8. signs: downtown board at the stop, shuttle board in the hall
  const cityName = CITY_NAMES[regionIdOf(core.ref) || ''] || (o.apt.city || o.apt.name || 'the city').toString();
  const toCentre = V3(C.x - stopX, 0, C.z - stopZ).normalize();
  const signCity = makeSign('DOWNTOWN ' + cityName.toUpperCase(), 'City shuttle · ' + o.apt.icao + ' terminal', idn, toCentre);
  signCity.position.set(stopX, stopY, stopZ).addScaledVector(toCentre, 1.6); group.add(signCity);
  const termStop = term.world(-20, term.F, term.D * 0.92);
  const termYawPt = term.world(0, term.F, term.D * 0.5);
  const signBack = term.world(-22.4, term.F, term.D * 0.92);
  const signTerm = makeSign('CITY SHUTTLE', 'Downtown ' + cityName + ' · every 15 min', idn, V3(termStop.x - signBack.x, 0, termStop.z - signBack.z).normalize());
  signTerm.position.copy(signBack); signTerm.position.y = termStop.y; group.add(signTerm);
  foot.scene.add(group); foot.cityGroup = group;
  // ---- 9. walk zones (streets on shared node heights, parks) + building blocks
  const wm = foot.walk;
  const kMin = Math.floor((gu - R_DIST) / B) - 1, kMax = Math.ceil((gu + R_DIST) / B) + 1, mMin = Math.floor((gv - R_DIST) / B) - 1, mMax = Math.ceil((gv + R_DIST) / B) + 1;
  const nodeH = new Map();
  const nodeY = (k, m) => { const key = k + ',' + m; if (!nodeH.has(key)) { const [x, z] = toLocal(k * B, m * B); const t = groundAt(x, z); nodeH.set(key, t.water ? C.groundY : t.h); } return nodeH.get(key); };
  let zones = 0;
  const uAxis = V3(HOOD.c, 0, -HOOD.s), vAxis = V3(HOOD.s, 0, HOOD.c);
  for (let k = kMin; k <= kMax; k++) for (let m = mMin; m < mMax; m++) { // streets along V at U = k·B
    const [x, z] = toLocal(k * B, (m + 0.5) * B); if (Math.hypot(x - C.x, z - C.z) > R_DIST + 30) continue;
    wm.rect(V3(x, 0, z), vAxis, B / 2 + 7, ZONE_HW, nodeY(k, m), nodeY(k, m + 1), 'city'); zones++;
  }
  for (let m = mMin; m <= mMax; m++) for (let k = kMin; k < kMax; k++) { // streets along U at V = m·B
    const [x, z] = toLocal((k + 0.5) * B, m * B); if (Math.hypot(x - C.x, z - C.z) > R_DIST + 30) continue;
    wm.rect(V3(x, 0, z), uAxis, B / 2 + 7, ZONE_HW, nodeY(k, m), nodeY(k + 1, m), 'city'); zones++;
  }
  for (const b of blocksIn) if (b.info.park || b.info.cls <= 1) { const t = groundAt(b.info.x, b.info.z); if (!t.water) { wm.rect(V3(b.info.x, 0, b.info.z), uAxis, B / 2 - 5, B / 2 - 5, t.h, t.h, 'city'); zones++; } }
  let blocks = 0;
  const addBlock = (x, z, ux, uz, hl, hw) => { wm.block(V3(x, 0, z), V3(ux, 0, uz), hl + 0.35, hw + 0.35); blocks++; };
  for (const e of existing) if (Math.hypot(e.x - C.x, e.z - C.z) <= R_DIST + 30) addBlock(e.x, e.z, e.ux, e.uz, e.hl, e.hw);
  { const a = L.body.m; for (let i = 0; i < L.body.n; i++) { const x = a[i * 16 + 12], z = a[i * 16 + 14]; const sx = Math.hypot(a[i * 16], a[i * 16 + 1], a[i * 16 + 2]), sz = Math.hypot(a[i * 16 + 8], a[i * 16 + 9], a[i * 16 + 10]); addBlock(x, z, sx ? a[i * 16] / sx : 1, sx ? a[i * 16 + 2] / sx : 0, sx / 2, sz / 2); } }
  for (const m of lmCyl) addBlock(m.x, m.z, 1, 0, m.r, m.r);
  // ---- 10. street life: pedestrians on sidewalk loops, cars on street loops
  const peds = [], cars = [];
  const insetP = B / 2 - RW - SW / 2;
  // a block earns pedestrians only if its whole sidewalk ring is really walkable —
  // sampled against the finished walk map (zones minus every building block)
  const ringClear = (cu, cv) => {
    const per = 2 * (2 * insetP) * 2, steps = Math.ceil(per / 8);
    for (let s2 = 0; s2 < steps; s2++) {
      const d = s2 / steps * per; let u, v;
      if (d < 2 * insetP) { u = cu - insetP + d; v = cv - insetP; } else if (d < 4 * insetP) { u = cu + insetP; v = cv - insetP + (d - 2 * insetP); }
      else if (d < 6 * insetP) { u = cu + insetP - (d - 4 * insetP); v = cv + insetP; } else { u = cu - insetP; v = cv + insetP - (d - 6 * insetP); }
      const [x, z] = toLocal(u, v), t = groundAt(x, z);
      if (t.water || !wm.floorAt(x, z, t.h)) return false;
    }
    return true;
  };
  const pedBlocks = blocksIn.filter(b => !b.info.park).sort((a, b) => Math.hypot(a.info.x - C.x, a.info.z - C.z) - Math.hypot(b.info.x - C.x, b.info.z - C.z));
  for (const b of pedBlocks) {
    if (peds.length >= 8) break;
    const [cu, cv] = [b.i * B + B / 2, b.j * B + B / 2];
    if (!ringClear(cu, cv)) continue;
    const corners = [[cu - insetP, cv - insetP], [cu + insetP, cv - insetP], [cu + insetP, cv + insetP], [cu - insetP, cv + insetP]].map(([u, v]) => toLocal(u, v));
    for (let n = 0; n < 2 && peds.length < 8; n++) { const p = makePed(peds.length); p.path = loopPath(corners, groundAt); p.s = (peds.length * 0.31 + n * 0.5) * p.path.total; p.g.position.set(corners[0][0], groundAt(corners[0][0], corners[0][1]).h, corners[0][1]); group.add(p.g); peds.push(p); }
  }
  const carCols = (idn.cars && idn.cars.length ? idn.cars : [0xe8e8e8, 0x1a1a1a, 0x8c949c, 0x7a1d1d]);
  const leftTraffic = /tokyo|london/.test(regionIdOf(core.ref) || '');
  for (let n = 0; n < 5; n++) {
    const bi2 = C.bi - 1 + (n % 2), bj2 = C.bj - 1 + ((n / 2) | 0) % 2;
    const [cu, cv] = [bi2 * B + B / 2, bj2 * B + B / 2], off = (leftTraffic ? -1 : 1) * 2.1;
    const corners = [[cu - B / 2 - off, cv - B / 2 + off], [cu + B / 2 - off, cv - B / 2 - off], [cu + B / 2 + off, cv + B / 2 - off], [cu - B / 2 + off, cv + B / 2 + off]].map(([u, v]) => toLocal(u, v));
    if (corners.some(([x, z]) => groundAt(x, z).water)) continue;
    const car = makeCar(carCols[n % carCols.length]); car.path = loopPath(corners, groundAt); car.s = n * 0.21 * car.path.total; car.speed = 4.6 + (n % 3) * 0.7; group.add(car.g); cars.push(car);
  }
  // ---- 11. retire any near hood tiles over the district (they would double the
  // low-rise blocks); they re-stream on the next flight as usual
  try {
    const hood = world.hood;
    if (hood && hood.tiles && hood.kits) { let dirty = false;
      for (const key of [...hood.tiles.keys()]) { const [ti, tj] = key.split(',').map(Number); const info = blockInfo(ti * 6 + 3, tj * 6 + 3); if (Math.hypot(info.x - C.x, info.z - C.z) < R_DIST + 700) { hood.tiles.delete(key); dirty = true; } }
      if (dirty) { hood.dirty = true; hood.update(world.camera.position, 0); }
    }
  } catch (e) { /* tiles are scenery; a failure here never touches the district */ }
  return {
    icao: o.apt.icao, cityName, coreDistKm: +(bestD / 1000).toFixed(2), landFrac: +best.landFrac.toFixed(2),
    centre: V3(C.x, C.groundY, C.z), counts: { ...counts, zones, blocks, existing: existing.length },
    termStop: termStop.clone(), termYaw: yawFacing(termYawPt.x - termStop.x, termYawPt.z - termStop.z),
    cityStop, cityYaw, peds, cars, group,
  };
}
// park / open blocks: a ring of the airport's own trees, lamps at the corners, planters
function parkDress(bi, bj, info, L, ctx, idn, lampHeads) {
  const kind = idn.veg === 'palm' ? 'palm' : idn.veg === 'pine' ? 'conifer' : 'tree';
  const gridYaw = Math.atan2(HOOD.s, HOOD.c), cu = bi * B + B / 2, cv = bj * B + B / 2, ins = B / 2 - 13;
  const spots = [];
  for (let k = 0; k < 3; k++) { const t = -ins + k * ins; spots.push([cu + t, cv - ins], [cu + ins, cv + t], [cu - t, cv + ins], [cu - ins, cv - t]); }
  spots.forEach(([u, v], k) => {
    const [x, z] = toLocal(u, v); if (ctx.blocked(x, z)) return; const t = ctx.heightAt(x, z); if (t.water) return;
    const sc = 8.5 + ((k * 37 + bi * 7 + bj * 13) % 10) * 0.14;
    L[kind].push(new THREE.Matrix4().compose(V3(x, t.h - 0.2, z), new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), k * 1.7 + bi), V3(sc, sc * 1.08, sc)), new THREE.Color().setRGB(0.3, 0.42, 0.2), 0);
  });
  for (const [du, dv] of [[-ins, -ins], [ins, ins]]) { const [x, z] = toLocal(cu + du, cv + dv); const t = ctx.heightAt(x, z); if (!t.water && !ctx.blocked(x, z)) { L.lamp.push(new THREE.Matrix4().compose(V3(x, t.h - 0.2, z), new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), gridYaw), V3(1, 1, 1)), new THREE.Color(0xffffff), 0); if (lampHeads) lampHeads.push([x + 2.0 * Math.sin(gridYaw), t.h - 0.2 + 7.45, z + 2.0 * Math.cos(gridYaw)]); } }
}
// lamps + sidewalk trees along every district street, alternating sides
function streetFurniture(L, C, ctx, idn, blockedAt, groundAt, lampHeads) {
  const kind = idn.veg === 'palm' ? 'palm' : idn.veg === 'pine' ? 'conifer' : 'tree';
  const gridYaw = Math.atan2(HOOD.s, HOOD.c);
  const [gu, gv] = toGrid(C.x, C.z);
  const kMin = Math.floor((gu - R_DIST) / B), kMax = Math.ceil((gu + R_DIST) / B), mMin = Math.floor((gv - R_DIST) / B), mMax = Math.ceil((gv + R_DIST) / B);
  const runs = [];
  for (let k = kMin; k <= kMax; k++) runs.push({ fixed: k * B, along: 'v' });
  for (let m = mMin; m <= mMax; m++) runs.push({ fixed: m * B, along: 'u' });
  for (const run of runs) {
    let n = 0;
    for (let t = -R_DIST + 18; t < R_DIST - 8; t += 36, n++) {
      const side = n % 2 ? 1 : -1, off = side * (RW + 1.05);
      const [u, v] = run.along === 'v' ? [run.fixed + off, gv + t] : [gu + t, run.fixed + off];
      const [x, z] = toLocal(u, v); if (Math.hypot(x - C.x, z - C.z) > R_DIST + 10) continue;
      const g = groundAt(x, z); if (g.water || blockedAt(x, z, 3)) continue;
      const yaw = run.along === 'v' ? gridYaw + (side > 0 ? Math.PI : 0) : gridYaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
      if (n % 3 === 2) { const sc = 8 + ((n * 7) % 10) * 0.12; L[kind].push(new THREE.Matrix4().compose(V3(x, g.h - 0.2, z), new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), n * 1.3), V3(sc, sc * 1.1, sc)), new THREE.Color().setRGB(0.3, 0.42, 0.2), 0); }
      else { L.lamp.push(new THREE.Matrix4().compose(V3(x, g.h - 0.2, z), new THREE.Quaternion().setFromAxisAngle(V3(0, 1, 0), yaw), V3(1, 1, 1)), new THREE.Color(0xffffff), 0); if (lampHeads) lampHeads.push([x + 2.0 * Math.sin(yaw), g.h - 0.2 + 7.45, z + 2.0 * Math.cos(yaw)]); }
    }
  }
}
// Ground-floor dressing for every district body: the hood kits were designed
// for the air — glass towers grow no windows below 4 m, apartments none below
// 3 m — so at street level every block sat on a blank plinth. Here each body
// (except houses, warehouses and garages, whose shaders already draw doors)
// gets, on its street-facing side: a shopfront strip (canvas texture: fascia
// sign band in the airport's identity colours over lit glass panes and a door,
// emissive so the glass glows warm after dark), a canopy slab over it, and a
// planter at each end. Three instanced meshes total; no per-frame cost.
function shopfrontTexture(idn) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
  const cx = cv.getContext('2d');
  const bg = idn.signBg || '#31517d', fg = idn.signFg || '#f3f4f5';
  // fascia band (top ~26%): identity colour + pale sign boards
  cx.fillStyle = bg; cx.fillRect(0, 0, 512, 34);
  cx.globalAlpha = 0.55; cx.fillStyle = fg;
  for (const x of [26, 196, 366]) cx.fillRect(x, 8, 118, 17);
  cx.globalAlpha = 1; cx.fillStyle = 'rgba(255,235,200,0.9)'; cx.fillRect(0, 32, 512, 2);
  // glass (below the fascia): dark panes, mullions, a few warm-lit interiors
  const gr = cx.createLinearGradient(0, 34, 0, 128); gr.addColorStop(0, '#2c3841'); gr.addColorStop(1, '#141a1f');
  cx.fillStyle = gr; cx.fillRect(0, 34, 512, 94);
  cx.fillStyle = 'rgba(255,176,92,0.22)';
  for (const x of [52, 190, 398]) cx.fillRect(x, 40, 62, 82);
  cx.fillStyle = 'rgba(190,220,255,0.10)';
  for (const x of [0, 138, 276, 460]) cx.fillRect(x, 40, 40, 82);
  cx.fillStyle = 'rgba(0,0,0,0.55)';
  for (let x = 0; x <= 512; x += 58) cx.fillRect(x, 34, 4, 94);
  cx.fillRect(0, 92, 512, 3); cx.fillRect(0, 118, 512, 10);
  // [Proportions fix — Nov 30] the door at TRUE size. The strip is 4.4 m tall
  // and (after the addFrontage fix) stands on the ground, so canvas y 67..128
  // is a 61 px = 2.10 m door standing on the bottom edge; strips are segmented
  // to <=6.5 m in addFrontage so this 96 px double door lands 0.75–1.22 m wide.
  // (The halted build drew it 90 px = 3.09 m tall, sunk 0.5 m under the walk.)
  cx.fillStyle = 'rgba(8,10,12,0.75)'; cx.fillRect(300, 67, 96, 61);
  cx.fillStyle = 'rgba(170,205,220,0.55)'; cx.fillRect(306, 73, 40, 49); cx.fillRect(350, 73, 40, 49);
  cx.fillStyle = 'rgba(230,230,220,0.8)'; cx.fillRect(342, 96, 3, 16); cx.fillRect(351, 96, 3, 16);
  const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
  return tex;
}
function addFrontage(group, L, idn, blockedAt, groundAt) {
  const none = { frontage: 0, canopies: 0, planters: 0 };
  try {
    const a = L.body.m, s = L.body.s;
    const strips = [], canopies = [], planters = [];
    for (let i = 0; i < L.body.n; i++) {
      const st = s[i]; if (st === 0 || st === 4 || st === 6) continue; // houses / warehouses / garages dress themselves
      const px = a[i * 16 + 12], pz = a[i * 16 + 14];
      const sx = Math.hypot(a[i * 16], a[i * 16 + 1], a[i * 16 + 2]), sy = Math.hypot(a[i * 16 + 4], a[i * 16 + 5], a[i * 16 + 6]), sz = Math.hypot(a[i * 16 + 8], a[i * 16 + 9], a[i * 16 + 10]);
      if (sy < 4.6) continue;
      const [u, v] = toGrid(px, pz), fu = ((u % B) + B) % B, fv = ((v % B) + B) % B;
      const edges = [{ d: fu, dir: [-1, 0], len: sz }, { d: B - fu, dir: [1, 0], len: sz }, { d: fv, dir: [0, -1], len: sx }, { d: B - fv, dir: [0, 1], len: sx }].sort((p, q) => p.d - q.d);
      // [Proportions fix — Nov 30] three changes, all measured against the
      // 1.80 m captain: (1) strips/canopies/planters stand on the GROUND at the
      // wall face, not on the instance base — tall bodies sink 0.5 m, which had
      // buried the door's bottom half-metre and all but 2 cm of the planters;
      // (2) a corner building dresses BOTH street faces (the halted build did
      // only the nearest, leaving most street walls on the blank plinth);
      // (3) runs split into <=6.5 m shopfronts so the painted door keeps a
      // real 0.75–1.22 m width instead of stretching with the wall (0.38–1.69 m).
      const faces = [edges[0]]; if (edges[1] && edges[1].d - edges[0].d <= 14) faces.push(edges[1]);
      for (const e of faces) {
        const half = (e.dir[0] !== 0 ? sx : sz) / 2;
        const [cx2, cz2] = toLocal(u + e.dir[0] * (half + 1.0), v + e.dir[1] * (half + 1.0));
        if (blockedAt(cx2, cz2, 1.5) || groundAt(cx2, cz2).water) continue;
        const len = Math.min(Math.max(e.len, 4), 18);
        // world basis: x along the face, z = outward normal, y up (right-handed)
        const out = V3(HOOD.c * e.dir[0] + HOOD.s * e.dir[1], 0, -HOOD.s * e.dir[0] + HOOD.c * e.dir[1]).normalize();
        const face = V3(out.z, 0, -out.x); // along the wall; face × up = out, so the basis stays right-handed
        const basis = new THREE.Matrix4().makeBasis(face, V3(0, 1, 0), out);
        const q = new THREE.Quaternion().setFromRotationMatrix(basis);
        const fx = px + out.x * half, fz = pz + out.z * half; // a point on the wall face
        const gy = groundAt(fx + out.x * 0.4, fz + out.z * 0.4).h; // sidewalk height at this face
        const nSeg = Math.max(1, Math.round(len / 6)), seg = len / nSeg;
        for (let si = 0; si < nSeg; si++) {
          const off = -len / 2 + seg * (si + 0.5);
          strips.push({ x: fx + out.x * 0.21 + face.x * off, y: gy, z: fz + out.z * 0.21 + face.z * off, q, len: seg });
          canopies.push({ x: fx + out.x * 0.95 + face.x * off, y: gy + 3.18, z: fz + out.z * 0.95 + face.z * off, q, len: seg });
        }
        if (len >= 7) for (const sgn of [-1, 1]) {
          const ox = (len / 2 - 1.15) * sgn;
          planters.push({ x: fx + out.x * 0.68 + face.x * ox, y: gy, z: fz + out.z * 0.68 + face.z * ox, q });
        }
      }
    }
    if (!strips.length) return none;
    const M = new THREE.Matrix4();
    const tex = shopfrontTexture(idn);
    const stripIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.15, emissive: 0xffa050, emissiveMap: tex, emissiveIntensity: 0.5 }), strips.length);
    strips.forEach((c, i) => { M.compose(V3(c.x, c.y, c.z), c.q, V3(c.len, 4.4, 0.38)); stripIM.setMatrixAt(i, M); });
    const canIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.14, 1.9),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(idn.signBg || '#31517d'), roughness: 0.7 }), canopies.length);
    canopies.forEach((c, i) => { M.compose(V3(c.x, c.y, c.z), c.q, V3(c.len, 1, 1)); canIM.setMatrixAt(i, M); });
    stripIM.frustumCulled = canIM.frustumCulled = false;
    group.add(stripIM, canIM);
    let nP = 0;
    if (planters.length) {
      const baseIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
        new THREE.MeshStandardMaterial({ color: 0x3c4147, roughness: 0.9 }), planters.length);
      const topIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
        new THREE.MeshStandardMaterial({ color: 0x39543a, roughness: 0.95 }), planters.length);
      planters.forEach((c, i) => { M.compose(V3(c.x, c.y, c.z), c.q, V3(1.7, 0.52, 0.55)); baseIM.setMatrixAt(i, M); M.compose(V3(c.x, c.y + 0.5, c.z), c.q, V3(1.55, 0.36, 0.42)); topIM.setMatrixAt(i, M); });
      baseIM.frustumCulled = topIM.frustumCulled = false;
      group.add(baseIM, topIM); nP = planters.length;
    }
    return { frontage: strips.length, canopies: canopies.length, planters: nP };
  } catch (e) { /* frontage is dressing */ return none; }
}
// lit lamp heads: the kit's lamp arm is bare geometry, so a small always-bright
// bulb at each head makes the streetlights read as LIT after dark (and as glass
// by day). One instanced mesh, no lights, no per-frame cost.
function addLampGlow(group, heads) {
  try {
    if (!heads || !heads.length) return;
    const im = new THREE.InstancedMesh(new THREE.SphereGeometry(0.17, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffc37a }), heads.length);
    const M = new THREE.Matrix4();
    heads.forEach((h, i) => { M.makeTranslation(h[0], h[1], h[2]); im.setMatrixAt(i, M); });
    im.instanceMatrix.needsUpdate = true; im.frustumCulled = false;
    group.add(im);
  } catch (e) { /* lamp glow is dressing */ }
}

// ---------------------------------------------------------------- session state (walkaround idiom)
const S = { armed: false, foot: null, parts: null, info: null, fade: null, nearStop: null, toast: null };
let fadeEl = null;
function fadeDiv() {
  if (fadeEl) return fadeEl;
  try { fadeEl = document.createElement('div'); fadeEl.id = 'cityFade'; fadeEl.style.cssText = 'position:fixed;inset:0;background:#04060a;opacity:0;pointer-events:none;transition:none;z-index:80'; document.body.appendChild(fadeEl); } catch (e) { fadeEl = null; }
  return fadeEl;
}
export function reset() {
  if (S.foot) S.foot.cityPrompt = null;
  S.armed = false; S.foot = null; S.parts = null; S.info = null; S.fade = null; S.nearStop = null;
  const el = fadeDiv(); if (el) el.style.opacity = '0';
}
// Arm the shuttle for an on-foot session whose build produced a district.
// Called from enterFoot (dep + arr); a session without a district arms nothing.
export function arm(foot) {
  if (!foot || !foot.parts) return false;
  if (S.armed && S.foot === foot && S.parts === foot.parts) return true;
  reset();
  if (!foot.cityInfo) return false;
  S.armed = true; S.foot = foot; S.parts = foot.parts; S.info = foot.cityInfo;
  return true;
}
const nearPt = (p, q, r) => Math.hypot(p.x - q.x, p.z - q.z) < r && Math.abs(p.y - q.y) < 2.6;
function teleport(foot, toCity) {
  const info = S.info, dest = toCity ? { p: info.cityStop, yaw: info.cityYaw } : { p: info.termStop, yaw: info.termYaw };
  foot.pos.copy(dest.p); foot.floorY = dest.p.y; foot.yaw = foot.bodyYaw = dest.yaw; foot.vel.set(0, 0, 0); foot.auto = null; foot.camE = 9;
  if (S.toast) S.toast(toCity ? '🚌 Downtown ' + info.cityName + ' — wander as long as you like, Captain. The shuttle back leaves from this corner.' : '🚌 ' + info.icao + ' — welcome back, Captain.', 4600);
}
// E pressed on foot at a shuttle stop: ride. True = the press was used.
export function tryRide(foot) {
  if (!S.armed || S.foot !== foot || !S.info) return false;
  if (S.fade) return true; // a ride is already rolling — swallow the press
  if (nearPt(foot.pos, S.info.termStop, STOP_R)) { S.fade = { t: 0, toCity: true, swapped: false }; return true; }
  if (nearPt(foot.pos, S.info.cityStop, STOP_R)) { S.fade = { t: 0, toCity: false, swapped: false }; return true; }
  return false;
}
// Called from the main loop (same slot as Walkaround.frame). env: { foot, onFoot, toast }
export function frame(dt, env) {
  if (!env) return;
  if (env.toast) S.toast = env.toast;
  const foot = env.foot;
  if (!S.armed || !foot || S.foot !== foot || foot.parts !== S.parts || !S.info) { if (foot && foot.cityPrompt) foot.cityPrompt = null; return; }
  const info = S.info;
  if (S.fade) {
    const F = S.fade; F.t += dt;
    if (!F.swapped && F.t >= 0.3) { teleport(foot, F.toCity); F.swapped = true; }
    const el = fadeDiv(); if (el) el.style.opacity = String(F.t < 0.3 ? Math.min(1, F.t / 0.3) : Math.max(0, 1 - (F.t - 0.3) / 0.35));
    if (F.t >= 0.7) { S.fade = null; if (el) el.style.opacity = '0'; }
    foot.cityPrompt = null; S.nearStop = F.toCity ? 'city' : 'term';
    return;
  }
  if (!env.onFoot) { foot.cityPrompt = null; S.nearStop = null; return; }
  S.nearStop = nearPt(foot.pos, info.termStop, STOP_R) ? 'term' : nearPt(foot.pos, info.cityStop, STOP_R) ? 'city' : null;
  foot.cityPrompt = S.nearStop === 'term' ? 'E  City shuttle · ride to Downtown ' + info.cityName
    : S.nearStop === 'city' ? 'E  City shuttle · back to ' + info.icao : null;
  // street life only ticks while the captain is in town (zero cost at the airport)
  if (env.onFoot && foot.pos.distanceTo(info.centre) < 850) {
    for (const p of info.peds) { p.s += p.speed * dt; const q = loopPos(p.path, p.s); p.g.position.set(q.x, q.y, q.z); p.g.rotation.y = Math.atan2(q.dx, q.dz); p.ph += dt * 7.4; const sw = Math.sin(p.ph) * 0.5; p.legL.rotation.x = sw; p.legR.rotation.x = -sw; p.armL.rotation.x = -sw * 0.7; p.armR.rotation.x = sw * 0.7; }
    for (const c of info.cars) { c.s += c.speed * dt; const q = loopPos(c.path, c.s); c.g.position.set(q.x, q.y, q.z); c.g.rotation.y = Math.atan2(q.dx, q.dz); }
  }
}
export function state() {
  const info = S.info, foot = S.foot;
  return {
    armed: S.armed, hasDistrict: !!info,
    icao: info ? info.icao : null, city: info ? info.cityName : null,
    coreDistKm: info ? info.coreDistKm : null, landFrac: info ? info.landFrac : null,
    centre: info ? [+info.centre.x.toFixed(0), +info.centre.z.toFixed(0)] : null,
    counts: info ? info.counts : null,
    peds: info ? info.peds.length : 0, cars: info ? info.cars.length : 0,
    atCity: !!(info && foot && foot.pos.distanceTo(info.centre) < R_DIST),
    nearStop: S.nearStop, fading: !!S.fade,
    termStop: info ? info.termStop.toArray().map(v => +v.toFixed(1)) : null,
    cityStop: info ? info.cityStop.toArray().map(v => +v.toFixed(1)) : null,
  };
}
