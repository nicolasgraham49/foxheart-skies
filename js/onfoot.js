// On-foot mode: walking through the terminal, jet bridge, cabin and flight deck, in third person (your captain,
// an HD person from people.js, seen over the shoulder) or first person (V / pad View or RS click).
// Third-person camera: orbit (mouse / right stick), zoom (wheel), spring arm with collision against the walk
// zones (walls of the hall, jet bridge tunnel, cabin aisle), a per-zone height cap, and a voxel grid of the hall
// geometry (shops, columns, counters, security lanes). Tight spaces pull it in; the flight deck is always first person.
import * as THREE from 'three';
import { buildTerminal, buildBridge, buildCabin, boardRows, CABIN, WalkMap } from './interiors.js';
import { rng } from './terrain.js';
import { SHORT } from './atc.js';
import { People } from './people.js';
import * as CityWalk from './citywalk.js';
import { stairFrame } from './stairsbus.js'; // [Charter apron] the captain's stair slope shares the stair truck's geometry

const EYE = 1.62, TAU = Math.PI * 2;
// per walk-zone tag: [max boom (m), camera height cap above that floor (m), shoulder offset (m)]
const ZCAM = { hall: [6, 3.35, 0.42], gatedoor: [2.0, 2.25, 0.24], bridge: [2.3, 2.1, 0.26], entry: [1.6, 1.84, 0.18], door: [1.3, 1.84, 0.12], aisle: [1.3, 1.82, 0.06], apron: [5, 3.4, 0.35], city: [6, 3.4, 0.35] };
// [Crew conversations] the bridge rotunda's service stair down to the apron: treads on a
// sloped stringer with handrails, built in a local frame (origin at the top, +z running
// down-slope toward the apron). Pure dressing for the walk zone added in build().
function buildApronStair(T, B, groundY) {
  const g = new THREE.Group(); g.name = 'apron-stair';
  const steel = new THREE.MeshStandardMaterial({ color: 0x8f979e, roughness: 0.55, metalness: 0.55 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3c4249, roughness: 0.7, metalness: 0.35 });
  const dir = B.clone().sub(T); dir.y = 0; const len = dir.length(); dir.normalize();
  const drop = Math.max(0.5, T.y - groundY), steps = Math.max(6, Math.round(drop / 0.19));
  g.position.copy(T); g.rotation.y = Math.atan2(dir.x, dir.z);
  const add = (geo, mat, x, y, z, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); if (rx) m.rotation.x = rx; m.castShadow = true; g.add(m); return m; };
  add(new THREE.BoxGeometry(2.0, 0.09, 1.3), steel, 0, -0.05, -0.35); // top landing at the rotunda
  const slopeLen = Math.hypot(len, drop), slopeA = Math.atan2(drop, len);
  add(new THREE.BoxGeometry(1.5, 0.1, slopeLen + 0.4), dark, 0, -drop / 2 - 0.1, len / 2, slopeA); // stringer
  for (let i = 0; i < steps; i++) { const f = (i + 0.5) / steps; add(new THREE.BoxGeometry(1.7, 0.05, len / steps + 0.05), steel, 0, -drop * f + 0.02, len * f); }
  for (const sx of [-0.84, 0.84]) { add(new THREE.BoxGeometry(0.05, 0.05, slopeLen), dark, sx, -drop / 2 + 0.92, len / 2, slopeA); // handrail
    for (let i = 0; i <= 3; i++) { const f = i / 3; add(new THREE.BoxGeometry(0.045, 0.92, 0.045), dark, sx, -drop * f + 0.46, len * f); } }
  add(new THREE.BoxGeometry(2.1, 0.07, 1.1), steel, 0, -drop + 0.03, len + 0.25); // bottom pad
  return g;
}
const FP_TAGS = new Set(['cockpit', 'ckdoor']);
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
// occupancy grid (0.25 m cells) of the hall geometry in its own frame, in the camera band (0.15 to 3.9 m above the floor)
function hallGrid(term) {
  const g = term.group, F = term.F, cs = 0.25, x0 = -46, x1 = 46, z0 = -1.5, z1 = term.D + 1.5, y0 = F + 0.15, y1 = F + 3.9;
  const nx = Math.ceil((x1 - x0) / cs), ny = Math.ceil((y1 - y0) / cs), nz = Math.ceil((z1 - z0) / cs), occ = new Uint8Array(nx * ny * nz);
  const cell = (v, o, n) => Math.min(n - 1, Math.max(0, Math.floor((v - o) / cs)));
  g.updateMatrixWorld(true); const inv = g.matrixWorld.clone().invert(), M = new THREE.Matrix4(), v = new THREE.Vector3();
  const mark = (x, y, z) => { const ix = Math.floor((x - x0) / cs), iy = Math.floor((y - y0) / cs), iz = Math.floor((z - z0) / cs); if (ix >= 0 && iy >= 0 && iz >= 0 && ix < nx && iy < ny && iz < nz) occ[(iy * nz + iz) * nx + ix] = 1; };
  g.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || !o.geometry || o.geometry.isInstancedBufferGeometry || !o.geometry.attributes.position) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material; if (m && (m.blending === THREE.AdditiveBlending || (m.transparent && m.depthWrite === false))) return; // light shafts, glass fx
    M.multiplyMatrices(inv, o.matrixWorld); const pa = o.geometry.attributes.position, idx = o.geometry.index, P = new Float32Array(pa.count * 3);
    for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(M); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
    const n = idx ? idx.count : pa.count;
    for (let t = 0; t + 2 < n; t += 3) {
      const a = (idx ? idx.getX(t) : t) * 3, b = (idx ? idx.getX(t + 1) : t + 1) * 3, c = (idx ? idx.getX(t + 2) : t + 2) * 3;
      const mny = Math.min(P[a + 1], P[b + 1], P[c + 1]), mxy = Math.max(P[a + 1], P[b + 1], P[c + 1]); if (mxy < y0 || mny > y1) continue;
      const mnx = Math.min(P[a], P[b], P[c]), mxx = Math.max(P[a], P[b], P[c]), mnz = Math.min(P[a + 2], P[b + 2], P[c + 2]), mxz = Math.max(P[a + 2], P[b + 2], P[c + 2]);
      const ex = mxx - mnx, ey = mxy - mny, ez = mxz - mnz; if (Math.max(ex, ez) < 0.08) continue; // cords and thin rods
      if (ex < 0.02 || ey < 0.02 || ez < 0.02) { // axis-aligned face: fill its box
        const X0 = cell(mnx, x0, nx), X1 = cell(mxx, x0, nx), Y0 = cell(Math.max(mny, y0), y0, ny), Y1 = cell(Math.min(mxy, y1), y0, ny), Z0 = cell(mnz, z0, nz), Z1 = cell(mxz, z0, nz);
        if (mxx < x0 || mnx > x1 || mxz < z0 || mnz > z1) continue;
        for (let iy = Y0; iy <= Y1; iy++) for (let iz = Z0; iz <= Z1; iz++) { const r = (iy * nz + iz) * nx; for (let ix = X0; ix <= X1; ix++) occ[r + ix] = 1; }
      } else { // slanted: sample the surface at half-cell spacing
        const s = Math.max(1, Math.ceil(Math.max(ex, ey, ez) / (cs * 0.5))); if (s > 400) continue;
        for (let i = 0; i <= s; i++) for (let j = 0; j <= s - i; j++) { const u = i / s, w = j / s; mark(P[a] + (P[b] - P[a]) * u + (P[c] - P[a]) * w, P[a + 1] + (P[b + 1] - P[a + 1]) * u + (P[c + 1] - P[a + 1]) * w, P[a + 2] + (P[b + 2] - P[a + 2]) * u + (P[c + 2] - P[a + 2]) * w); }
      }
    }
  });
  return { occ, nx, ny, nz, cs, x0, y0, z0, inv };
}
const _v = new THREE.Vector3(), _h = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Vector3();
export class OnFoot {
  constructor(scene, camera, aircraft, audio) {
    this.scene = scene; this.camera = camera; this.aircraft = aircraft; this.audio = audio;
    this.active = false; this.pos = new THREE.Vector3(); this.yaw = 0; this.pitch = 0; this.vy = 0; this.prompt = ''; this.parts = null; this.auto = null; this.time = 0;
    // third person: camMode 'third' | 'first' (saved by main.js), camDist = wheel zoom; bodyYaw = where the avatar faces (same convention as yaw)
    this.camMode = 'third'; this.camDist = 3.2; this.bodyYaw = 0; this.vel = new THREE.Vector3(); this.camE = 1; this.fpK = 0; this.lookIdle = 9; this.grid = null;
    this.avRoot = new THREE.Group(); this.avRoot.name = 'avatar'; this.avRoot.visible = false; scene.add(this.avRoot); this.av = null; this.anim = { t: 0, a: 1.1, stop: 0, v: 0 };
  }
  avatar() { // the player: a captain in uniform (HD person, built once)
    if (this.av) return this.av;
    let s = 917531; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    try { this.av = new People(this.avRoot, 1, r, {}); const p = this.av.p[0]; Object.assign(p, { age: 'adult', female: false, scale: 1.0, hairStyle: 'short', stoop: 0 }); this.av.setCrew(0, 'captain'); p.backpack = false; p.suitcase = false; p.mode = 'stand'; p.act = 'idle'; p.speed = 1.1; }
    catch (e) { console.warn('avatar failed', e); this.av = null; }
    return this.av;
  }
  get thirdPerson() { return this.camMode !== 'first'; }
  setCamMode(m) { this.camMode = m === 'first' ? 'first' : 'third'; this.lookIdle = 9; return this.camMode; }
  zoom(s) { this.camDist = THREE.MathUtils.clamp(this.camDist * (1 + s * 0.12), 1.2, 6); if (this.camMode === 'first' && s > 0) this.camMode = 'third'; return this.camDist; }
  // o: { mode:'dep'|'arr', apt, b (built airport entry), stand, dest, featured }
  build(o) {
    this.dispose(); const R = rng(Date.now() & 0xffff); this.o = o; this.stairsBus = !!o.stairsBus; // [Stairs + bus] PJ-1 charter departures: lounge clients leave at the gate door, down to the apron bus (see stairsbus.js)
    this.apron = !!o.apron; // [Charter apron] a charter session builds no terminal at all (see _buildApron)
    const fr = o.b.b.frame, base = new THREE.Vector3(o.b.x, o.b.elev, o.b.z);
    const n = new THREE.Vector3(fr.nx, 0, fr.nz), ad = new THREE.Vector3(fr.adx, 0, fr.adz);
    this.aircraft.updateMatrixWorld(true);
    const D = this.aircraft.localToWorld(new THREE.Vector3(CABIN.door.x - 0.25, CABIN.floor, CABIN.door.z));
    const left = new THREE.Vector3(-1, 0, 0).applyQuaternion(this.aircraft.quaternion).setY(0).normalize();
    if (this.apron) return this._buildApron(o, R, base, n, D, left); // [Charter apron]
    const Ofac = base.clone().add(new THREE.Vector3(fr.ax, 0, fr.az)).add(ad.clone().multiplyScalar(o.stand.s)).addScaledVector(n, -fr.facadeD);
    // bridge geometry: façade F → rotunda Rr → aircraft door D
    const Rr = D.clone().addScaledVector(left, 7.5); Rr.y = D.y + 0.7;
    const Fp = Rr.clone().addScaledVector(n, -(Rr.clone().sub(Ofac).dot(n))); Fp.y = base.y + 4.6;
    // terminal hall around the façade point of this gate
    const destName = o.dest ? (SHORT[o.dest.icao] || o.dest.city) : '';
    const zAxis = n.clone().negate(); const xAxis = new THREE.Vector3(0, 1, 0).cross(zAxis);
    const doorX = Fp.clone().sub(Ofac).dot(xAxis);
    const term = buildTerminal({ icao: o.apt.icao, mode: o.mode, gate: o.stand.gateName, dest: destName.toUpperCase(), O: new THREE.Vector3(Ofac.x, base.y, Ofac.z), n, depth: fr.termDepth, doorX, board: boardRows(o.apt, o.featured, o.mode, o.dest?.icao) }, R);
    this.scene.add(term.group);
    const bridge = buildBridge([Fp.clone().addScaledVector(n, -0.8), Rr, D], term.mat); this.scene.add(bridge.group);
    const cabin = buildCabin(o.apt.icao, R); this.aircraft.add(cabin.group);
    for (const p of cabin.crowd.p) if (p.talkSide == null) p.talkSide = p.i % 2 ? 1 : -1; // the seated 'talk' pose needs a side (undefined gave NaN bones)
    if (o.mode === 'arr') { cabin.boarders.forEach(p => { p.state = 'seated'; p.seated = true; p.hidden = false; p.y = CABIN.floor + 0.42; p.x = p.target.x; p.z = p.target.z + 0.08; p.yaw = Math.PI; }); const bp = cabin.baby; if (bp) { const par = bp.baby; bp.hidden = false; bp.state = 'seated'; bp.x = par.x; bp.z = par.z - 0.22; bp.y = CABIN.floor + 0.36; } }
    if (o.mode === 'dep') { cabin.setFeeder('lounge'); // the cabin admits each passenger as a lounge figure reaches the aircraft door
      // hand every lounge figure the cabin's group plan: same group sizes, released in the same order
      const sizes = cabin.boardingInfo().groups.map(g => g.size); let gi = 0, left = sizes[0] || 0;
      for (const p of term.flightPax || []) { while (left <= 0 && gi < sizes.length - 1) left = sizes[++gi]; p.bp = { group: gi + 1, order: (sizes[gi] || 0) - left, state: 'wait' }; left--; }
      this.lounge = { seen: 0, pts: null }; }
    // walk map: hall + bridge + cabin zones (cabin zones in world space)
    const wm = new WalkMap(); wm.zones.push(...term.walk.zones, ...bridge.walk.zones); wm.blocks.push(...term.walk.blocks);
    wm.rect(Fp.clone().addScaledVector(n, -1.2), n, 1.6, 1.1, base.y + 4.6, base.y + 4.6, 'gatedoor');
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.aircraft.quaternion).setY(0).normalize();
    for (const z of cabin.zones) { const c = this.aircraft.localToWorld(new THREE.Vector3(z.x, 0, z.z)); const yw = y => this.aircraft.localToWorld(new THREE.Vector3(0, y, 0)).y; wm.rect(c, fwd, z.hz, z.hx, yw(z.y0), yw(z.y1), z.tag); }
    // [Crew conversations] the apron: captains do a walkaround, so the stand itself is
    // walkable — down the rotunda service stair (sloped rect from the bridge deck to
    // apron level, continuing along the door->rotunda axis) and around the aircraft
    // (one stand-sized rect at apron level; floorAt separates it from the cabin and
    // hall zones above by height). The stair mesh is dressing for the slope.
    const apronY = base.y;
    const stT = Rr.clone().addScaledVector(left, 0.8), stB = Rr.clone().addScaledVector(left, 10.5);
    wm.rect(stT.clone().add(stB).multiplyScalar(0.5), left, 4.85, 0.95, Rr.y, apronY, 'apron');
    wm.rect(new THREE.Vector3(this.aircraft.position.x, apronY, this.aircraft.position.z), fwd, 46, 42, apronY, apronY, 'apron');
    this.apronMesh = buildApronStair(stT, stB, apronY); this.scene.add(this.apronMesh);
    this.walk = wm; this.parts = { term, bridge, cabin, Fp, Rr, D, n };
    this.grid = null; try { this.grid = hallGrid(term); } catch (e) { console.warn('hall camera grid failed', e); }
    this.avatar();
    if (o.stand.jb) o.stand.jb.visible = false;
    // route used by auto-walk (tests, and the J shortcut)
    const W = term.world; const toWorldBody = (x, y, z) => this.aircraft.localToWorld(new THREE.Vector3(x, y, z));
    this.routeToCockpit = [W(13, 4.6, term.D * 0.75), W(0, 4.6, term.D * 0.68), W(0, 4.6, 22), W(doorX, 4.6, 16), W(doorX, 4.6, 6), Fp.clone().addScaledVector(n, -1.5), Fp.clone().addScaledVector(n, 1.0), Rr.clone(), D.clone(), toWorldBody(CABIN.door.x + 0.78, CABIN.floor, CABIN.door.z), toWorldBody(CABIN.aisleXs[0], CABIN.floor, CABIN.door.z - 0.3), toWorldBody(-0.2, CABIN.floor, CABIN.ckSeatZ + 0.75), toWorldBody(-0.45, CABIN.ckFloor, CABIN.ckSeatZ - 0.2)];
    this.routeOut = this.routeToCockpit.slice(4).reverse().concat([W(doorX, 4.6, 16), W(0, 4.6, 22), W(0, 4.6, term.D * 0.75), term.exitPos.clone()]);
    this.seat = toWorldBody(-0.52, CABIN.ckFloor, CABIN.ckSeatZ);
    this.exitPos = term.exitPos;
    this.boardingDone = false; this.announced = false; this.greeted = false;
    // terminal flow state (Terminal rebuild): crew sign-in -> tray -> arch -> collect.
    // The player is the CAPTAIN: he signs in as crew, he never gets a passenger pass.
    // Auto-walk / J-skip is the crew path and is exempt; the flow gates free walking only.
    this.flow = { crew: null, tray: false, trayLane: -1, arch: false, done: false };
    this.storyFig = null; this.storyName = ''; this.storyMet = false; // [Stories era] set by Stories.arm() via main.js
    this.charterFig = null; this.charterName = ''; this.charterMet = false; // [Private charter] set by Charter.arm() via main.js
    this._ckAt = 0; this._alarmAt = -9; this._plz = null; this._destName = destName;
    // [Walkable cities] a walkable downtown district at featured airports: zones +
    // building blocks join this session's walk map, the district group joins the
    // scene. Pure pleasure — a district that cannot be built changes nothing here.
    this.cityInfo = null; this.cityPrompt = null;
    if (o.world) { try { this.cityInfo = CityWalk.buildDistrict(this, o.world, o); } catch (e) { console.warn('citywalk district failed', e); this.cityInfo = null; } }
    return this;
  }
  // [Charter apron] the charter on-foot session: NO terminal, NO jet bridge — the
  // cabin, the open apron around the jet, and the airstair's own slope as the way
  // up (its geometry comes from stairsbus.js's stairFrame, so the captain climbs
  // the very steps the clients climb). The captain spawns on the apron beside the
  // jet; on arrival the trip ends at the FBO kerb point where the bus works from.
  _buildApron(o, R, base, n, D, left) {
    const fwdA = new THREE.Vector3(0, 0, -1).applyQuaternion(this.aircraft.quaternion).setY(0).normalize();
    const cabin = buildCabin(o.apt.icao, R); this.aircraft.add(cabin.group);
    for (const p of cabin.crowd.p) if (p.talkSide == null) p.talkSide = p.i % 2 ? 1 : -1; // the seated 'talk' pose needs a side (undefined gave NaN bones)
    if (o.mode === 'arr') { cabin.boarders.forEach(p => { p.state = 'seated'; p.seated = true; p.hidden = false; p.y = CABIN.floor + 0.42; p.x = p.target.x; p.z = p.target.z + 0.08; p.yaw = Math.PI; }); const bp = cabin.baby; if (bp) { const par = bp.baby; bp.hidden = false; bp.state = 'seated'; bp.x = par.x; bp.z = par.z - 0.22; bp.y = CABIN.floor + 0.36; } }
    if (o.mode === 'dep') cabin.setFeeder('stairs'); // the bus delivers the party to the stairs; stairsbus.js admits each client at the door
    // walk map: cabin zones (world space, as in the terminal build) + the apron + the stair slope
    const wm = new WalkMap();
    const toWorldBody = (x, y, z) => this.aircraft.localToWorld(new THREE.Vector3(x, y, z));
    for (const z of cabin.zones) { const c = this.aircraft.localToWorld(new THREE.Vector3(z.x, 0, z.z)); const yw = y => this.aircraft.localToWorld(new THREE.Vector3(0, y, 0)).y; wm.rect(c, fwdA, z.hz, z.hx, yw(z.y0), yw(z.y1), z.tag); }
    const apronY = base.y, gy = apronY - this.aircraft.position.y; // local y of the apron surface (parked, level)
    wm.rect(new THREE.Vector3(this.aircraft.position.x, apronY, this.aircraft.position.z), fwdA, 46, 42, apronY, apronY, 'apron');
    const SF = stairFrame(this.aircraft.position.y - apronY - 0.55); // the live sill, measured exactly as stairsbus.js measures it
    const basePt = toWorldBody(SF.baseX + 0.3, gy, SF.doorZ); basePt.y = apronY;
    const mid = D.clone().add(basePt).multiplyScalar(0.5), run = Math.hypot(basePt.x - D.x, basePt.z - D.z);
    wm.rect(mid, left, run / 2 + 0.3, 0.62, D.y, apronY, 'apron'); // door end (at -left) at sill height, apron end at apron level
    // floorAt picks a floor by height proximity, so the flat apron rect would win
    // over the slope lying on it at every step and the captain would walk UNDER
    // the stair truck. On this build only, wrap the map: inside the slope's
    // footprint, a climbable step up (<= 0.6 m above the walker's current floor)
    // beats the flat apron — the first step mounts the stairs, proximity does the
    // rest of the climb, and crossing the truck's footprint higher up (where the
    // slope is more than a step above the apron) stays flat, so the walk-around
    // checkpoints beside the fuselage keep their ground.
    const slopeZ = wm.zones[wm.zones.length - 1], floorAt0 = wm.floorAt.bind(wm);
    wm.floorAt = (x, z, prefY) => {
      const [a, b] = wm.local(slopeZ, x, z);
      if (Math.abs(a) <= slopeZ.hl && Math.abs(b) <= slopeZ.hw) {
        const sy = slopeZ.y0 + (slopeZ.y1 - slopeZ.y0) * (a + slopeZ.hl) / (2 * slopeZ.hl);
        if (sy > prefY + 0.02 && sy - prefY <= 0.6) return { y: sy, tag: slopeZ.tag };
      }
      return floorAt0(x, z, prefY);
    };
    this.walk = wm; this.parts = { term: null, bridge: null, cabin, Fp: null, Rr: null, D, n };
    this.grid = null; this.apronMesh = null; this.lounge = null;
    this.avatar();
    // spawn: on the apron outboard of the wing, just aft of the door — beside the jet
    this.apronSpawn = toWorldBody(SF.doorX - 5.2, gy, SF.doorZ + 5.5); this.apronSpawn.y = apronY;
    const look = D.clone().sub(this.apronSpawn); this.apronYaw = Math.atan2(-look.x, -look.z);
    this.exitPos = toWorldBody(-30, gy, -34); this.exitPos.y = apronY; // the FBO kerb point (stairsbus.js's KERB, in body coords)
    this.routeToCockpit = [this.apronSpawn.clone(), basePt.clone(), D.clone(), toWorldBody(CABIN.door.x + 0.78, CABIN.floor, CABIN.door.z), toWorldBody(CABIN.aisleXs[0], CABIN.floor, CABIN.door.z - 0.3), toWorldBody(-0.2, CABIN.floor, CABIN.ckSeatZ + 0.75), toWorldBody(-0.45, CABIN.ckFloor, CABIN.ckSeatZ - 0.2)];
    this.routeOut = this.routeToCockpit.slice(3).reverse().concat([D.clone(), basePt.clone(), this.exitPos.clone()]);
    this.seat = toWorldBody(-0.52, CABIN.ckFloor, CABIN.ckSeatZ);
    this.boardingDone = false; this.announced = false; this.greeted = false;
    this.flow = { crew: null, tray: false, trayLane: -1, arch: false, done: false };
    this.storyFig = null; this.storyName = ''; this.storyMet = false;
    this.charterFig = null; this.charterName = ''; this.charterMet = false;
    this._ckAt = 0; this._alarmAt = -9; this._plz = null; this._destName = o.dest ? (SHORT[o.dest.icao] || o.dest.city) : '';
    this.cityInfo = null; this.cityPrompt = null;
    return this;
  }
  enter(where) {
    this.active = true; this.time = 0;
    const p = this.parts;
    if (where === 'cockpit') { this.pos.copy(this.seat).add(new THREE.Vector3(0, 0, 0)); this.pos.y = this.walk.floorAt(this.pos.x, this.pos.z, this.pos.y)?.y ?? this.pos.y; const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.aircraft.quaternion); this.yaw = Math.atan2(-back.x, -back.z); this.pos.addScaledVector(back, 0.35); this.parts.cabin.deplane(); this.deplaning = true; }
    else if (where === 'apron') { this.pos.copy(this.apronSpawn); this.yaw = this.apronYaw; } // [Charter apron] the captain starts beside the jet
    else { const s = p.term.spawn; this.pos.copy(s.pos); const f = p.n.clone(); this.yaw = Math.atan2(-f.x, -f.z); }
    this.pitch = this.thirdPerson && where !== 'cockpit' ? -0.2 : -0.05; this.floorY = this.pos.y;
    this.bodyYaw = this.yaw; this.vel.set(0, 0, 0); this.camE = 0.8; this.fpK = where === 'cockpit' || !this.thirdPerson ? 1 : 0; this.lookIdle = 9; this.anim.stop = 0;
    if (this.av) { const q = this.av.p[0]; q.mode = 'stand'; }
  }
  dispose() {
    // [Walkable cities] the district group carries its own cloned kit geometries + sign materials
    if (this.cityGroup) { this.scene.remove(this.cityGroup); this.cityGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const m of ms) { if (m.map) m.map.dispose(); if (m.emissiveMap && m.emissiveMap !== m.map) m.emissiveMap.dispose(); m.dispose(); } } }); this.cityGroup = null; }
    this.cityInfo = null; this.cityPrompt = null;
    if (this.apronMesh) { this.scene.remove(this.apronMesh); this.apronMesh.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); this.apronMesh = null; }
    if (!this.parts) return; const { term, bridge, cabin } = this.parts;
    if (term) { this.scene.remove(term.group); term.dispose(); } // [Charter apron] an apron session has no terminal or bridge to remove
    if (bridge) { this.scene.remove(bridge.group); bridge.dispose(); }
    this.aircraft.remove(cabin.group); cabin.dispose();
    if (this.o?.stand?.jb) this.o.stand.jb.visible = true;
    this.parts = null; this.active = false; this.grid = null; this.lounge = null; this.avRoot.visible = false;
  }
  hideInteriors(v) { if (!v) this.avRoot.visible = false; if (!this.parts) return; if (this.parts.term) this.parts.term.group.visible = v; this.parts.cabin.group.visible = v; } // [Charter apron] term may be null
  zoneTag() { const f = this.walk.floorAt(this.pos.x, this.pos.z, this.floorY); return f ? f.tag : ''; }
  zoneAt(x, z, prefY) { // walk zone under (x, z), ignoring furniture blocks (the camera may pass over benches)
    let best = null, by = 0;
    for (const Z of this.walk.zones) { const [a, b] = this.walk.local(Z, x, z); if (Math.abs(a) <= Z.hl && Math.abs(b) <= Z.hw) { const y = Z.y0 + (Z.y1 - Z.y0) * (a + Z.hl) / (2 * Z.hl); if (!best || Math.abs(y - prefY) < Math.abs(by - prefY)) { best = Z; by = y; } } }
    return best ? (this._za = this._za || {}, this._za.y = by, this._za.tag = best.tag, this._za) : null;
  }
  camFree(P) { // may the third-person camera be at world point P?
    const z = this.zoneAt(P.x, P.z, this.floorY); if (!z || Math.abs(z.y - this.floorY) > 1.3) return false;
    const h = P.y - z.y, cap = (ZCAM[z.tag] || ZCAM.hall)[1]; if (h > cap || h < 0.25) return false;
    if (this.grid && z.tag === 'hall') { const G = this.grid; _q.copy(P).applyMatrix4(G.inv); const R = 0.2; // the camera is a 20 cm sphere: centre + 6 probes
      const occ = (x, y, z) => { const ix = Math.floor((x - G.x0) / G.cs), iy = Math.floor((y - G.y0) / G.cs), iz = Math.floor((z - G.z0) / G.cs); return ix >= 0 && iy >= 0 && iz >= 0 && ix < G.nx && iy < G.ny && iz < G.nz && G.occ[(iy * G.nz + iz) * G.nx + ix] === 1; };
      const { x, y, z: zz } = _q; if (occ(x, y, zz) || occ(x + R, y, zz) || occ(x - R, y, zz) || occ(x, y + R, zz) || occ(x, y - R, zz) || occ(x, y, zz + R) || occ(x, y, zz - R)) return false; }
    return true;
  }
  // input: {fwd, side, run, dyaw, dpitch}
  update(dt, input, exposure) {
    if (!this.active || !this.parts) return; this.time += dt;
    const tp = this.thirdPerson;
    if (input.dyaw || input.dpitch) this.lookIdle = 0; else this.lookIdle += dt;
    this.yaw -= input.dyaw; this.pitch = THREE.MathUtils.clamp(this.pitch - input.dpitch, tp && this.fpK < 0.5 ? -1.0 : -1.3, tp && this.fpK < 0.5 ? 0.5 : 1.3);
    let fwd = input.fwd, side = input.side, autoDir = null;
    if (this.auto) { // auto-walk along a list of points
      const t = this.auto.pts[this.auto.i]; if (!t) { this.auto.done = true; this.vel.set(0, 0, 0); if (this.auto.pts === this.routeOut && this.parts) { const n = this.parts.n; this.yaw = this.bodyYaw = Math.atan2(-n.x, -n.z); this.pitch = tp ? -0.2 : -0.04; } this.auto = null; } // at the exit, turn back to face the hall
      else { const dx = t.x - this.pos.x, dz = t.z - this.pos.z, d = Math.hypot(dx, dz); if (d < 0.35) this.auto.i++; else { autoDir = _d.set(dx / d, 0, dz / d); if (!tp) this.yaw = Math.atan2(-dx, -dz); } }
    }
    const sp = (input.run ? 3.4 : 1.7) * (this.auto ? 1.6 : 1);
    // movement: camera-relative; velocity eases in and out (auto-walk moves at once so its routes stay exact)
    const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)), r = new THREE.Vector3(-f.z, 0, f.x);
    const tgt = autoDir ? autoDir.clone() : f.multiplyScalar(fwd).add(r.multiplyScalar(side)); if (tgt.lengthSq() > 1) tgt.normalize(); tgt.multiplyScalar(sp);
    if (autoDir || !this.auto && this.vel.lengthSq() < 1e-6 && tgt.lengthSq() < 1e-6) this.vel.copy(tgt); else this.vel.lerp(tgt, 1 - Math.exp(-dt * 10));
    if (this.vel.lengthSq() < 1e-4 && tgt.lengthSq() < 1e-6) this.vel.set(0, 0, 0);
    const mv = this.vel.clone().multiplyScalar(dt), x0 = this.pos.x, z0 = this.pos.z;
    const tryMove = (dx, dz) => { const fl = this.walk.floorAt(this.pos.x + dx, this.pos.z + dz, this.floorY); if (fl && Math.abs(fl.y - this.floorY) < 0.6) { this.pos.x += dx; this.pos.z += dz; this.floorY = fl.y; return true; } return false; };
    if (mv.lengthSq() > 0 && !tryMove(mv.x, mv.z)) { if (!tryMove(mv.x, 0)) tryMove(0, mv.z); }
    this.pos.y = this.floorY; const moved = Math.hypot(this.pos.x - x0, this.pos.z - z0) / Math.max(dt, 1e-4);
    const tag = this.zoneTag();
    // the avatar faces where it walks (smooth turn); in first person the body follows the view
    if (!tp || this.fpK > 0.5) this.bodyYaw = this.yaw;
    else if (moved > 0.12) { const want = Math.atan2(-this.vel.x, -this.vel.z); this.bodyYaw = wrapA(this.bodyYaw + wrapA(want - this.bodyYaw) * (1 - Math.exp(-dt * 10))); }
    if (tp && this.auto && moved > 0.3) { const d = wrapA(this.bodyYaw - this.yaw); if (Math.abs(d) < 2.2) this.yaw += d * (1 - Math.exp(-dt * 2.2)); } // auto-walk: the camera swings in behind
    // camera
    const bob = Math.sin(this.time * 7) * 0.012 * (moved > 0.1 ? 1 : 0);
    const eye = tag === 'cockpit' ? 1.5 : EYE, Ef = _v.set(this.pos.x, this.pos.y + eye + bob, this.pos.z).clone();
    const sc = this.av ? this.av.p[0].scale : 1, H = _h.set(this.pos.x, this.pos.y + 1.58 * sc, this.pos.z);
    const zc = ZCAM[tag] || ZCAM.hall, cpi = Math.cos(this.pitch), D = new THREE.Vector3(-Math.sin(this.yaw) * cpi, Math.sin(this.pitch), -Math.cos(this.yaw) * cpi);
    const boom = Math.min(this.camDist, zc[0]), sh = zc[2] * Math.min(1, boom / 2.5);
    const C = _c.copy(H).addScaledVector(D, -boom); C.x += Math.cos(this.yaw) * sh; C.z -= Math.sin(this.yaw) * sh;
    C.y = THREE.MathUtils.clamp(C.y, this.floorY + 0.45, this.floorY + zc[1] - 0.06);
    let ok = 0; const L = H.distanceTo(C), n = Math.max(2, Math.ceil(L / 0.07)), P = new THREE.Vector3();
    if (tp) for (let i = 1; i <= n; i++) { P.lerpVectors(H, C, i / n); if (!this.camFree(P)) break; ok = i / n; }
    const want = Math.max(0, ok * L - (ok < 1 ? 0.2 : 0));
    this.camE = want < this.camE ? want : Math.min(want, this.camE + 2.6 * dt); // snap in on contact, ease back out
    const fpWant = !tp || FP_TAGS.has(tag) || this.camE < (this.fpK > 0.5 ? 0.62 : 0.45);
    this.fpK = THREE.MathUtils.clamp(this.fpK + (fpWant ? 1 : -1) * dt * 5, 0, 1); const kf = this.fpK * this.fpK * (3 - 2 * this.fpK);
    const Ct = H.clone().add(C.clone().sub(H).setLength(Math.max(0.001, this.camE)));
    this.camera.position.lerpVectors(Ct, Ef, kf);
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')); this.camera.fov = 70 - 8 * (1 - kf); this.camera.near = 0.05; this.camera.updateProjectionMatrix();
    // interiors
    const { term, cabin } = this.parts; const k = Math.min(1.6, 0.62 / exposure);
    // the avatar: walk / run cycle at the real ground speed, idle when stopped; hidden in first person
    if (this.av) { const p = this.av.p[0]; this._animate(dt, moved); p.x = this.pos.x; p.y = this.pos.y; p.z = this.pos.z; p.yaw = this.bodyYaw + Math.PI;
      const show = tp && this.fpK < 0.55; this.avRoot.visible = show; if (show) { this.av.setExposure(k); this.av.commit(this.anim.t, H); } }
    if (term) { term.mat.color.setScalar(k); if (term.shafts) term.shafts.opacity = 0.14 * Math.max(0, Math.min(1, (2.0 - exposure) / 1.2)); term.crowd.setExposure(k); } // [Charter apron] no terminal on an apron session
    cabin.mat.color.setScalar(k); cabin.light && cabin.light(k); cabin.crowd.setExposure(k);
    if (this.o.mode === 'dep' && !this.boarding && cabin.boardingInfo().on) { this.boarding = true; this.onEvent && this.onEvent('boarding'); } // main.js began the boarding session (turnaround flow)
    if (this.o.mode === 'dep' && this.boarding) this._loungeStep(dt);
    const cp = this.camera.position; if (term) term.update(dt, this.time, cp); // [Charter apron]
    if (this.deplaning) { cabin.updateOut(dt, this.time, cp); if (cabin.deplaneInfo && cabin.deplaneInfo().done) { this.deplaning = false; this.onEvent && this.onEvent('deplaned'); } } // [Real turnaround] the last passenger out is an event now: the purser reports it and the held-back cleaners are released
    else if (this.boarding) { const done = cabin.update(dt, this.time, cp); if (done && !this.boardingDone) { this.boardingDone = true; this.onEvent && this.onEvent('boarded'); } } else cabin.crowd.commit(this.time, cabin.group.worldToLocal(cp.clone()));
    // events and prompts
    this.prompt = '';
    if (this.o.mode === 'dep') {
      if (['bridge', 'gatedoor'].includes(tag) && !this.boarding) { this.boarding = true; this.onEvent && this.onEvent('boarding'); }
      if (['entry', 'door'].includes(tag) && !this.greeted) { this.greeted = true; this.onEvent && this.onEvent('greet'); }
      if (this.pos.distanceTo(this.seat) < 1.1) this.prompt = 'E  Take the captain’s seat';
      else if (tag === 'hall') this.prompt = 'Walk to the gate and down the jet bridge · J skips to the flight deck · V camera';
      else if (this.apron && tag === 'apron') this.prompt = 'Your jet, your apron — walk the preflight, meet your clients at the stairs · J skips to the flight deck · V camera'; // [Charter apron]
    } else {
      if (this.pos.distanceTo(this.exitPos) < 6) this.prompt = this.apron ? 'E  Finish your trip at the FBO point' : 'E  Leave the airport and finish your trip'; // [Charter apron]
      else if (tag === 'cockpit') this.prompt = 'Follow the passengers out through the door on the left · J skips ' + (this.apron ? 'down to the apron' : 'to the arrival hall'); // [Charter apron]
    }
    // ---- terminal flow gates + prompts (Terminal rebuild): crew sign-in, then tray -> arch
    // -> collect; airside past the security exit only opens once the tray is collected.
    // Manual walking only — auto-walk / J is the crew path and is never gated.
    const tf = this.o.mode === 'dep' && this.parts.term ? this.parts.term.flow : null;
    if (tf) {
      if (this._ckAt && this.time >= this._ckAt) { this._ckAt = 0; this.flow.crew = { flight: 'NF 412', role: 'CAPTAIN' }; this._showCrew(); this.onEvent && this.onEvent('checkedin'); }
      if (!this.auto) {
        const lp = this.parts.term.group.worldToLocal(this.pos.clone()), pl = this._plz, sec = tf.sec, F = this.flow;
        if (pl && Math.abs(lp.z - pl.z) < 0.6) { // a real step across the line (teleports never clamp)
          if (!F.tray && pl.z > sec.archZ && lp.z <= sec.archZ) for (let li = 0; li < sec.lanes.length; li++) { if (Math.abs(lp.x - sec.lanes[li].x) < 0.62) { const w = this.parts.term.group.localToWorld(new THREE.Vector3(lp.x, lp.y, sec.archZ + 0.42)); this.pos.x = w.x; this.pos.z = w.z; if (this.time - this._alarmAt > 2.5) { this._alarmAt = this.time; sec.archAlarm(li); } lp.z = sec.archZ + 0.42; break; } }
          if (!F.done && pl.z > sec.wallOut && lp.z <= sec.wallOut) for (let li = 0; li < sec.lanes.length; li++) { if (Math.abs(lp.x - sec.lanes[li].x) < 1.05) { const w = this.parts.term.group.localToWorld(new THREE.Vector3(lp.x, lp.y, sec.wallOut + 0.42)); this.pos.x = w.x; this.pos.z = w.z; lp.z = sec.wallOut + 0.42; break; } }
        }
        this._plz = { x: lp.x, z: lp.z };
        if (F.crew && F.tray && !F.arch) for (const L of sec.lanes) if (Math.abs(lp.x - L.x) < 0.62 && lp.z < sec.archZ - 0.3) { F.arch = true; break; }
        if (tag === 'hall' && !F.done) {
          const near = (pts, d) => pts.some(q => Math.hypot(lp.x - q.x, lp.z - q.z) < d);
          if (this._ckAt) this.prompt = 'Crew sign-in… one moment, captain';
          else if (!F.crew) this.prompt = near(tf.ck, 2.6) ? 'E  Crew check-in · sign in for your flight' : 'Crew check-in at the counters or kiosks — sign in, captain';
          else if (!F.tray) this.prompt = near(sec.lanes.map(L => L.divest), 2.2) ? 'E  Put your bag in a tray on the belt' : (lp.z < sec.wallIn + 6 ? 'Tray on the belt first, then walk through the arch' : 'Head to security · crew sign-in done');
          else if (!F.arch) this.prompt = 'Walk through the arch';
          else this.prompt = near(sec.lanes.map(L => L.collect), 2.2) ? 'E  Collect your tray' : 'Collect your tray at the end of the belt';
        }
      } else this._plz = null;
    }
    // [Stories era] standing by the story passenger: the hello prompt wins over the generic
    // hall guidance, but only while they are still waiting to board (bp.state 'wait').
    if (this.o.mode === 'dep' && this.storyFig && !this.storyMet && this.parts && this.parts.term) {
      const bp = this.storyFig.bp;
      if (!bp || bp.state === 'wait') {
        const lp = this.parts.term.group.worldToLocal(this.pos.clone());
        if (Math.hypot(lp.x - this.storyFig.x, lp.z - this.storyFig.z) < 2.4) this.prompt = 'E  Say hello to ' + (this.storyName || 'a passenger');
      }
    }
    // [Private charter] standing by the lead client on a charter departure: the meet
    // prompt, same shape as the story hello but for the person who booked the jet.
    if (this.o.mode === 'dep' && this.charterFig && !this.charterMet && this.parts && this.parts.term) {
      const bp = this.charterFig.bp;
      if (!bp || bp.state === 'wait') {
        const lp = this.parts.term.group.worldToLocal(this.pos.clone());
        if (Math.hypot(lp.x - this.charterFig.x, lp.z - this.charterFig.z) < 2.4) this.prompt = 'E  Meet ' + (this.charterName || 'your client');
      }
    }
    // [Crew conversations] standing by a working crew member (apron): the talk prompt,
    // computed by crewtalk.js in the main loop.
    if (this.crewPrompt) this.prompt = this.crewPrompt;
    // [Charter apron] standing by the lead client at the foot of the stairs: the meet
    // prompt, computed by charter.js in the main loop — over the crew chatter, under
    // the walk-around prompts (the gated task keeps the last word).
    if (this.charterPrompt) this.prompt = this.charterPrompt;
    // [Walk-around preflight] standing at a checkpoint (apron): the inspect / release
    // prompt, computed by walkaround.js in the main loop, wins while it is set — the
    // gated inspection must stay visible even where a crew member works the same spot.
    if (this.walkPrompt) this.prompt = this.walkPrompt;
    // [Walkable cities] standing at a shuttle stop (hall landside or the downtown
    // corner): the ride prompt, computed by citywalk.js in the main loop. The stops
    // sit clear of every other prompt spot, so this never masks a gated task.
    if (this.cityPrompt) this.prompt = this.cityPrompt;
  }
  interactFlow() { // E pressed on foot: run the terminal flow when it applies; true = the press was used
    const tf = this.o.mode === 'dep' && this.parts && this.parts.term ? this.parts.term.flow : null; if (!tf || this.auto) return false;
    const F = this.flow, sec = tf.sec, lp = this.parts.term.group.worldToLocal(this.pos.clone());
    if (this._ckAt) return true;
    if (!F.crew) { if (tf.ck.some(q => Math.hypot(lp.x - q.x, lp.z - q.z) < 2.4)) { this._ckAt = this.time + 1.4; return true; } return false; }
    if (!F.tray) { const li = sec.lanes.findIndex(L => Math.hypot(lp.x - L.divest.x, lp.z - L.divest.z) < 1.9); if (li >= 0) { F.tray = true; F.trayLane = li; sec.setPlayerTray(li); return true; } return false; }
    if (F.arch && !F.done) { const li = F.trayLane; if (li >= 0 && Math.hypot(lp.x - sec.lanes[li].collect.x, lp.z - sec.lanes[li].collect.z) < 1.9) { F.done = true; sec.clearPlayerTray(); return true; } }
    return false;
  }
  flowState() { const F = this.flow; return { crew: !!F.crew, tray: F.tray, arch: F.arch, done: F.done, lane: F.trayLane }; }
  _showCrew() { try { const old = document.getElementById('crewCard'); if (old) old.remove(); const oldPass = document.getElementById('passCard'); if (oldPass) oldPass.remove();
    const el = document.createElement('div'); el.id = 'crewCard';
    el.style.cssText = 'position:fixed;right:18px;top:64px;width:252px;background:#10161f;color:#eef2f6;border-radius:10px;box-shadow:0 10px 34px rgba(0,0,0,.45);font:12px/1.5 system-ui,sans-serif;padding:0 0 10px;overflow:hidden;opacity:0;transition:opacity .45s;pointer-events:none;z-index:60;border-top:3px solid #e07f2e';
    const gate = this.o.stand && this.o.stand.gateName ? this.o.stand.gateName : '—';
    el.innerHTML = '<div style="background:#0d2b4c;color:#fff;padding:7px 12px;font-weight:700;letter-spacing:.06em">NICOFOXHEART AIR <span style="float:right;font-weight:400;color:#e8a35c">CREW</span></div>'
      + '<div style="padding:8px 12px 0">CAPTAIN<br><b style="font-size:14px">CPT GRAHAM / NICOLAS</b></div>'
      + '<div style="padding:4px 12px 0">FLIGHT <b>NF 412</b> · ' + (this._destName || '') + '<br>REPORT TO GATE <b>' + gate + '</b></div>'
      + '<div style="padding:6px 12px 0;color:#7dc98a;font-weight:700">✓ SIGNED IN — through security, captain</div>';
    document.body.appendChild(el); requestAnimationFrame(() => { el.style.opacity = '1'; });
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 600); }, 7000);
  } catch (e) { } }
  _animate(dt, v) { // walk / run cycle phase driven by the real speed; stride starts and ends at a heel strike (the smallest pose change)
    const A = this.anim, p = this.av.p[0]; A.v += (v - A.v) * (1 - Math.exp(-dt * 8)); const s = A.v;
    const phase = () => ((A.t * A.a * 5.2 + p.seed) % TAU + TAU) % TAU;
    const rebase = (a, target) => { const k = a * 5.2, per = TAU / k; let tn = (target - p.seed) / k; tn += Math.ceil((A.t - tn) / per) * per; A.t = tn; A.a = a; p.speed = a; if (p._bt != null && p._bt > tn + 7) p._bt = tn + 1; }; // the clock only ever moves forward
    if (s > 0.22 || (p.mode === 'walk' && s > 0.08)) {
      const a = s > 2.35 || (A.a > 1.2 && s > 2.0) ? 1.35 : 1.1;
      if (p.mode !== 'walk') { rebase(a, Math.PI * 0.5); p.mode = 'walk'; } else if (a !== A.a) rebase(a, phase());
      const w = Math.min(a > 1.2 ? 9.8 : 8.4, TAU * s / (a > 1.2 ? 1.8 : 1.45)); A.t += dt * Math.max(0.35, w / (a * 5.2)); A.stop = 0;
    } else if (p.mode === 'walk') { A.stop += dt; const q = phase() % Math.PI; if (Math.abs(q - Math.PI * 0.5) < 0.3 || A.stop > 0.45) p.mode = 'stand'; else A.t += dt * 0.9; }
    else A.t += dt;
  }
  _loungeStep(dt) { // real boarding, lounge side: when the cabin calls a group, its figures rise, gather at
    // the podium, pause for the scan, then walk the gate door and the jet bridge; a figure that reaches the
    // aircraft door admits the next waiting cabin passenger, so the two crowds hand over one-for-one.
    const { term, cabin, Fp, Rr, D } = this.parts; if (!term) return; // [Charter apron] no lounge on an apron session — the bus feeds the cabin directly
    const figs = term.flightPax; if (!figs || !figs.length) return;
    const L = this.lounge || (this.lounge = { seen: 0, pts: null });
    if (!L.pts) { const lc = v => term.group.worldToLocal(v.clone()); L.pts = { fp: lc(Fp), rr: lc(Rr), d: lc(D) }; }
    const info = cabin.boardingInfo(), dx = term.doorX, F = term.F;
    if (info.group !== L.seen) { L.seen = info.group; let j = 0; for (const p of figs) { const bp = p.bp; if (bp && bp.group === info.group && bp.state === 'wait') { bp.goT = this.time + (j++) * 0.7; bp.scanAt = bp.goT + 4 + bp.order * 1.15; } } }
    // y tracks the leg's floor line: interpolated by the fraction of the leg's horizontal distance
    // covered, NOT converged to the endpoint height at walk speed — on the sloped jet bridge the old
    // rate-clamped lerp dropped figures to the far end's height within a second and they walked up to
    // ~1 m underneath the deck line (through the floor) for the rest of the segment.
    const move = (p, tx, ty, tz, sp) => { const ddx = tx - p.x, ddz = tz - p.z, d = Math.hypot(ddx, ddz); const bp = p.bp;
      if (!bp._mv || bp._mv[0] !== tx || bp._mv[1] !== ty || bp._mv[2] !== tz) bp._mv = [tx, ty, tz, p.y, Math.max(d, 1e-4)];
      p.y = ty + (bp._mv[3] - ty) * Math.min(1, d / bp._mv[4]);
      if (d < 0.12) { p.x = tx; p.z = tz; p.y = ty; return true; } const s = Math.min(d, sp * dt); p.x += ddx / d * s; p.z += ddz / d * s; p.yaw = Math.atan2(ddx, ddz); p.mode = 'walk'; return false; };
    for (const p of figs) { const bp = p.bp; if (!bp || bp.state === 'gone') continue;
      if (bp.state === 'wait') { if (bp.goT != null && this.time >= bp.goT) { bp.state = 'go'; bp.leg = 0; p.mode = 'stand'; p.speed = 1.15; } continue; }
      if (bp.state === 'scan') { p.mode = 'stand'; p.yaw = Math.PI; if (this.time >= bp.scanEnd) { bp.state = 'go'; bp.leg = 3; } continue; }
      // 'go' legs: 0 across the back of the lounge → 1 down the bench-free gate gap to the queue → 2 podium
      // scan → 3 gate door → 4/5/6 the jet bridge (façade point, rotunda, aircraft door)
      const lane = (bp.order % 2 ? 0.6 : -0.6), row = Math.floor(bp.order / 2) % 4 * 0.55;
      if (bp.leg === 0) { if (move(p, dx + 7 + lane, F, 13.9, 1.25)) bp.leg = 1; }
      else if (bp.leg === 1) { if (move(p, dx + 7 + lane, F, 5.6 + row, 1.2)) { bp.leg = 2; p.mode = 'stand'; } }
      else if (bp.leg === 2) { if (this.time < bp.scanAt) { p.mode = 'stand'; p.act = 'idle'; } else if (move(p, dx + 7 + lane * 0.4, F, 3.05, 1.1)) { bp.state = 'scan'; bp.scanEnd = this.time + 1.25; p.mode = 'stand'; } }
      else if (bp.leg === 3) { if (move(p, dx, F, 1.3, 1.2)) { if (this.stairsBus) { bp.state = 'gone'; p.hidden = true; } else bp.leg = 4; } } // [Stairs + bus] charter clients go down to the bus here — stairsbus.js counts them off the lounge crowd and admits them at the aircraft door
      else if (bp.leg === 4) { if (move(p, L.pts.fp.x, L.pts.fp.y, L.pts.fp.z, 1.1)) bp.leg = 5; }
      else if (bp.leg === 5) { if (move(p, L.pts.rr.x, L.pts.rr.y, L.pts.rr.z, 1.0)) bp.leg = 6; }
      else if (bp.leg === 6) { if (move(p, L.pts.d.x, L.pts.d.y, L.pts.d.z, 1.0)) { bp.state = 'gone'; p.hidden = true; cabin.admitNext(); } } }
  }
  autoWalk(pts) { let bi = 0, bd = 1e9; pts.forEach((q, i) => { const d = Math.hypot(q.x - this.pos.x, q.z - this.pos.z) + Math.abs(q.y - this.pos.y) * 20; if (d < bd) { bd = d; bi = i; } }); this.auto = { pts, i: bi, done: false }; }
}
