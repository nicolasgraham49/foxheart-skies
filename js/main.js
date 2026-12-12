// Foxheart Skies — boot, world management, game loop, cameras, UI and test hooks.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { World, loadWorld, Geo, airportGeometry, search, nearestAirports, haversine, sunPosition, sunTimes, tzFor, fmtTime, ilsFreq, FT, KT, NM, D2R, R2D } from './data.js';
import { Sky, ATM } from './sky.js';
import { Terrain, City, genericSurroundings } from './terrain.js';
import { REGIONS, FEATURED_INFO, climateFor } from './surroundings.js';
import { identityFor } from './env-identity.js';
import { buildAirport, ilsFor, ilsDeviation, LIGHT_U } from './airport.js';
import { buildAircraft, animateAircraft, foxHeart, DIM } from './aircraft.js';
import { LIVERIES, savedLivery, saveLivery } from './ac-livery.js';
import { FDM, FLAPS } from './fdm.js';
import { Displays, drawHUD } from './cockpit.js';
import { buildCockpit, COCKPIT_EYE } from './flightdeck.js';
import { Systems } from './systems.js';
import { Pad, BTN, ACTIONS, glyph, btnName } from './gamepad.js';
import { Audio } from './audio.js';
import { Traffic } from './traffic.js';
import { ATC, facility, DEST_DEFAULT, SHORT, REGION_CS } from './atc.js';
import { FingersEngine, AIR_FACILITY, FRAG, seedPilot } from './env-fingers.js'; // [Era Four · FINGERS S1] free-talk radio on 123.45
import { OnFoot } from './onfoot.js';
import { PA, PA_LINES, PA_EMERG } from './pa.js';
import { Failures, FAILS } from './failures.js';
import { Rescue } from './rescue.js';
import { Speech } from './speech.js';
import { GroundCrew } from './groundcrew.js';
import { LandingAids, fdGuide } from './landing.js';
import { NavPlan, fmtEte, fmtClock } from './navmap.js';
import { Music, moodFor } from './music.js';
import * as Stories from './stories.js';
import * as CrewTalk from './crewtalk.js';
import * as Neighbours from './neighbours.js'; // [RAMP LIFE Phase 5] living airport: neighbour turns at KTPA stands 6/8
import * as CrewVoice from './crewvoice.js'; // [RAMP LIFE Phase 3] spoken ramp voices + ambience
import * as RealTime from './realtime.js'; // [Real Time] sim clock follows the player's clock
import * as RealWeather from './realweather.js'; // [Real Weather] the airport's actual sky (Open-Meteo, keyless)
import * as Charter from './charter.js';
import * as Walkaround from './walkaround.js';
import * as StairsBus from './stairsbus.js'; // [Stairs + bus] PJ-1 charter ops: stair truck + apron bus, no jet bridge
import * as CityWalk from './citywalk.js';
import { GFX, setMsaaActive } from './gfx.js';
import { PeopleHD } from './ppl-core.js';
import { ServicePanel } from './env-svcpanel.js';
import { Stand7, homeStand } from './env-stand7.js';
import { Signature } from './env-signature.js'; // [Home Field 1a] Stand 7 at KTPA: the conducted ramp sequence
import { buildCabin, applyCabinType } from './interiors.js';
import { TYPES, currentType, savedType, saveType, applyType, setFlightPax } from './ac-types.js';
import { rng } from './terrain.js';
import { buildCopilot } from './ppl-crew.js';
import { buildPlanet, drawWorldMap } from './wld-planet.js';
import { Hood, setHood, hoodUniforms, styleFor, gridAngleFor, hullDist, densAt, HOOD, roadUniforms } from './wld-hood.js';
import { Roads } from './wld-roads.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const errors = []; window.addEventListener('error', e => errors.push(String(e.message))); window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
const store = { get(k, d) { try { const v = localStorage.getItem('foxheart.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('foxheart.' + k, JSON.stringify(v)); } catch (e) { } } };
const settings = Object.assign({ quality: 'high', res: 'auto', units: 'aviation', law: 'fbw', invert: '0', mouseSens: 1, vol: 0.7, voice: true, hud: true, padAssist: 'easy', padSens: 1, padDz: 0.15, padInvert: '0', cabinLights: 'auto', padRumble: true, failRand: 'off', extHud: 'min', music: true, musicVol: 0.5, termMusic: true }, store.get('settings', {}));
const TODAY = new Date(Date.UTC(2026, 9, 27));

// ---------------------------------------------------------------- renderer
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = settings.quality !== 'low'; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.15, 420000);
let composer, bloom, renderPass, renderScale = 1, dprBase = Math.min(devicePixelRatio || 1, 1.5);
// [Black screen fix] High/Ultra pitch-black on the owner's real GPU (Nov 7 + Nov 9 reports;
// Medium fine). Attempt 1 (9 Nov) made the composer self-healing: a boot probe rendered a
// known-bright scene (white background + a MeshBasicMaterial white plane) through the real
// composer and, on failure, rebuilt without MSAA, else fell back to direct rendering.
// ATTEMPT 2 (11 Nov): attempt 1 did NOT fix the owner's machine. His __sim.gfx() read
// { composerOk: true, samples: 4, msaa: true, probe: [{ ok: true, mx: 226, mean: 226 }] } —
// the probe PASSED on his real GPU while the real scene still composited black everywhere
// on High/Ultra (Medium, samples: 0, stayed fine; Ctrl+F5 confirmed). The toy probe scene
// cannot see the real scene's failure factors — the full material set, logarithmic depth at
// real depth ranges, shadows, and the multisampled half-float resolve under load on
// ANGLE/D3D. DETECTION CANNOT BE TRUSTED HERE, so attempt 2 removes the dangerous path
// instead: the composer target is built with samples: 0 on EVERY tier — the exact
// configuration Medium already proves on the owner's machine. HalfFloat stays (bloom
// quality unchanged); shadow sizes, bloom, draw distances and all other tier differences
// are untouched. Edge quality on high/ultra comes from an FXAA pass instead of MSAA: FXAA
// is an LDR algorithm (its luminance weights assume display-referred values), so per the
// three r160 guidance it sits AFTER OutputPass (tone mapping + sRGB) as the last pass,
// sampling the tone-mapped buffer; its resolution uniform is maintained in applyRes.
// Medium/low keep today's chain exactly (no FXAA there). The attempt-1 probe + direct-
// render net remain as a second line of defence: they now guard the samples:0 chain —
// if even that probe fails, the frame loop renders directly rather than showing black.
// The verdict is published via gfx.js: setMsaaActive reports false on every tier now, so
// the people alpha-to-coverage cut follows to the plain 0.5 alpha test (Medium behaviour).
let composerOk = true, composerSamples = 0; const probeLog = [];
let fxaaPass = null;
function buildComposer(samples) {
  if (composer) { try { composer.renderTarget1.dispose(); composer.renderTarget2.dispose(); } catch (e) { } }
  const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples });
  composer = new EffectComposer(renderer, rt);
  renderPass = new RenderPass(scene, camera); composer.addPass(renderPass);
  bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.32, 0.55, 1.0); bloom.enabled = settings.quality !== 'low';
  composer.addPass(bloom); composer.addPass(new OutputPass());
  fxaaPass = null;
  if (settings.quality === 'high' || settings.quality === 'ultra') { // [Black screen fix — attempt 2] FXAA replaces the removed MSAA on high/ultra only
    fxaaPass = new ShaderPass(FXAAShader);
    composer.addPass(fxaaPass);
  }
  composerSamples = samples;
  applyRes();
}
const _probeScene = new THREE.Scene(); const _probeCam = new THREE.PerspectiveCamera(55, 1, 0.1, 10);
const _probeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
{ const m = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), _probeMat); m.position.z = -2; _probeScene.add(m); _probeScene.background = new THREE.Color(0xffffff); }
function probeComposer(attempt) { // one frame of a known-bright scene through the REAL composer, read back from the canvas synchronously
  try {
    const test = store.get('gfxtest', ''); // harness-only seam: 'blackprobe' = the first probe reads black, 'blackalways' = every probe reads black
    const dark = test === 'blackalways' || (test === 'blackprobe' && attempt === 0);
    _probeScene.background.setRGB(dark ? 0 : 1, dark ? 0 : 1, dark ? 0 : 1); _probeMat.color.setRGB(dark ? 0 : 1, dark ? 0 : 1, dark ? 0 : 1);
    const sv = renderPass.scene, sc = renderPass.camera;
    renderPass.scene = _probeScene; renderPass.camera = _probeCam;
    composer.render(0);
    renderPass.scene = sv; renderPass.camera = sc;
    const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, n = 16, buf = new Uint8Array(n * n * 4);
    gl.readPixels((w >> 1) - (n >> 1), (h >> 1) - (n >> 1), n, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let mx = 0, sum = 0; for (let i = 0; i < buf.length; i += 4) { const v = Math.max(buf[i], buf[i + 1], buf[i + 2]); if (v > mx) mx = v; sum += v; }
    const mean = sum / (n * n);
    return { ok: mx > 24 && mean > 8, mx, mean: +mean.toFixed(1) };
  } catch (e) { return { ok: false, mx: 0, mean: 0, err: String((e && e.message) || e) }; }
}
function setupComposer() {
  // [Black screen fix — attempt 2] samples: 0 on EVERY tier by design (see the block
  // above): the multisampled target is gone, not detected-and-avoided. The probe remains
  // as the second net — if even the samples:0 chain reads black at boot, composerOk goes
  // false and the frame loop renders direct rather than showing a black canvas.
  const want = 0;
  buildComposer(want);
  const p = probeComposer(0); probeLog.push({ samples: want, ...p });
  composerOk = p.ok; GFX.composer = composerOk;
  setMsaaActive(composerOk && composerSamples > 0); // always false now (samples 0) — people uACut follows to the 0.5 alpha test
  if (!composerOk) console.warn('[gfx] composer probe failed — rendering direct (no post) rather than black. probe:', JSON.stringify(probeLog));
}
function targetScale() { const r = settings.res; return r === 'auto' ? renderScale : +r * (settings.quality === 'low' ? 0.75 : 1); }
function applyRes() {
  const pr = dprBase * (settings.res === 'auto' ? renderScale : targetScale());
  renderer.setPixelRatio(pr); renderer.setSize(innerWidth, innerHeight, false); composer.setPixelRatio(pr); composer.setSize(innerWidth, innerHeight);
  if (fxaaPass) fxaaPass.uniforms.resolution.value.set(1 / (innerWidth * pr), 1 / (innerHeight * pr)); // [Black screen fix — attempt 2] FXAA texel size tracks the composer buffer
  LIGHT_U.uPx.value = pr; const hc = $('#hudc'); hc.width = innerWidth * Math.min(devicePixelRatio, 2); hc.height = innerHeight * Math.min(devicePixelRatio, 2);
}
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); applyRes(); });

// ---------------------------------------------------------------- systems
let sky = new Sky(renderer, scene, settings.quality);
let terrain = new Terrain(scene, settings.quality);
let city = new City(scene, settings.quality);
const hood = new Hood(scene, settings.quality); // neighbourhoods near the camera (wld-hood.js)
const roads = new Roads(scene, settings.quality); // highway, interchange, access road and traffic (wld-roads.js)
// [Aircraft types] install the selected type BEFORE anything builds from the shape state:
// hull curves/doors/gear (ac-shape), DIM, the cabin seat map and the flight-deck offset.
const TYPE = applyType(savedType().id); Object.assign(DIM, TYPE.dim); applyCabinType(TYPE.cabin);
COCKPIT_EYE.z += TYPE.deckDz; COCKPIT_EYE.y += (TYPE.deckDy || 0); // [PJ-1 cockpit fix] vertical deck fit (see ac-types pjet note)
const aircraft = buildAircraft(settings.quality); scene.add(aircraft);
const displays = new Displays();
let cockpit = new THREE.Group(); cockpit.userData = { screens: [] }; cockpit.visible = false; aircraft.add(cockpit); // the real flight deck is built at boot, once fonts are in
const sys = new Systems();
// gamepad: radial dead zone 0.15 + expo 0.5; the browser only exposes a pad after one of its buttons is pressed
const pad = new Pad(); Object.assign(pad.cfg, { dz: settings.padDz ?? 0.15, expo: 0.5, sens: settings.padSens ?? 1, rumble: settings.padRumble !== false, map: settings.padMap || {} });
pad.onConnect = p => { const x = /xbox|xinput|045e/i.test(p.id); toast((x ? 'Xbox controller connected' : 'Controller connected') + (p.standard ? '' : '. Its buttons are not in the standard layout, so some may differ.'), 4500); padStatus(); padHelpUntil = p.t + 12; };
pad.onDisconnect = () => { toast('Controller disconnected'); padStatus(); };
function padStatus() { const t = pad.gp ? ((/xbox|xinput|045e/i.test(pad.id) ? 'Xbox controller' : 'Controller') + ' connected' + (pad.standard ? '' : ' (non-standard layout)')) : 'Using an Xbox controller? Press any button on it to connect it.'; for (const el of document.querySelectorAll('.padhint')) { el.textContent = t; el.classList.toggle('on', !!pad.gp); } }
const fdm = new FDM(); fdm.law = settings.law;
const audio = new Audio(); audio.vol = settings.vol; audio.voice = settings.voice;
const music = new Music(audio); music.on = settings.music !== false; music.vol = settings.musicVol ?? 0.5; music.term = settings.termMusic !== false;
const traffic = new Traffic(scene);
const atc = new ATC(audio);
const foot = new OnFoot(scene, camera, aircraft, audio);
foot.camMode = settings.footCam === 'first' ? 'first' : 'third'; foot.camDist = settings.footZoom || 3.2; // on foot: third person by default (V / pad View or RS click), saved
function toggleFootCam() { foot.setCamMode(foot.thirdPerson ? 'first' : 'third'); settings.footCam = foot.camMode; store.set('settings', settings); toast(foot.thirdPerson ? 'Third person · mouse or right stick orbits, wheel zooms' : 'First person', 2200); }
const crew = new GroundCrew(scene); // tug, chocks, cones, GPU and ramp crew at the stand
crew.autoServices = settings.autoTurn ?? true; // ground services: automatic turnaround, or call / dismiss each one (I / GND / PA panel)
const svcPanel = ServicePanel(crew, { toast, onAuto: v => { settings.autoTurn = v; store.set('settings', settings); } });
const stand7 = new Stand7(crew, { toast, scene, ground, openClassic: () => svcPanel.toggle(true) }); // [Home Field 1a]
const sig = new Signature(stand7, fdm, { toast, scene, ground }); // [Home Field 1b] the load sheet: ULD placement, the balance needle, the signature — Stand 7 only
stand7.onLoad = () => sig.toggle(true);
function toggleSvc(v) { // [Home Field 1a] at Stand 7 the GND key opens the Ramp Sequence panel instead (the classic panel stays reachable from its footer)
  if (stand7.active && !svcPanel.open) { const o = v ?? !stand7.open; if (o) { if (radioOpen) toggleRadio(false); if (paOpen) togglePA(false); } stand7.toggle(o); return; }
  const o = v ?? !svcPanel.open; if (o) { if (radioOpen) toggleRadio(false); if (paOpen) togglePA(false); } svcPanel.toggle(o); }
const aids = new LandingAids(scene); // PAPI lights beside the touchdown zone
const pa = new PA(audio);
// one speech queue for PA, ATC, ATIS, chatter and callouts, with subtitles and a PA-live indicator
const speech = new Speech(); atc.speech = speech; pa.speech = speech; audio.speech = speech;
CrewVoice.init({ speech, audio, muted: () => settings.voice === false }); // [RAMP LIFE Phase 3] crew voices ride the shared speech queue (never over PA/ATC); the global voice toggle mutes them too
let subT = null;
speech.on((ev, it) => {
  if (it && it.channel === 'pa') { if (ev === 'start') music.duck(true); else if (ev === 'end' || ev === 'silent') music.duck(false); } // music dips under cabin announcements
  if (ev === 'start' && it && it.channel === 'atc' && /· FO/.test(it.o.who || '')) foGesture(foGestureFor(it.o.display || it.o.text)); // the FO sets what he reads back
  const el = $('#subs'); if (!el) return;
  if (ev === 'start' && it.channel !== 'gpws' && it.channel !== 'ramp') { el.className = it.channel === 'pa' ? 'pa' : (it.channel === 'chatter' || it.channel === 'atis') ? 'oth' : ''; el.innerHTML = `<b>${esc(it.o.who || '')}</b>${esc(it.o.display || it.o.text || '')}`; el.style.opacity = 1; clearTimeout(subT);
    if (!speech.canSpeak() && !W.speechNote && it.o.mute !== true) { W.speechNote = true; toast('No speech voice is available in this browser, so announcements and ATC are shown as subtitles.', 7000); } }
  if (ev === 'end' && it.channel !== 'gpws' && it.channel !== 'ramp') { clearTimeout(subT); subT = setTimeout(() => { if (!speech.cur || speech.cur.channel === 'gpws') el.style.opacity = 0; }, 1800); }
  if (ev === 'silent' && !W.speechNote) { W.speechNote = true; toast('Speech is silent in this browser, so announcements and ATC are shown as subtitles.', 7000); }
  const live = $('#paLive'); if (live) live.hidden = !speech.busyWith('pa');
});
// failures, emergencies and the rescue services (failures.js, rescue.js); the first officer's checklist voice goes through the speech manager
const rescue = new Rescue(scene);
// first officer in the right seat (ppl-crew.js): built at boot, drawn while the flight deck is visible; reaches for the
// overhead / pedestal / FCU / glareshield on checklist and ECAM actions, readbacks, the start sequence, flaps and gear
let fo = null; const _foCam = new THREE.Vector3(), _foT = { last: -9 };
function foGesture(name) { if (!fo || !name) return; const t = performance.now() / 1000; if (t - _foT.last < 1.9) return; _foT.last = t; fo.gesture(name); }
function foGestureFor(text) { const s = String(text || ''); if (/master|thrust|lever|idle|flap|spoiler|speed ?brake|park|radio|frequency|contact|squawk|transponder/i.test(s)) return 'pedestal'; if (/heading|altitude|flight level|climb|descend|knots|speed|maintain|direct/i.test(s)) return 'fcu'; if (/pump|gen|bleed|pack|fire|agent|apu|hyd|fuel|elec|bat|ptu|ignition|seat ?belt|light/i.test(s)) return 'overhead'; if (/gear|e ?c ?a ?m|checklist|clear/i.test(s)) return 'glareshield'; return null; }
function foStep(dt) { if (!fo) return;
  if (W._foFl !== fdm.flapIdx || W._foGr !== fdm.gearDown) { if (W._foFl != null && W.started && !W.menuMode) foGesture(W._foGr !== fdm.gearDown ? 'glareshield' : 'pedestal'); W._foFl = fdm.flapIdx; W._foGr = fdm.gearDown; }
  const v = deckVisible(); if (!v) { fo.object3d.visible = false; return; }
  aircraft.updateMatrixWorld(); const camL = aircraft.worldToLocal(_foCam.copy(camera.position));
  // [Playtest2] near-camera guard: the FO's head anchor in aircraft frame is ~(0.56, 1.12, -15.36); if any camera
  // (deck eye at a wide FOV, a dragged look, the on-foot eye in the deck) comes within 0.55 m of it, the frame fills
  // with the inside of his head model — the owner's Panama cockpit shot. Fade him out inside that radius instead;
  // at every normal viewing distance he is fully visible, design unchanged.
  const headD = Math.hypot(camL.x - 0.56, camL.y - 1.12, camL.z + 15.36);
  fo.object3d.visible = headD > 0.55; if (!fo.object3d.visible) return;
  fo.update(W.paused ? 0 : dt, { exposure: sky.exposure, camPos: camL }); }
// the FO's interphone callouts speak the language the captain is currently flying with (atc.foCall — the
// bilingual-pilot resolution, facility language under 'local', the 'es'/'en' preference otherwise): the
// gesture is still read off the English original, the spoken + displayed text is the localized pair, the
// voice comes from that language's crew pool and the locale is passed as the accent request, exactly like
// atc.say's ME transmissions — so a language with no installed voice goes out lang-only, never silent.
function foSay(text) { foGesture(foGestureFor(text) || 'glareshield'); const c = atc.foCall(text); speech.say({ channel: 'crew', text: c.s, display: c.d, who: 'FO', voice: () => atc.voiceFor('ME', null, null, c.lg), lang: c.lg === 'ko' ? 'ko-KR' : c.lg === 'es' ? 'es-ES' : c.lg === 'ja' ? 'ja-JP' : 'en-US', accent: c.lg !== 'en' ? [c.lg] : undefined, rate: 1.12, pitch: 0.94, volume: Math.min(1, audio.vol + 0.2), mute: audio.voice === false, maxWait: 15 }); }
// [Crew voices] the purser on the interphone: cabin-crew calls to the flight deck ride the
// same crew channel as the FO's callouts (speech.js — priority just under the PA), spoken in
// the purser's own voice: pa.voiceFor('en') at the PA's cabin-crew pitch (pa.js, who 'crew').
// EN primary, like the PA lines — these are the captain's airline's own crew.
function cabSay(text) { speech.say({ channel: 'crew', text, display: text, who: 'PURSER', voice: () => pa.voiceFor('en'), lang: 'en-US', rate: 1.0, pitch: 1.15, volume: Math.min(1, audio.vol + 0.2), mute: audio.voice === false, maxWait: 15 }); }
const fails = new Failures({ fdm, sys, audio, say: foSay, toast: t => toast(t, 4500), pa: id => paSay(id), assist: () => fdm.assist, onAlert: F => toast(F.title + (F.c === 'r' ? ' · master warning' : ' · master caution'), 4000) });
function rescueDispatch() { if (!W.started || W.menuMode) return; const b = W.primary; const c = b ? new THREE.Vector3(b.x + (b.geom.cx || 0), 0, b.z + (b.geom.cz || 0)) : fdm.pos.clone(); const d = c.sub(fdm.pos).setY(0); if (d.lengthSq() < 1) d.set(1, 0, 0); const from = fdm.pos.clone().addScaledVector(d.normalize(), 520); from.y = ground(from.x, from.z).h;
  aircraft.updateMatrixWorld(true); rescue.dispatch(from, sys.fire[0].on || sys.fire[1].on); if (!W.rescueT) { W.rescueT = W.simTime; toast('Airport fire and rescue are on their way.', 4000); } }
function emergencyStep(dt) { // scraping noise on a belly slide; the rescue services roll once an emergency landing has stopped
  if (fdm.scrape > 3) { W.scrT = (W.scrT || 0) - dt; if (W.scrT <= 0) { W.scrT = 0.3; audio.noiseHit(0.45, 2600 + Math.random() * 900, 800, Math.min(0.22, fdm.scrape / 110)); } }
  if (fdm.onGround && fdm.td && !W.emerStop && Math.hypot(fdm.vel.x, fdm.vel.z) < 3 * KT && (fdm.belly || sys.fire[0].on || sys.fire[1].on || atc.flags.emer || W.damage)) { W.emerStop = true; rescueDispatch(); if (fdm.belly) { Object.assign(sys.sw, { master1: false, master2: false }); foSay('We have stopped. Engines are off. Evacuate the aircraft?'); } }
}
// ---------------------------------------------------------------- [Era Four · Hard landings]
// Owner directive (Nov 23): "this is not a kids game, I need some umph." A hard
// landing is no longer a popup and a shrug — it damages the jet, scaled by the
// touchdown sink rate the score path already computes, and the emergency
// services come to the aircraft where it stopped. There is NO hard-landing
// dialog: the FDM's old 'Hard landing beyond structural limits' crash (which
// fed showCrash) is gone from fdm.js, and a WRECKED arrival (tier 2/3) never
// shows the #result overlay — the landing is still scored and logged exactly
// as before (showScore), and the trip still closes through finishTrip's
// bookkeeping, in place, with the response on scene. A tier 1 arrival is the
// exception since the leeway pass below: she finishes the trip at the gate
// like any other arrival, hard landing and all.
// [Leeway — Nicolas's call, Nov 29] the original tiers (600/850/1150) called a
// firm 3°-glidepath arrival flown without a big flare (~600-750 fpm, on the
// centreline, in the zone) a bent-gear trip-ender — too strict for his game.
// Tiers raised ~1.5×, and tier 1 no longer ends the trip on the runway: only
// a genuinely violent arrival earns the gear-off emergency he describes.
//   tier 1 · HARD        > 900 fpm — bent gear, smoke, she sits crooked, but
//                          she can LIMP to the gate under a ~10 kt taxi
//                          governor; ARFF rolls and follows her in.
//   tier 2 · SEVERE      > 1250 fpm — gear collapsed, ENG 1 FIRE through the
//                          existing failures system (flames + smoke, foam),
//                          engines shut down at the stop, evacuation, ARFF.
//   tier 3 · DESTRUCTIVE > 1650 fpm — both engines burning, explosion burst
//                          on impact, wreck tilt, evacuation, ARFF.
function hardTierFor(fpm) { return fpm > 1650 ? 3 : fpm > 1250 ? 2 : fpm > 900 ? 1 : 0; }
function applyHardLanding(fpm) {
  const tier = hardTierFor(fpm); if (!tier || W.damage) return;
  const D = W.damage = { tier, fpm, gear: tier === 1 ? 'bent' : 'collapsed', smoke: true, fire: tier >= 2, exploded: tier === 3, dispatched: false, stopped: false, ended: false, stopT: 0, endAt: 0, t: W.simTime, offField: !ground(fdm.pos.x, fdm.pos.z).apt }; // [Evac] offField: the touchdown sits outside every built airport's ground zone (ground().apt is the sim's own word for "on an airport") — a field, not a field airport. It decides the tier-1 fork in damageStep: limp to a gate on-airport, evacuate in place off-field
  fdm.gearDamage = tier; // [Gear-off slide] tier >= 2: the FDM reads this and tears the gear off — the rollout becomes a real belly slide (scrape, sparks, belly friction) into the same stop damageStep closes in place
  aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true);
  if (tier === 3) { rescue.burst(aircraft); audio.thump(1); pad.rumble(1, 1, 900); }
  if (D.fire) { if (!fails.has('fire1')) fails.trigger('fire', { eng: 0 }); if (tier === 3 && !fails.has('fire2')) fails.trigger('fire', { eng: 1 }); W.foam = true; }
  rescueDispatch(); D.dispatched = rescue.trucks.length > 0;
  toast(tier === 3 ? 'Impact — she is down and burning. Fire crews are rolling.' : tier === 2 ? 'Severe landing — gear collapsed, engine fire. Emergency services are rolling.' : 'Hard landing — gear bent and smoking. Limp her to the gate, slow and gentle.', 6000);
}
function damageStep(dt) { // a WRECKED jet (tier 2/3) cannot taxi to a gate: brakes
  // bite, the fire tiers shut down at the stop, the evacuation runs, and once
  // the response has staged (or a long grace has passed) the trip closes IN
  // PLACE through finishTrip — no gate, no jet bridge, no walk-out. Tier 1 is
  // the leeway exception (Nov 29): bent gear only — no brake bite, no forced
  // stop; a ground-speed governor keeps her at a ~10 kt limp (taxi thrust
  // capped, brakes riding her down past it), ARFF follows her to the gate
  // (the trucks' slots track the airframe), and the trip completes through
  // the normal parkAtGate path. [Evac] OFF-FIELD tier 1 is the exception to
  // the exception: there is no gate out in a field, so she is brought to a
  // stop and evacuated in place (below) — the playtest gap where a bent-gear
  // jet sat in a field short of the field with a full cabin forever.
  const D = W.damage; if (!D) return;
  if (D.tier === 1) {
    if (fdm.onGround && !D.offField) { fdm.tl = Math.min(fdm.tl, 0.4); const gs1 = Math.hypot(fdm.vel.x, fdm.vel.z) / KT; if (gs1 > 10) fdm.brake = Math.max(fdm.brake, gs1 > 13 ? 0.85 : 0.5); }
    if (fdm.onGround && D.offField && !D.ended) { fdm.tl = Math.min(fdm.tl, 0.4); const gs0 = Math.hypot(fdm.vel.x, fdm.vel.z) / KT; if (gs0 < 12) fdm.brake = Math.max(fdm.brake, 0.6); } // [Evac] no limp in a field: thrust capped, brakes bring her to a stop
    if (!D.dispatched && fdm.onGround) { rescueDispatch(); D.dispatched = rescue.trucks.length > 0; }
    if (D.offField) { // [Evac] stopped + scored off-field: the evacuation runs ON ITS OWN after a short beat, and the trip closes in place once the response has staged AND the cabin is empty (or the long grace expires)
      const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT;
      if (fdm.onGround && gs < 2) D.stopT += dt; else D.stopT = 0;
      if (!D.ended && D.stopT > 3 && W.scored) { D.ended = true; D.stopped = true; D.endAt = W.simTime + 90; if (!W.evac) evacuate(); }
      if (D.ended && !W.tripDone) { const cab = cabinObj(); const cabDone = !cab || !cab.evacInfo || cab.evacInfo().done; if (((rescue.trucks.length && rescue.trucks.every(t => t.parked)) && cabDone) || W.simTime > D.endAt) finishTrip(); }
    }
    return;
  }
  if (fdm.onGround) { fdm.brake = Math.max(fdm.brake, 1); fdm.tl = Math.min(fdm.tl, 0.05); }
  if (!D.dispatched && fdm.onGround) { rescueDispatch(); D.dispatched = rescue.trucks.length > 0; }
  const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT;
  if (fdm.onGround && gs < 2) { D.stopT += dt; fdm.parkBrake = true; if (D.tier >= 2) fdm.engRun = [false, false]; } else D.stopT = 0;
  if (!D.ended && D.stopT > 2 && W.scored) { D.ended = true; D.stopped = true; if (D.tier >= 2 && !W.evac) evacuate(); D.endAt = W.simTime + 90; }
  if (D.ended && !W.tripDone && ((rescue.trucks.length && rescue.trucks.every(t => t.parked)) || W.simTime > D.endAt)) finishTrip();
}
function evacuate() { if (W.evac) return; W.evac = true; Object.assign(sys.sw, { master1: false, master2: false }); fdm.engRun = [false, false]; fdm.parkBrake = true; paSay('evac'); aircraft.updateMatrixWorld(true); rescue.evacuate(aircraft, !!fdm.belly); const cab = ensureCabin(); if (cab && cab.evacuate) cab.evacuate(); rescueDispatch(); W.foam = true; toast('Evacuation: slides are inflating and passengers are leaving the aircraft.', 6000); } // [Evac] the cabin empties too (interiors.js rush for the door, driven by cabinStep) — the slides are not out on a cabin still full of seated passengers
let taxiLine = null;
const airportsRoot = new THREE.Group(); scene.add(airportsRoot);
// blob shadow
const blobTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'); const g = x.createRadialGradient(64, 64, 4, 64, 64, 62); g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c); })();
const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false })); blob.renderOrder = 4; scene.add(blob);

const W = { geo: new Geo(0, 0), apt: null, built: [], primary: null, ils: null, end: null, mode: 'free', cfg: null, tod: 1080, realTime: false, realWx: false, realWxReport: null, wx: 'clear', wind: new THREE.Vector3(), windFrom: 270, windKt: 6, gust: 0, wet: { value: 0 }, route: null, navs: [], timeAccel: 1, paused: false, view: 'chase', simTime: 0, lastTD: null, scored: false, started: false, menuMode: true };
const nav = new NavPlan(); // flight plan for the map + HUD strip (navmap.js); a future divert pass calls nav.setDivert(apt)

// ---------------------------------------------------------------- world construction
function nearestAnywhere(lat, lon) { let best = null, bd = 1e18; for (const a of World.airports) { const d = haversine(lat, lon, a.lat, a.lon); if (d < bd && a.runways.length) { bd = d; best = a; } } return best; }
const fmtLL = (lat, lon) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
function aptPos(A) { return new THREE.Vector3(W.geo.x(A.lon), airportGeometry(A).elev, W.geo.z(A.lat)); }
function buildWorldAt(lat, lon, primaryApt) {
  W.geo = new Geo(lat, lon);
  for (const e of W.built) dropAirport(e, true); airportsRoot.clear(); W.built = [];
  const near = FLY_ANYWHERE ? nearestAirports(lat, lon, STREAM.loadR, STREAM.max) : nearestAirports(lat, lon, 95000, 14);
  if (primaryApt && !near.includes(primaryApt)) near.unshift(primaryApt);
  for (const A of near) {
    if (!airportGeometry(A).runways.length) continue;
    const full = A === primaryApt || (!primaryApt && W.built.length === 0) || haversine(lat, lon, A.lat, A.lon) < 12000;
    W.built.push(builtEntry(A, full));
  }
  W.primary = W.built.find(b => b.apt === primaryApt) || W.built[0] || null;
  terrainAround(lat, lon, false);
  setupHood(lat, lon, primaryApt);
  roads.build({ b: W.primary, heightAt: (x, z) => terrain.heightAt(x, z), hullDist, dens: densAt, hull: HOOD.hull, us: W.primary?.apt?.cc === 'US', lampCol: /uk|eu|asia/.test(HOOD.style) ? [0.85, 0.9, 1] : [1, 0.7, 0.4] });
  roadUniforms(terrain.uniforms, roads.shaderCorridors()); city.extraBlocked = (x, z) => roads.near(x, z) < 16;
  city.build(terrain, W.geo, 0, 0, FLY_ANYWHERE ? aptZones() : legacyZones()); W.cityLL = { lat, lon }; city.group.position.set(0, 0, 0);
  { const others = legacyZones().slice(1); hood.setup({ heightAt: (x, z) => terrain.heightAt(x, z), blocked: (x, z) => hullDist(x, z) > -24 || others.some(a => Math.hypot(x - a.x, z - a.z) < a.r + 300) || roads.near(x, z) < 16 }); } // houses run up to the fence
  W.navs = navsAround(lat, lon);
  W.originLL = { lat, lon }; STREAM.t = 0; STREAM.shifts = 0;
}
// the street grid, city blobs and regional style shared by the terrain shader, the far ring (City) and the near tiles (Hood)
function setupHood(lat, lon, A) {
  A = A || W.primary?.apt || nearestAirports(lat, lon, 400000, 1)[0]; const style = styleFor(A, climateFor(lat, lon));
  const cs = terrain.masks.near.cities.map(c => ({ x: W.geo.x(c.lon), z: W.geo.z(c.lat), r: c.r * 1000, d: c.d, h: c.h })).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  setHood({ angle: gridAngleFor(A, style), cities: cs, style, hull: airportHull(W.primary) }); hoodUniforms(terrain.uniforms);
}
// the primary airport's fence line: convex hull of its runway strips, taxiways, aprons and buildings (env-site.js boxes), 60 m out, max 16 points (CCW, local frame)
function airportHull(b) {
  const S = b?.b?.site; if (!S) return []; const pts = [];
  for (const o of [...S.rw, ...S.tw, ...S.ap, ...S.placed]) { const nx = -o.uz, nz = o.ux; for (const [a, c] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) pts.push([b.x + o.cx + o.ux * o.hl * a + nx * o.hw * c, b.z + o.cz + o.uz * o.hl * a + nz * o.hw * c]); }
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]); const cr = (o, a, c) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]); const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (const p of pts.slice().reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  let H = lo.slice(0, -1).concat(up.slice(0, -1));
  while (H.length > 16) { let bi = 0, bs = 1e18; for (let i = 0; i < H.length; i++) { const a = H[(i + H.length - 1) % H.length], c = H[(i + 1) % H.length], sc = Math.abs(cr(a, H[i], c)); if (sc < bs) { bs = sc; bi = i; } } H.splice(bi, 1); } // drop the flattest corners (stays convex, a little smaller)
  const cx = H.reduce((s, p) => s + p[0], 0) / H.length, cz = H.reduce((s, p) => s + p[1], 0) / H.length;
  return H.map(p => { const dx = p[0] - cx, dz = p[1] - cz, d = Math.hypot(dx, dz) || 1; return [p[0] + dx / d * 60, p[1] + dz / d * 60]; });
}
// [Era Four 1c · owner defect] the hood (near-tile houses) keep-out is BOOT state:
// setupHood/hood.setup ran once in buildWorld, so HOOD.hull, HOOD.cities and the
// blocked closure all describe the boot airport in the boot frame. shiftOrigin
// re-frames terrain, the far City and roads but never the hood — at a streamed
// field the carve simply does not exist (probe at KGNV: hood.ctx.blocked()
// false on every ring out to 2,000 m around the centre; 2,581 houses inside
// 20 s of dwell, 155 instances within 100 m of the parked jet). Re-aim the hood
// at the CURRENT primary in the CURRENT frame — hull from the primary's own
// site, discs from aptZones() for the other built fields, exactly buildWorld's
// construction — whenever the frame shifts or the primary changes. hood.setup()
// clears every tile, so blocks already grown under a stale carve are wiped and
// regenerate under the new one.
function refreshHoodCarve(lat, lon, force) {
  if (!W.originLL && !force) return;
  if (!force && W._hoodFor === W.primary) return;
  setupHood(lat, lon, W.primary?.apt);
  const hull = airportHull(W.primary), pc = W.primary ? { x: W.primary.x + W.primary.geom.cx, z: W.primary.z + W.primary.geom.cz } : null;
  const zones = aptZones(); // the primary is fenced by its hull; the other built fields keep their discs — unless the primary has no site hull, then its disc fences it too
  const others = zones.filter(a => !pc || Math.hypot(a.x - pc.x, a.z - pc.z) > 50 || !hull || hull.length < 3);
  hood.setup({ heightAt: (x, z) => terrain.heightAt(x, z), blocked: (x, z) => hullDist(x, z) > -24 || others.some(a => Math.hypot(x - a.x, z - a.z) < a.r + 300) || roads.near(x, z) < 16 });
  W._hoodFor = W.primary;
}
// ---------------------------------------------------------------- world streaming: free flight anywhere
// The planet (wld-planet.js) gives sea, mountains and base elevation everywhere; around the aircraft the world streams:
// airports within loadR are built one per tick (light detail, full detail within fullR or for the destination), far ones are
// disposed, city blocks are rebuilt in time slices when low, and the floating origin re-centres on the aircraft every
// shiftR so long flights keep float precision (everything world-space is re-derived from lat/lon; noise stays anchored).
const FLY_ANYWHERE = settings.anywhere !== false; // [Era Four 1b — The Stream] ON for real flights (Part B resumed): the planet renders everywhere, airports stream around the aircraft in flight, the floating origin carries long legs. settings.anywhere === false remains a test escape hatch (the pre-streaming world: built once per flight + rebase on long flights, no planet)
const START_ANYWHERE = false; // Nov 3 ruling, upheld by the Era Four verdict: the 'Start anywhere' menu spawn stays OFF permanently — no teleporting from menus, ever. Freedom is earned in the air; the stream above turns on in flight, not from a menu.
const STREAM = { loadR: 50000, max: 8, fullR: 16000, dropR: 80000, shiftR: 60000, t: 0, shifts: 0, loads: 0, drops: 0, ms: 0 };
function builtEntry(A, full) {
  const t0 = performance.now(), g = airportGeometry(A); const b = buildAirport(A, { quality: settings.quality, wet: W.wet, full });
  const P = aptPos(A); b.group.position.copy(P); airportsRoot.add(b.group); STREAM.loads++; STREAM.ms = Math.max(STREAM.ms, performance.now() - t0);
  return { apt: A, icao: A.icao, x: P.x, z: P.z, y: P.y, elev: g.elev, r: g.radius, geom: g, b, full };
}
function dropAirport(e, all) { airportsRoot.remove(e.b.group); e.b.group.traverse(o => { if (o.geometry) o.geometry.dispose(); }); if (!all) { const i = W.built.indexOf(e); if (i >= 0) W.built.splice(i, 1); STREAM.drops++; } }
function aptZones() { const p = fdm.pos, d = b => Math.hypot(b.x - p.x, b.z - p.z) - (b.apt === W.dest ? 1e6 : 0);
  return W.built.slice().sort((a, b) => d(a) - d(b)).slice(0, 8).map(b => ({ x: b.x + b.geom.cx, z: b.z + b.geom.cz, r: b.geom.radius, elev: b.elev - 0.15 })); }
function navsAround(lat, lon) { return World.navaids.filter(n => Math.abs(n.lat - lat) < 2.4 && haversine(lat, lon, n.lat, n.lon) < 260000).map(n => ({ ...n, x: W.geo.x(n.lon), z: W.geo.z(n.lat) })); }
function inFeatured(lat, lon) { return REGIONS.some(r => lat >= r.bbox[0] && lat <= r.bbox[2] && lon >= r.bbox[1] && lon <= r.bbox[3]); }
// terrain masks around the (new) origin: hand-made regions in range, every built airport carved, a plausible town beside every airport within 230 km
function legacyZones() { return W.built.slice().sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)).slice(0, 4).map(b => ({ x: b.x + b.geom.cx, z: b.z + b.geom.cz, r: b.geom.radius, elev: b.elev - 0.15 })); }
function terrainAround(lat, lon, keep) {
  const gen = W.primary ? genericSurroundings(W.primary.apt, W.geo) : { noiseAmp: 40, cities: [] }, feat = inFeatured(lat, lon);
  const cities = []; if (!FLY_ANYWHERE) { if (!feat) cities.push(...gen.cities); } else for (const A of nearestAirports(lat, lon, 230000, 60)) if (!A.featured) cities.push(...genericSurroundings(A, W.geo).cities);
  terrain.setup(W.geo, 0, 0, FLY_ANYWHERE ? aptZones() : legacyZones(), W.built.map(b => b.apt), { base: W.primary ? W.primary.elev : 0, noiseAmp: feat ? (/desert/.test(climateFor(lat, lon)) ? 10 : 6) : gen.noiseAmp, climate: climateFor(lat, lon), extraCities: cities, keepClimate: keep });
}
function shiftOrigin(ll) { const t0 = performance.now(); try { shiftOriginNow(ll); } finally { STREAM.shiftMs = Math.max(STREAM.shiftMs || 0, performance.now() - t0); } }
function shiftOriginNow(ll) {
  const old = W.geo, ng = new Geo(ll.lat, ll.lon), mapV = v => { if (!v) return v; const q = old.toLatLon(v.x, v.z); v.x = ng.x(q.lon); v.z = ng.z(q.lat); return v; };
  const d = { x: ng.x(old.lon0), z: ng.z(old.lat0) }; // where the old origin lands in the new frame
  W.geo = ng; mapV(fdm.pos); if (chasePos) mapV(chasePos); flyby.set = false;
  for (const e of W.built) { const P = aptPos(e.apt); e.x = P.x; e.z = P.z; e.b.group.position.copy(P); }
  if (W.route) { W.route.forEach(w => { w.x = ng.x(w.lon); w.z = ng.z(w.lat); }); fdm.ap.route = W.route; }
  W.navs = navsAround(ll.lat, ll.lon);
  const reIls = il => il && il.apt ? ilsFor(il.apt, il.end, aptPos(il.apt)) : il; const ni = reIls(W.ils); if (W.depIls === W.ils) W.depIls = ni; else W.depIls = reIls(W.depIls); if (fdm.ap.ils === W.ils) fdm.ap.ils = ni; else fdm.ap.ils = reIls(fdm.ap.ils); W.ils = ni;
  traffic.clear(); if (traffic.aptPos && traffic.apt) traffic.aptPos = aptPos(traffic.apt);
  terrain.uniforms.uWorld.value.x -= d.x; terrain.uniforms.uWorld.value.y -= d.z; sky.shiftWorld(d.x, d.z);
  terrainAround(ll.lat, ll.lon, true);
  city.job = null; if (W.cityLL) city.group.position.set(ng.x(W.cityLL.lon), 0, ng.z(W.cityLL.lat)); STREAM.cityDue = true; // a half-built city was in the old frame: start again
  W.originLL = { lat: ll.lat, lon: ll.lon }; STREAM.shifts++; sky.envAge = 1e9;
  refreshHoodCarve(ll.lat, ll.lon, true); // [Era Four 1c · owner defect] the hood keep-out is frame state too: re-aim it at the new frame's primary or streamed fields lose their airport carve entirely
}
function streamStep(dt) {
  if (!W.started || W.menuMode || W.onFoot) return;
  if (city.job) { if (city.step(3)) { city.group.position.set(0, 0, 0); W.cityLL = { ...W.originLL }; } } // a sliced city rebuild finishing (built in the current frame)
  STREAM.t -= dt; if (STREAM.t > 0) return; STREAM.t = 0.35;
  const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z), agl = fdm.pos.y - (fdm.gnd?.h || 0);
  // floating origin (in the air only; further apart when high, where nobody sees a mask edge)
  if (!fdm.onGround && Math.hypot(fdm.pos.x, fdm.pos.z) > (agl > 6000 ? 150000 : STREAM.shiftR)) { shiftOrigin(ll); return; }
  // airports: drop far ones, then build the most wanted missing one (the destination first), or bring a close one up to full detail
  for (const e of W.built.slice()) { if (e === W.primary && haversine(ll.lat, ll.lon, e.apt.lat, e.apt.lon) < 150000) continue; if (e.apt === W.dest && haversine(ll.lat, ll.lon, e.apt.lat, e.apt.lon) < 160000) continue;
    if (haversine(ll.lat, ll.lon, e.apt.lat, e.apt.lon) > STREAM.dropR) { if (e === W.primary) W.primary = null; dropAirport(e); STREAM.zonesDue = true; } }
  const has = A => W.built.some(b => b.apt === A), dDest = W.dest ? haversine(ll.lat, ll.lon, W.dest.lat, W.dest.lon) : 1e12;
  const cand = [];
  if (W.dest && dDest < 150000 && !has(W.dest)) cand.push([W.dest, true]);
  if (!cand.length && agl < 9000) for (const A of nearestAirports(ll.lat, ll.lon, STREAM.loadR, STREAM.max)) if (!has(A) && airportGeometry(A).runways.length) { cand.push([A, haversine(ll.lat, ll.lon, A.lat, A.lon) < STREAM.fullR]); break; }
  if (cand.length) { W.built.push(builtEntry(cand[0][0], cand[0][1])); STREAM.zonesDue = true; }
  else { const up = W.built.find(e => !e.full && haversine(ll.lat, ll.lon, e.apt.lat, e.apt.lon) < STREAM.fullR); if (up) { const i = W.built.indexOf(up), wasP = W.primary === up; dropAirport(up, true); W.built[i] = builtEntry(up.apt, true); if (wasP) W.primary = W.built[i]; STREAM.zonesDue = true; } }
  if (STREAM.zonesDue) { STREAM.zonesDue = false; terrain.setZones(aptZones()); terrain.aptObjs = W.built.map(b => b.apt); }
  // the destination becomes the primary airport once close (ground, gates, AI traffic, tower view)
  const de = W.dest && W.built.find(b => b.apt === W.dest); if (de && de !== W.primary && dDest < 45000) { W.primary = de; const act = activeRunwayEnd(de); traffic.setup(de.apt, V3(de.x, de.elev, de.z), de.geom.ends, act, de); refreshHoodCarve(W.originLL.lat, W.originLL.lon); } // [Era Four 1c · owner defect] a new primary re-aims the hood carve at it
  // city blocks around the aircraft when low (time-sliced, the old ones stay until the new set is ready)
  const cd = city.at ? Math.hypot(fdm.pos.x - city.at.x - city.group.position.x, fdm.pos.z - city.at.z - city.group.position.z) : 1e9;
  if (!city.job && agl < 4500 && (STREAM.cityDue || cd > 7000)) { STREAM.cityDue = false; city.start(terrain, W.geo, fdm.pos.x, fdm.pos.z, aptZones()); }
  arrivalAnointCheck(); // [Era Four 1c] a committed descent at a non-target field anoints it as the arrival
}
function ground(x, z) {
  for (const b of W.built) { const dx = x - b.x - b.geom.cx, dz = z - b.z - b.geom.cz; if (dx * dx + dz * dz < b.r * b.r) { const t = terrain.masks.sample(x, z, _m); return { h: b.elev, water: t[0] > 0.6, apt: b }; } }
  return terrain.heightAt(x, z);
}
const _m = [0, 0, 0];
// ---------------------------------------------------------------- [Era Four 1c · Arrive Anywhere] arrival anointment
// Rule 2: any runway is a legal arrival. The arrival lifecycle is re-founded on
// a moving primary: when the captain commits to a built field that is NOT the
// current arrival target, that field is anointed — promoted to full detail,
// made W.primary (traffic follows), and ATC is silently re-aimed through
// atc.arriveHere (no transmissions, no amend record). Planned-vs-flown is
// recorded in W.unplanned only when no amend/divert already explains the
// arrival; it is never judged, never scored against the plan.
function anointArrival(b) {
  if (!b || !b.apt) return false; const A = b.apt;
  if (!b.full) { // promote a light build to full detail, reusing streamStep's upgrade pattern
    const i = W.built.indexOf(b); if (i >= 0) { const wasP = W.primary === b; dropAirport(b, true); const nb = builtEntry(A, true); W.built[i] = nb; if (wasP) W.primary = nb; b = nb; STREAM.zonesDue = true; }
  }
  if (W.primary !== b) { W.primary = b; const act = activeRunwayEnd(b) || b.geom.ends[0]; traffic.setup(b.apt, V3(b.x, b.elev, b.z), b.geom.ends, act, b); } // [Era Four 1c] narrow fields (every runway < 25 m wide) have no active end by the wide-runway rule — fall back to the first end, as startFlight does
  W.arrivalApt = A;
  refreshHoodCarve(W.originLL.lat, W.originLL.lon); // [Era Four 1c · owner defect] the anointed field becomes the primary: its own fence now carves the town out of its footprint before the captain parks
  if (atc.arr === A) { atc.arriveHere(A); return true; } // already the target: primary/traffic fixed above; arriveHere only repairs the ground phase if the jet is down (never re-records, never re-arms twice)
  const filed = atc.arr;
  const explained = (atc.divertApt && atc.divertApt === A) || (W.amend && W.amend.list.length && W.amend.list[W.amend.list.length - 1].to === A.icao);
  if (!explained) { if (!W.unplanned || W.unplanned.apt !== A.icao) W.unplanned = { filed: (W.unplanned && W.unplanned.filed) || (filed ? filed.icao : null), apt: A.icao }; }
  if (W.unplanned && W.unplanned.apt === W.unplanned.filed) W.unplanned = null; // [Era Four 1c] the captain came back to the filed field after all — planned and flown agree, so there is nothing unplanned to record
  atc.arriveHere(A);
  return true;
}
// Approach anointment (airborne): on the stream tick, a built field other than
// the arrival target within ~7 km, below ~1,000 ft AGL, descending, gear down,
// is a committed arrival — anoint it. The guards keep cruise, high flybys and
// the filed/amended/divert destination itself from ever firing it.
function arrivalAnointCheck() {
  if (!W.started || W.menuMode || W.onFoot || fdm.onGround || fdm.td || !atc.arr) return; // [Era Four 1c] once a touchdown has happened the arrival is decided — a bounce on the rollout must not re-anoint a neighbouring field; the touchdown anointment owns it from there
  let best = null, bd = 7000;
  for (const b of W.built) { if (b.apt === atc.arr) continue; const d = Math.hypot(fdm.pos.x - b.x, fdm.pos.z - b.z); if (d < bd) { bd = d; best = b; } }
  if (!best) return;
  const aglFt = (fdm.pos.y - ground(fdm.pos.x, fdm.pos.z).h) / FT;
  if (aglFt > 1000 || fdm.vel.y > -1 || !fdm.gearDown) return;
  anointArrival(best);
}

function setTimeOfDay(min) {
  W.tod = ((min % 1440) + 1440) % 1440; const A = W.primary?.apt || W.apt; if (!A) return;
  const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z); const s = sunPosition(ll.lat, ll.lon, TODAY, W.tod, tzFor(A));
  sky.setSun(s.elev, s.az); W.sun = s;
}
// [Real Time] the player's clock drives W.tod (device timezone; see
// realtime.js). Authored flights (challenge/route/charter, explicit cfg.tod)
// keep their written hour; free flight + menu follow the player when the
// preference is on. Toggling on mid-flight syncs immediately; toggling off
// freezes the clock where it stands and hands the hour back to the slider.
function syncRealTimeUI() {
  const cb = $('#realTime'); if (cb) cb.checked = RealTime.isOn();
  const t = $('#tod'); if (t) { t.disabled = RealTime.isOn(); if (RealTime.isOn()) { t.value = Math.round(RealTime.nowMinutes() / 5) * 5; const v = $('#todv'); if (v) v.textContent = 'Real time ' + fmtTime(RealTime.nowMinutes()); } }
}
function applyRealTime(on) {
  RealTime.setOn(on); W.realTime = !!on; W._rtT = 0;
  if (on) setTimeOfDay(RealTime.nowMinutes());
  syncRealTimeUI();
}
// [Real Weather] the airport's actual sky (see realweather.js for the data
// source and why). Authored flights keep their written weather; free flight
// + menu follow the player. A report applies through the same setWeather
// the pickers use — wind, gusts and kind are the real ones, visibility
// overrides the kind preset, temperature feeds rampTempC (de-ice/rime).
function syncRealWeatherUI() { const cb = $('#realWeather'); if (cb) cb.checked = RealWeather.isOn(); }
function applyWxReport(r) {
  if (!r) return false;
  W.realWxReport = r;
  setWeather(r.kind, r.windFrom ?? W.windFrom, r.windKt ?? W.windKt, r.gustKt != null && r.windKt != null && r.gustKt >= r.windKt + 8);
  if (r.visM != null) sky.weather.vis = Math.max(300, Math.min(110000, r.visM)); // real visibility over the kind preset
  return true;
}
function fetchRealWeather(A, force) {
  if (!A || !W.realWx) return;
  const icao = A.icao;
  RealWeather.fetchFor(A.lat, A.lon, force).then(r => {
    if (!r || !W.realWx) return;
    const cur = W.standB?.apt || W.primary?.apt || W.apt; // stale-fetch guard: only apply if still this airport's sky
    if (cur && cur.icao !== icao && !W.menuMode) return;
    W._rwIcao = icao; W._rwAt = Date.now();
    applyWxReport(r);
  }).catch(() => { });
}
function applyRealWeather(on) {
  RealWeather.setOn(on); W.realWx = !!on; W._rwT = 0;
  if (on) fetchRealWeather(W.standB?.apt || W.primary?.apt || W.apt, true);
  syncRealWeatherUI();
}
function setWeather(kind, dirFrom, kt, gust) {
  W.wx = kind; W.windFrom = dirFrom ?? W.windFrom; W.windKt = kt ?? W.windKt; sky.setWeather(kind, { from: W.windFrom, kt: W.windKt }); W.gust = gust ? Math.max(2, W.windKt * KT * 0.35) : (kind === 'rain' ? 2 : 0);
  const a = W.windFrom * D2R; W.wind.set(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(W.windKt * KT);
  W.wet.value = kind === 'rain' ? 1 : kind === 'fog' ? 0.35 : kind === 'snow' ? 0.3 : 0; terrain.uniforms.uWet.value = W.wet.value;
  terrain.uniforms.uSnow.value = kind === 'snow' ? 1 : 0; // [Snow weather] settled cover on the terrain shader; aprons read merely damp (shared uWet 0.3 — ploughed/treated)
}
// [RAMP LIFE Phase 4] ramp temperature for bad-day ops (de-ice trigger): the
// same climate table ATC weather uses, snow bites harder than rain.
function rampTempC() { if (W.realWx && W.realWxReport && W.realWxReport.tempC != null) return W.realWxReport.tempC; // [Real Weather] the real ramp temperature drives de-ice/rime
  const A = W.standB?.apt || W.primary?.apt || W.apt; if (!A) return 18;
  return Math.round(({ desert: 31, tropical: 29, subtropical: 26, mediterranean: 21, temperate: 13, 'temperate-green': 12, boreal: 4 })[climateFor(A.lat, A.lon)] ?? 18) - (W.wx === 'rain' ? 3 : W.wx === 'snow' ? 6 : 0); }
function activeRunwayEnd(b) { // into the wind, longest
  let best = null, bs = -1e9;
  for (const r of b.geom.runways) for (const E of [r.a, r.b]) { if (r.W < 25) continue; const head = Math.cos((E.hdg - W.windFrom) * D2R) * W.windKt; const s = head * 50 + r.L * 0.02; if (s > bs) { bs = s; best = E; } }
  return best;
}

// ---------------------------------------------------------------- flights
const PHASE = { gate: 'gate', runway: 'takeoff', final: 'approach' };
let _paxKey = 'std'; // [Private charter] which manifest the cabin/terminal builders currently carry ('std' = the type's own)
async function startFlight(cfg) {
  W.cfg = cfg; W.mode = cfg.mode || 'free'; W.menuMode = !!cfg.menu;
  const A = cfg.apt;
  // [Era Four 1d] the implicit positioning courtesy: a real menu flight departing
  // somewhere other than where the jet sits IS the positioning — stated once in
  // the logbook, never scored, never judged. Challenges are exempt (they are
  // scenarios, not the captain's aeroplane), and the menu scene is not a flight.
  if (!cfg.menu && cfg.mode !== 'challenge') { const P = getPos(); if (P && P.icao !== A.icao) recordPositioning(P.icao, A.icao); }
  const g = airportGeometry(A);
  let E = g.ends.find(e => e.ident === cfg.end) || g.ends[0];
  showLoad(true, 'Building ' + A.icao + ' and surroundings…');
  await new Promise(r => setTimeout(r, 30));
  const any = cfg.start === 'anywhere'; // 'Start anywhere': airborne at any lat / lon (A is the nearest airport, for ATC and the clock)
  if (any) buildWorldAt(cfg.lat, cfg.lon, null); else buildWorldAt(A.lat, A.lon, A);
  setWeather(cfg.wx || 'clear', cfg.windFrom, cfg.windKt, cfg.gusts);
  const P = aptPos(A); const elev = g.elev;
  const dir = new THREE.Vector3(E.dir.x, 0, E.dir.z);
  W.end = E; W.apt = A; W.ils = ilsFor(A, E, P); W.depIls = W.ils;
  fdm.law = settings.law;
  const sp = fdm.speeds();
  if (cfg.start === 'final' || cfg.start === 'route' || any || cfg.start === 'air') {
    let pos, hdg, alt, spd = cfg.start === 'final' ? 160 : any ? (cfg.kt || 280) : cfg.start === 'air' ? 280 : (cfg.route?.spd || 250);
    if (cfg.start === 'final') { const d = (cfg.finalNm || 10) * NM; pos = W.ils.thr.clone().addScaledVector(dir, -d); alt = elev + 15 + (d + 286) * Math.tan(3 * D2R); hdg = E.hdg; }
    else if (any) { pos = new THREE.Vector3(W.geo.x(cfg.lon), 0, W.geo.z(cfg.lat)); hdg = cfg.hdg ?? 90; alt = Math.max((cfg.altFt ?? 15000) * FT, ground(pos.x, pos.z).h + 2000 * FT); }
    else if (cfg.start === 'air') { // [Free Flight: sandbox + living world] airborne spawn at the chosen airport: 30 nm out on the
      // departure centreline at cruise altitude, AP holding a heading for the destination — the Free Flight
      // mode's own airborne spawn (a start kind of Free Flight, unrelated to the 'Start anywhere' menu, which stays OFF).
      const d = 30 * NM; pos = W.ils.thr.clone().addScaledVector(dir, -d);
      const D = cfg.toApt || (cfg.dest && World.byIcao.get(cfg.dest)) || autoDest(A); const T = (D && D !== A) ? D : A;
      const ll = W.geo.toLatLon(pos.x, pos.z), dLon = (T.lon - ll.lon) * D2R;
      hdg = (Math.atan2(Math.sin(dLon) * Math.cos(T.lat * D2R), Math.cos(ll.lat * D2R) * Math.sin(T.lat * D2R) - Math.sin(ll.lat * D2R) * Math.cos(T.lat * D2R) * Math.cos(dLon)) * R2D + 360) % 360;
      alt = Math.max(elev + 24000 * FT, ground(pos.x, pos.z).h + 2000 * FT);
    }
    else { const r = cfg.route; const s = r.start; pos = new THREE.Vector3(W.geo.x(s.lon), 0, W.geo.z(s.lat)); alt = s.alt * FT; hdg = s.hdg; }
    const V = spd * KT; const flaps = cfg.start === 'final' ? 2 : 0;
    fdm.reset({ x: pos.x, y: alt, z: pos.z, hdg, speed: V, vs: cfg.start === 'final' ? -V * Math.tan(3 * D2R) : 0, pitch: cfg.start === 'final' ? 1 : 2.5, gear: false, flaps, tl: cfg.start === 'final' ? 0.42 : 0.62, n1: cfg.start === 'final' ? 52 : 68, onGround: false, spdSel: spd, altSel: Math.round(alt / FT / 100) * 100 });
    fdm.qInt = 0.075; fdm.ap.on = true; fdm.ap.athr = true; fdm.ap.hdg = Math.round(hdg); fdm.ap.alt = Math.round(alt / FT / 100) * 100;
    if (cfg.start === 'final') { fdm.ap.ils = W.ils; fdm.ap.locArmed = true; fdm.ap.gsArmed = true; fdm.ap.lat = 'HDG'; fdm.ap.vert = 'ALT'; fdm.ap.alt = Math.max(2000, Math.round((elev / FT + 2000) / 100) * 100); fdm.ap.appr = true; }
    else if (any) { fdm.ap.lat = 'HDG'; fdm.ap.vert = 'ALT'; fdm.ap.alt = Math.round(alt / FT / 100) * 100; W.route = fdm.ap.route = null; }
    else if (cfg.start === 'air') { fdm.ap.lat = 'HDG'; fdm.ap.vert = 'ALT'; fdm.ap.alt = Math.round(alt / FT / 100) * 100; }
    else { fdm.ap.route = W.route = cfg.route.wps.map(([lat, lon, name]) => ({ lat, lon, name, x: W.geo.x(lon), z: W.geo.z(lat) })); fdm.ap.wp = 0; fdm.ap.lat = 'NAV'; fdm.ap.vert = 'ALT'; fdm.ap.alt = cfg.route.alt; }
    W.phase = 'approach';
  } else if ((cfg.start === 'gate' || cfg.start === 'terminal') && W.primary.b.stands.length) {
    const st = (cfg.mode === 'charter' && cfg.contract && TYPE.id === 'pjet') ? (charterRemoteStand(W.primary) || pickStand(W.primary)) : pickStand(W.primary); placeAtStand(W.primary, st); // [Charter apron] charter parks on the open apron, never at a gate
    fdm.ap.spd = Math.round(sp.v2 + 10); fdm.ap.alt = Math.round((elev / FT + 5000) / 1000) * 1000; fdm.ap.hdg = Math.round(E.hdg);
    W.phase = 'gate';
  } else {
    const p0 = new THREE.Vector3(P.x + E.x, 0, P.z + E.z).addScaledVector(dir, 45);
    fdm.reset({ x: p0.x, y: elev - DIM.wheelY - 0.22, z: p0.z, hdg: E.hdg, speed: 0, gear: true, flaps: 1, tl: 0, onGround: true, parkBrake: !cfg.menu, spdSel: Math.round(sp.v2 + 10), altSel: Math.round((elev / FT + 5000) / 100) * 100 });
    fdm.ap.hdg = Math.round(E.hdg);
    W.phase = 'takeoff';
  }
  if (cfg.start !== 'route') { W.route = null; }
  fdm.ap.autoConfig = cfg.start === 'final' || cfg.start === 'route' || any || cfg.start === 'air'; W.dct = null;
  W.realTime = cfg.tod == null && RealTime.isOn(); W._rtT = 0; // [Real Time] no authored hour + preference on = the player's clock
  W.realWx = cfg.wx == null && RealWeather.isOn(); W._rwT = 0; W._rwIcao = null; // [Real Weather] no authored sky + preference on = the airport's actual sky
  if (W.realWx) fetchRealWeather(A, true); // a new flight always asks the sky fresh
  setTimeOfDay(cfg.tod ?? (W.realTime ? RealTime.nowMinutes() : 1080));
  W.lastTD = null; W.scored = false; W.callLog = []; W.timeAccel = 1; W.offersQuiet = false; W.descending = false; W.push = null; W.autoTaxi = null; W.parkedAt = null; W.tripDone = false; W._tripArm = true; W.divertApt = null; nav.setDivert(null); W.amend = null; nav.setGhost(null); W.unplanned = null; W.arrivalApt = null; W._synthStand = null; W.damage = null; // [Era Four 1e] radio-quiet is a per-flight setting: every flight starts with offers allowed · [Era Four 1c] no unplanned-arrival record, arrival field or synthesized stand carries into a new flight · [Hard landings] and no damage state either
  showTaxi(null); foot.dispose(); disposeFlightCabin(); W.onFoot = false; $('#foot').hidden = true; W.signs = { belt: true, smoke: true }; W.cabPhase = 'boarding'; W.boarding = null; W.brief = null; W._svcSeen = null; W._beltAutoOff = false; W._cruiseLvlT = 0; W._doorsArmed = false; W._foCalls = null; W._deplTold = false; // [Real turnaround + Crew voices] per-flight latches: the doors ritual fires once, the FO's takeoff callouts re-arm per departure, the deplaning report is said once
  Object.assign(CC, { v: 78, cd: {}, warnT: 0, hints: {} }); paLog.length = 0; if (paOpen) togglePA(false); W.signedIn = cfg.start !== 'terminal'; // [Nothing starts until sign-in] only a terminal (on-foot) departure waits for its captain — every other start is live from the first frame, as before
  Stories.reset(); // [Stories era] a new flight starts with no story armed
  CrewTalk.reset(); // [Crew conversations] and no crew conversation or interphone state carried over
  Charter.reset(); // [Private charter] and no charter encounter or card carried over
  Walkaround.reset(); // [Walk-around preflight] and no preflight route or gate carried over
  StairsBus.reset(); // [Stairs + bus] and no stair truck, bus or walker carried over
  if (!(cfg.start === 'gate' || cfg.start === 'terminal')) { W.stand = null; W.standB = null; }
  // [Home Field 1a] a KTPA airliner departure from Stand 7 is conducted by the captain:
  // the automatic turnaround steps aside (manual services) and the Ramp Sequence arms.
  const homeDep = !cfg.menu && (cfg.start === 'gate' || cfg.start === 'terminal') && A.icao === 'KTPA' && !(cfg.mode === 'charter' && cfg.contract && TYPE.id === 'pjet') && !!W.stand && W.stand.gateName === '7';
  stand7.disarm(); sig.disarm(); if (homeDep) stand7.preArm(); // [1b] the load sheet resets with every flight; an unsigned sheet leaves the FDM's standard load untouched
  crew.clear(); if (!cfg.menu && W.stand) { aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true); crew.atStand(aircraft, ground); if (!(cfg.mode === 'charter' && cfg.contract && TYPE.id === 'pjet')) W.stand.jb?.userData?.setDocked?.(true); } // [Stairs + bus] the PJ-1 never docks a bridge
  if (homeDep) { stand7.arm({ standB: W.standB, stand: W.stand, tod: W.tod, onFoot: cfg.start === 'terminal' }); sig.arm({ standB: W.standB, stand: W.stand }); } // [1a + 1b]
  // at a gate the engines are off (APU running, or everything off for cold & dark); runway and air starts keep them running
  const atGate = cfg.start === 'gate' || cfg.start === 'terminal', cold = !!cfg.cold && atGate;
  sys.reset(cold ? 'cold' : atGate && !cfg.menu ? 'gate' : 'run'); fails.reset(); fails.random = cfg.menu ? 'off' : settings.failRand || 'off'; if (cfg.fail && !cfg.menu) fails.trigger(cfg.fail, { eng: 0 }); rescue.clear(); Object.assign(W, { evac: false, emerStop: false, rescueT: 0, foam: false, braced: false, emergPA: false, bellyT: 0, souls: TYPE.id === 'fox' ? 120 + ((Math.random() * 50) | 0) + 6 : TYPE.cabin.pax + 5 + ((Math.random() * 10) | 0) }); W.ndRange = null;
  // [Private charter] a charter flight flies the PJ-1 for one contract's party: narrow the
  // flight's manifest to the client count (terminal crowd via ac-types.setFlightPax, cabin
  // crowd via a per-flight applyCabinType) and count souls as the party + crew. The pax
  // state is re-applied only when it changes, and every non-charter flight restores the
  // type's own values — airline flights run with exactly the boot state, as always.
  W.charter = null;
  if (cfg.mode === 'charter' && cfg.contract && TYPE.id === 'pjet') { const C = Charter.byId(cfg.contract); if (C) { W.charter = { id: C.id, n: C.party, name: C.name }; Charter.setContract(C.id); } }
  if (W.charter && W.stand) StairsBus.setupDeparture(scene, aircraft, ground(aircraft.position.x, aircraft.position.z).h, W.charter.n, cfg.start === 'gate', { feedKerb: cfg.start === 'terminal', holdLead: true }); // [Stairs + bus] stairs at the door + the bus at the kerb — [Charter apron] shuttle flavour gathers at the kerb; the lead client waits at the stairs for the captain
  const paxKey = W.charter ? 'charter' + W.charter.n : 'std';
  if (paxKey !== _paxKey) { _paxKey = paxKey; if (W.charter) { setFlightPax(W.charter.n); applyCabinType({ ...TYPE.cabin, pax: W.charter.n }); } else { setFlightPax(null); applyCabinType(TYPE.cabin); } }
  if (W.charter) W.souls = W.charter.n + 4; lights._auto = undefined; W.coldDone = !cold; W.coldT = 0; W.autoStart = null;
  if (atGate && !cfg.menu) { fdm.engRun = [false, false]; fdm.n1 = [0, 0]; fdm.n2 = [0, 0]; fdm.egt = [24, 24]; fdm.tl = 0; fdm.ap.on = false; fdm.ap.athr = false; }
  if (cfg.start === 'route' || any) { W.ils = fdm.ap.ils = null; } W.simTime = 0; W.crashShown = false;
  // AI traffic on the runway in use (avoid the player's runway when on it)
  const act = (W.primary && activeRunwayEnd(W.primary)) || E;
  if (!W.primary) traffic.clear(); else if (W.primary.apt !== A) traffic.setup(W.primary.apt, new THREE.Vector3(W.primary.x, W.primary.elev, W.primary.z), W.primary.geom.ends, act, W.primary); else traffic.setup(A, new THREE.Vector3(W.primary.x, W.primary.elev, W.primary.z), g.ends, (cfg.start === 'gate' || cfg.start === 'terminal') ? E : act === E && cfg.start !== 'final' ? (g.ends.find(e => e !== E && e !== E.other && e.length > 1800) || act) : act, W.primary);
  traffic.enabled = !cfg.menu || true;
  sky.envAge = 1e9; sky.lutDirty = true;
  // warm up shaders (flight deck included) while the loading screen is still up, so entering a view never hitches
  if (!cfg.menu) { const vis = cockpit.visible; cockpit.visible = true; if (fo) { fo.object3d.visible = true; fo.update(0, { exposure: sky.exposure }); } aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); try { await renderer.compileAsync(scene, camera); } catch (e) { try { renderer.compile(scene, camera); } catch (e2) { } } cockpit.visible = vis; if (fo) fo.object3d.visible = vis; }
  W.started = true; showLoad(false);
  if (!cfg.menu) {
    W.dest = cfg.toApt || (cfg.dest && World.byIcao.get(cfg.dest)) || (any ? A : null) || World.byIcao.get(DEST_DEFAULT[A.icao]) || nearestAirports(A.lat, A.lon, 900000, 6).find(x => x !== A && x.large) || A;
    atc.auto = settings.atcAuto || false;
    atc.setup({ start: (any || cfg.start === 'air') ? 'route' : cfg.start, dep: A, arr: cfg.start === 'final' ? A : W.dest, depEnd: E, gate: String(W.stand?.gateName || 7), ctx: atcCtx }); // [Free Flight upgrade] an airborne spawn is enroute, like a route start
    atc.setHold(cfg.start === 'terminal'); // [Nothing starts until sign-in] the frequency stays silent until the captain signs in (captainSignedIn releases it)
    fingers = new FingersEngine(fingersHost(), { chattiness: 'company', csWords: REGION_CS.US }); W.fingT = 0; // [FINGERS S1] one engine per flight; "Company" is the approved chattiness default
    renderRadio();
    setView(cfg.view || (cfg.start === 'final' ? 'cockpit' : 'chase'));
    showNote(A);
    if (any) toast(`Free flight over ${fmtLL(cfg.lat, cfg.lon)}. Autopilot holds heading and altitude. Shift N: direct to ${W.dest.icao} (${Math.round(haversine(cfg.lat, cfg.lon, W.dest.lat, W.dest.lon) / NM)} nm) · . and , time acceleration.`, 8000); else
    toast(W.charter ? 'On the apron at ' + A.icao + ' — she’s all yours, Captain. Walk the preflight, meet your clients at the stairs, and boarding follows your release.' : cfg.start === 'runway' ? 'Parking brake set. Space releases it; Page Up / Shift adds thrust. T opens the radio.' : cfg.start === 'gate' ? 'At gate ' + W.stand.gateName + '. Press T for the radio: clearance, then pushback (or K to push without ATC).' : cfg.start === 'final' ? 'Autopilot flying the ILS. Press Z to take over, T for the radio.' : cfg.start === 'air' ? 'Airborne near ' + A.icao + ' at ' + Math.round(fdm.pos.y / FT).toLocaleString() + ' ft, autopilot holding a heading for ' + (W.dest ? W.dest.icao : A.icao) + '. T opens the radio; Esc pauses for the Free Flight sandbox controls (time, weather, jump).' : 'Autopilot on NAV. Use . and , for time acceleration. T opens the radio.', 6500); // [Charter apron] a charter start speaks apron, not gates
    // a departure at a gate starts with an EMPTY aircraft: the load waits in the lounge and boards in
    // groups as part of the turnaround (boardingStep conducts; see beginBoarding)
    if ((cfg.start === 'gate' || cfg.start === 'terminal') && !cfg.menu) W.boarding = { phase: 'pending', t: 0, group: 0, callT: 0, cleanTold: false, gate: String(W.stand?.gateName || 7) }; // [Real turnaround] cleanTold: the purser's clean-and-checked report fires once per session
    if (cfg.start === 'terminal' || W.charter) enterFoot('dep'); // [Charter apron] every charter start begins on foot at the jet, whichever flavour was picked
  }
  return true;
}
// ---------------------------------------------------------------- gates, pushback, taxi routes, on foot, ATC context
function pickStand(b) { const home = homeStand(b); if (home) return home; // [Home Field 1a] KTPA departures and arrivals take the home stand, gate 7, when it is free
  const all = b.b.stands; all.forEach((s, i) => { s.gateName = String(i + 1); }); const free = all.filter(s => !s.used); const st = free[(free.length / 2) | 0] || all[(all.length / 2) | 0]; if (st) st.used = true; return st; } // [Traffic] reserve the stand the moment it is picked: AI traffic's freeStand() skips used stands, so a traffic arrival can never be routed into the captain's stand while he taxis in (placeAtStand re-marks it on park — idempotent)
function placeAtStand(b, st) {
  const fr = b.b.frame; fdm.reset({ x: b.x + st.x - fr.nx * 2, y: b.elev - DIM.wheelY - 0.22, z: b.z + st.z - fr.nz * 2, hdg: st.inHdg, speed: 0, gear: true, flaps: 0, tl: 0, onGround: true, parkBrake: true, spdSel: 150, altSel: 5000 });
  st.used = true; W.stand = st; W.standB = b; if (st.jb) st.jb.userData.forPlayer = true; if (!st.gateName) b.b.stands.forEach((s, i) => s.gateName = String(i + 1));
}
// [Charter apron] a charter flight never takes a gate: the PJ-1 parks on the open
// apron. The remote stand is derived from the airport's own data — pickStand
// reserves an anchor gate stand (it stays marked used, so traffic never takes it)
// and the jet parks offset airside of it along the stand frame's normal, clear of
// the terminal face, with no jet bridge at all (jb: null). Memoised per airport
// build, so the departure placement, the taxi-in route and the parking scan all
// agree on the same spot; ground crew / GSE ride the aircraft transform as always.
function charterRemoteStand(b) {
  const bb = b && b.b; if (!bb || !bb.stands || !bb.stands.length) return null;
  if (bb._remoteStand) return bb._remoteStand;
  const anchor = pickStand(b); if (!anchor) return null;
  const fr = bb.frame, dep = fr.termDepth || 250;
  const off = Math.min(70, Math.max(48, dep * 0.22)); // airside of the stand line, off the terminal face
  const rs = { x: anchor.x + fr.nx * off, z: anchor.z + fr.nz * off, s: anchor.s, gate: 'Apron', gateName: 'Apron', outHdg: anchor.outHdg, inHdg: anchor.inHdg, used: true, jb: null, remote: true, anchor };
  bb._remoteStand = rs; return rs;
}
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
function taxiOutRoute() {
  const b = W.primary, E = W.end; const net = b?.b.taxiNet.find(t => t.r.a === E || t.r.b === E); if (!net) return { via: ['A'], hold: 'A1', pts: [] };
  const sEnd = net.r.a === E ? 0 : net.r.L; const conn = net.conns.reduce((m, c) => Math.abs(c.s - sEnd) < Math.abs(m.s - sEnd) ? c : m);
  const link = net.links.slice().sort((p, q) => Math.abs(p.s - sEnd) - Math.abs(q.s - sEnd))[0];
  const W3 = p => V3(b.x + p.x, b.elev + 0.6, b.z + p.z); const t = (net.r.W / 2 + 70) / (net.off + 2 - net.r.W / 2 + net.r.W / 2);
  const holdL = { x: conn.a.x + (conn.b.x - conn.a.x) * (1 - 95 / (net.off - net.r.W / 2 + 2)), z: conn.a.z + (conn.b.z - conn.a.z) * (1 - 95 / (net.off - net.r.W / 2 + 2)) };
  const pts = [fdm.pos.clone().setY(b.elev + 0.6)]; if (link) pts.push(W3(link.b), W3(link.a)); pts.push(W3(net.P(sEnd)), W3(holdL));
  return { via: link ? [link.name, net.name] : [net.name], hold: conn.name, pts, holdPt: W3(holdL), linkB: link && W3(link.b) };
}
function exitConn() { // the runway exit ahead of the aircraft on the landing roll
  const b = W.primary; if (!b || !b.b.taxiNet.length) return null; const p = fdm.pos; let best = null, bd = 1e12;
  for (const net of b.b.taxiNet) { const r = net.r; const vx = p.x - b.x - r.a.x, vz = p.z - b.z - r.a.z; const s = vx * r.dir.x + vz * r.dir.z; const d = Math.abs(-vx * r.dir.z + vz * r.dir.x); if (s > -100 && s < r.L + 100 && d < bd) { bd = d; best = { net, s }; } }
  if (!best) best = { net: b.b.taxiNet[0], s: 0 }; const { net, s } = best; const fwdSign = Math.sign(fdm.vel.x * net.r.dir.x + fdm.vel.z * net.r.dir.z) || 1;
  const conn = net.conns.filter(c => (c.s - s) * fwdSign > 30).sort((p, q) => Math.abs(p.s - s) - Math.abs(q.s - s))[0] || net.conns.slice().sort((p, q) => Math.abs(p.s - s) - Math.abs(q.s - s))[0];
  return conn ? { net, conn } : null;
}
function onRunwayOf(il) { if (!il || !fdm.onGround) return false; const d = ilsDeviation(il, fdm.pos); return Math.abs(d.cross) < Math.max(15, (il.width || 45) / 2 + 2) && d.thrDist < 15 && d.thrDist > -(il.length || 2500) - 15; }
function taxiInRoute() {
  const b = W.primary; const p = fdm.pos;
  // [Era Four 1c] an 'air'-class field may have no taxiNet at all: instead of
  // crashing on taxiNet[0], route directly to the stand the parking scan gives
  // (a real stand, or the synthesized apron stand derived from the field's own
  // geometry — its placed apron, else abeam the main runway).
  if (!b || !b.b.taxiNet.length) { const st = b ? (nearestFreeStand(1e6) || W.arrStand) : null; if (!st) return { via: [], gate: 'Apron', pts: [p.clone()], stand: null }; W.arrStand = st; const sp = V3(b.x + st.x, b.elev + 0.6, b.z + st.z); return { via: [], gate: st.gateName || 'Apron', pts: [p.clone().setY(sp.y), sp], stand: st }; }
  let best = null, bd = 1e12;
  for (const net of b.b.taxiNet) { const r = net.r; const vx = p.x - b.x - r.a.x, vz = p.z - b.z - r.a.z; const s = vx * r.dir.x + vz * r.dir.z; const d = Math.abs(-vx * r.dir.z + vz * r.dir.x); if (s > -100 && s < r.L + 100 && d < bd) { bd = d; best = { net, s }; } }
  if (!best) best = { net: b.b.taxiNet[0], s: 0 };
  const { net, s } = best; const fwdSign = Math.sign(fdm.vel.x * net.r.dir.x + fdm.vel.z * net.r.dir.z) || 1;
  const conn = net.conns.filter(c => (c.s - s) * fwdSign > 30).sort((p, q) => Math.abs(p.s - s) - Math.abs(q.s - s))[0] || net.conns.slice().sort((p, q) => Math.abs(p.s - s) - Math.abs(q.s - s))[0];
  if (!conn) { const st0 = nearestFreeStand(1e6) || W.arrStand; if (!st0) return { via: [], gate: 'Apron', pts: [p.clone()], stand: null }; W.arrStand = st0; const sp0 = V3(b.x + st0.x, b.elev + 0.6, b.z + st0.z); return { via: [], gate: st0.gateName || 'Apron', pts: [p.clone().setY(b.elev + 0.6), sp0], stand: st0 }; } // [Era Four 1c] a net with no usable exit connector routes direct, like the empty-net case
  const link = net.links.slice().sort((p, q) => Math.abs(p.s - conn.s) - Math.abs(q.s - conn.s))[0];
  const st = W.charter ? (charterRemoteStand(b) || pickStand(b)) : (b.b.stands.length ? pickStand(b) : nearestFreeStand(1e6)); if (!st) return { via: [], gate: 'Apron', pts: [p.clone()], stand: null }; W.arrStand = st; const fr = b.b.frame; // [Charter apron] a charter arrival is routed to its remote stand, never a gate — [Era Four 1c] a stand-less field falls back to the synthesized apron stand
  const W3 = q => V3(b.x + q.x, b.elev + 0.6, b.z + q.z);
  const standPt = V3(b.x + st.x + fr.nx * 30, b.elev + 0.6, b.z + st.z + fr.nz * 30);
  const pts = [p.clone().setY(b.elev + 0.6), W3(conn.a), W3(conn.b)]; if (link) pts.push(W3(net.P(link.s)), W3(link.a), W3(link.b)); pts.push(standPt, V3(b.x + st.x, b.elev + 0.6, b.z + st.z));
  return { via: [conn.name, net.name].concat(link ? [link.name] : []), gate: st.gateName, pts, stand: st };
}
function showTaxi(r) {
  if (taxiLine) { scene.remove(taxiLine); taxiLine.geometry.dispose(); taxiLine = null; } W.taxiR = r || null; if (!r || !r.pts || r.pts.length < 2) return;
  const g = new THREE.BufferGeometry().setFromPoints(r.pts); taxiLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xff5cff, transparent: true, opacity: 0.9 })); taxiLine.frustumCulled = false; taxiLine.renderOrder = 6; scene.add(taxiLine);
  taxiLine.visible = !!W.autoTaxi; // [Playtest fixes Nov 14] (P2) the magenta route is an auto-taxi aid: it renders only while auto-taxi is engaged — never as ambient decoration across the airport in normal play
}
function compass(v) { const h = (Math.atan2(v.x, -v.z) * R2D + 360) % 360; return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(h / 45) % 8]; }
function pushDir() { const b = W.standB; if (!b) return null; const fr = b.b.frame; const ad = V3(fr.adx, 0, fr.adz); const r = taxiOutRoute(); if (r.linkB && V3(r.linkB.x - fdm.pos.x, 0, r.linkB.z - fdm.pos.z).dot(ad) < 0) ad.negate(); return ad; }
function startPushback() {
  const b = W.standB; if (!b || !fdm.onGround) { toast('Pushback is only available at a gate'); return; }
  if (W.boarding && W.boarding.phase !== 'done') finishBoardingNow(); // nobody pushes back with passengers still in the aisle
  if (W.boarding && W.boarding.phase === 'done') cabSay('Cabin is ready for pushback, Captain.'); // [Crew voices] the purser confirms the cabin for pushback, doors armed and everyone seated
  foot.dispose(); W.onFoot = false; const fr = b.b.frame; const n = V3(fr.nx, 0, fr.nz), u = pushDir();
  const P0 = fdm.pos.clone(), P1 = P0.clone().addScaledVector(n, 30), Rr = 26, C = P1.clone().addScaledVector(n, Rr), P2 = C.clone().addScaledVector(u, -Rr);
  // ground crew first: jet bridge retracts, cones and chocks come away, GPU off, the tug drives in and hooks up (about 7 s)
  W.stand?.jb?.userData?.setDocked?.(false); W.parkedAt?.jb?.userData?.setDocked?.(false);
  StairsBus.reset(); // [Stairs + bus] the stair truck and bus clear the stand before she moves
  aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true); if (crew.state === 'off') crew.atStand(aircraft, ground); crew.startPush(aircraft);
  W.push = { t: -7, T1: 20, T2: 24, P0, P1, C, P2, n, u, done: false }; toast('Pushback: the bridge is retracting and the tug is connecting…');
}
function pushStep(dt) {
  const P = W.push; P.t += dt; let pos, nose;
  if (P.t < 0) { fdm.vel.set(0, 0, 0); fdm.w.set(0, 0, 0); fdm.parkBrake = true; return; }
  if (!P.started) { P.started = true; fdm.parkBrake = false; toast('Pushback in progress… brakes released'); }
  if (P.t < P.T1) { const k = P.t / P.T1; const e = k * k * (3 - 2 * k); pos = P.P0.clone().lerp(P.P1, e); nose = P.n.clone().negate(); }
  else { const s = Math.min(1, (P.t - P.T1) / P.T2); const a = P.P1.clone().multiplyScalar((1 - s) * (1 - s)).add(P.C.clone().multiplyScalar(2 * s * (1 - s))).add(P.P2.clone().multiplyScalar(s * s));
    const tan = P.C.clone().sub(P.P1).multiplyScalar(2 * (1 - s)).add(P.P2.clone().sub(P.C).multiplyScalar(2 * s)); pos = a; nose = tan.lengthSq() > 1e-6 ? tan.normalize().negate() : P.u.clone(); if (s >= 1) { P.done = true; fdm.parkBrake = true; toast('Pushback complete. Request taxi (radio) or release the parking brake and taxi.'); crew.release(); } }
  fdm.vel.set((pos.x - fdm.pos.x) / Math.max(dt, 1e-3), 0, (pos.z - fdm.pos.z) / Math.max(dt, 1e-3)); if (P.done) fdm.vel.set(0, 0, 0); fdm.pos.x = pos.x; fdm.pos.z = pos.z; fdm.w.set(0, 0, 0);
  fdm.q.setFromEuler(new THREE.Euler(0, -Math.atan2(nose.x, -nose.z), 0, 'YXZ'));
  if (P.done) W.push = Object.assign(P, { finished: true });
}
function autoTaxiStep(dt) {
  const T = W.autoTaxi; const tgt = T.pts[T.i]; if (!tgt) { W.autoTaxi = null; if (taxiLine) taxiLine.visible = false; fdm.parkBrake = true; fdm.vel.set(0, 0, 0); toast('Auto-taxi finished'); return; }
  const d = V3(tgt.x - fdm.pos.x, 0, tgt.z - fdm.pos.z); const L = d.length(); if (L < 4) { T.i++; return; }
  const v = Math.min(T.speed, L * 0.6 + 2); d.normalize(); fdm.pos.x += d.x * v * dt; fdm.pos.z += d.z * v * dt; fdm.vel.set(d.x * v, 0, d.z * v); fdm.w.set(0, 0, 0);
  const cur = fdm.euler().hdg, want = Math.atan2(d.x, -d.z) * R2D; const dh = ((want - cur + 540) % 360) - 180; const h = cur + THREE.MathUtils.clamp(dh, -25 * dt, 25 * dt);
  fdm.q.setFromEuler(new THREE.Euler(0, -h * D2R, 0, 'YXZ')); fdm.parkBrake = false; fdm.tl = 0.12;
}
function enterFoot(mode) {
  const b = W.standB || W.primary; const st = mode === 'arr' ? W.parkedAt : W.stand; if (!b || !st) return;
  aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true);
  disposeFlightCabin(); if (!foot.parts) foot.build({ mode, apt: b.apt, b, stand: st, dest: mode === 'dep' ? W.dest : W.cfg.apt, featured: featured(), stairsBus: mode === 'dep' && !!W.charter, apron: !!W.charter, world: W.charter ? null : { geo: W.geo, terrain, cityGroup: city.group, hood, camera } }); // [Stairs + bus] the flag rides the existing opts — [Charter apron] a charter session builds the apron build (no terminal, no world district)
  foot.enter(mode === 'dep' ? (W.charter ? 'apron' : 'hall') : 'cockpit'); foot.hideInteriors(true); W.onFoot = true; W.footMode = mode; // [Charter apron] the captain steps out beside the jet
  $('#flight').hidden = true; $('#foot').hidden = false; $('#radio').hidden = true; setView('cockpit');
  if (mode === 'dep') { if (W.charter) Charter.armApron(foot, Charter.byId(W.charter.id), scene); else Stories.arm(foot); } // [Stories era] one of the 121 waiting in the lounge has a story today — [Charter apron] on a charter flight the encounter waits at the stairs, not in a lounge
  if (mode === 'dep' && W.cfg && (W.cfg.start === 'terminal' || W.charter)) Walkaround.arm(foot); // [Walk-around preflight] terminal departures: the captain walks the jet before boarding (gate starts never arm — unchanged) — [Charter apron] and every charter departure, out on the apron
  CityWalk.arm(foot); // [Walkable cities] the downtown shuttle arms on any on-foot session whose build produced a district (dep + arr, featured airports)
  foot.onEvent = ev => {
    if (ev === 'checkedin') captainSignedIn(); // [Nothing starts until sign-in] the crew sign-in is the flight's true start
    if (ev === 'boarding') { const was = W.boarding && W.boarding.phase; if (!beginBoarding()) toast(was === 'pending' && Walkaround.pending() ? 'Boarding waits on your walk-around, Captain — finish it out on the apron, or release boarding at the aircraft door.' : was === 'pending' && !cleanDone() ? cleanWaitMsg() : 'Boarding has started. Passengers are taking their seats.', 4000); } // [Real turnaround] a refused start says WHY — walk-around first, then cleaning
    if (ev === 'deplaned') { crew.turn && crew.turn.releaseCleaners(); if (!W._deplTold) { W._deplTold = true; cabSay('Deplaning complete, Captain — the cabin is clear.'); } } // [Real turnaround + Crew voices] the last passenger out releases the held-back cleaners, and the purser says so
    if (ev === 'greet') { toast('Cabin crew: “Welcome aboard Nicofoxheart Air, captain!”', 4000); }
    if (ev === 'boarded') { audio.chime(); toast('Boarding complete', 3000); if (!foot.announced) { foot.announced = true; setTimeout(() => announce(), 1200); } }
  };
}
function announce() {
  const dest = W.dest ? (SHORT[W.dest.icao] || W.dest.city) : 'our destination';
  if (W.charter) { // [Private charter] no flight number, no crowd — the cabin is theirs
    const txt = `Welcome aboard, everyone. This is your Foxheart Charter flight to ${dest}. Boarding is complete, the door is closed, and the cabin is yours. Please fasten your seat belts — we'll take care of everything else.`;
    toast('Cabin announcement: welcome aboard your charter to ' + dest + '.', 6000); paSpeak(txt, 'PURSER'); return;
  }
  const txt = `Ladies and gentlemen, welcome aboard Nicofoxheart Air flight four one two to ${dest}. Boarding is complete. Please make sure your seat belt is fastened and your bags are stowed. We wish you a pleasant flight.`;
  toast('Cabin announcement: welcome aboard flight 412 to ' + dest + '.', 6000); paSpeak(txt, 'PURSER');
}
// ---------------------------------------------------------------- cabin life: the safety briefing.
// Once boarding completes and the door closes (gate / terminal departures only — W.boarding exists
// only there), the purser's welcome plays, then the briefing runs: four PA beats — seat belts, exits,
// oxygen masks, life vests — with a crew member demonstrating in the aisle, posed on the current beat
// (p.demoBeat drives the demo pose), and the matching card on every seatback screen. Like real life it
// plays DURING pushback and taxi-out (that is when airlines actually do the demo); it wraps only when
// the takeoff roll begins, once the aircraft is airborne, or if the flight parks/arrives — the idiom
// finishBoardingNow uses for boarding itself. (Owner playtest fix: the old version was killed by the
// pushback/taxi that follows boarding within seconds, so owners never saw it.)
const BRIEF_IDS = ['brief_belt', 'brief_exit', 'brief_oxy', 'brief_vest'];
const BRIEF_SCREENS = ['belt', 'exit', 'oxy', 'vest'];
const BRIEF_DUR = [20, 18, 19, 19]; // sim seconds per beat, sized to the spoken lines (~20 s each); the PA speech queue serialises behind them
function briefCrew(c) { const crew = c?.crowd.p.filter(p => p.crew); return crew && crew.length ? crew[crew.length - 1] : null; } // the demonstrator: the second cabin crew member, the one live() walks
function pinDemo(c, beat) { const p = briefCrew(c); if (!p) return; p.x = c.demoX ?? 0; p.z = -4.2; p.mode = 'stand'; p.act = 'demo'; p.demoBeat = beat; p.yaw = 0; p.walking = false; p.prop = null; }
function endBrief(c) { const B = W.brief; if (B) B.st = 'done'; const p = c && briefCrew(c); if (p) { p.demoBeat = null; if (p.act === 'demo') p.act = 'idle'; } if (c && c.setScreen) c.setScreen('map'); }
function startBeat(c, b) { paSay(BRIEF_IDS[b]); if (c.setScreen) c.setScreen(BRIEF_SCREENS[b]); pinDemo(c, b); }
function briefStep(dt) {
  if (W.menuMode || !W.started) return;
  const c = cabinObj(); if (!c) return;
  const B = W.brief;
  if (!B) { // trigger: boarding just completed at a gate/terminal stand and the aircraft is still there (pushback/taxi no longer suppress it — the demo runs through them)
    if (W.boarding && W.boarding.phase === 'done' && fdm.onGround && !W.parkedAt) W.brief = { st: 'wait', t: 0, beat: -1 };
    return; }
  if (B.st === 'done') return;
  if (!fdm.onGround || W.parkedAt || W.cabPhase === 'takeoff' || W.cabPhase === 'landing' || W.cabPhase === 'arrived') { endBrief(c); return; } // wrapped — the takeoff roll, airborne, or parked/arrived
  B.t += dt;
  if (B.st === 'wait') { if (B.t > 1) { B.st = 'title'; B.t = 0; if (c.setScreen) c.setScreen('safety'); pinDemo(c, null); } return; } // the purser's welcome plays first; the demo starts ~1 s behind it
  if (B.st === 'title') { pinDemo(c, null); if (B.t > 2) { B.st = 'run'; B.t = 0; B.beat = 0; startBeat(c, 0); toast('Cabin crew: safety demonstration in progress', 4500); } return; } // SAFETY card up, demonstrator cycling the poses; first beat lands ~3 s after the welcome, with a toast so a cockpit player knows it is happening
  pinDemo(c, B.beat);
  if (B.t >= BRIEF_DUR[B.beat]) { B.t = 0; B.beat++; if (B.beat >= BRIEF_IDS.length) { endBrief(c); return; } startBeat(c, B.beat); }
}
// cabin life: the trolley passes get a passenger PA as the crew director starts them (auto or manual)
function svcPaStep() {
  if (W.menuMode || !W.started) return;
  const c = cabinObj(); const st = c?.crowd.crewState?.(); if (!st) return;
  const kind = st.service ? st.service.kind : null;
  if (kind && kind !== W._svcSeen) { if (kind === 'meal') paSay('svc_meal'); else if (kind === 'drinks') paSay('svc_drinks'); else if (kind === 'collect') paSay('svc_collect'); }
  W._svcSeen = kind;
}
// ---------------------------------------------------------------- nothing starts until sign-in.
// Owner report (11 Nov): starting IN THE TERMINAL, the flight was already alive before he had done
// anything — boarding began by itself ~15 s in and the gate PA spoke in the hall, and with ATC auto
// on, the clearance was auto-requested and read out while he was still walking. A terminal departure
// now waits for its captain: until the crew sign-in (captainSignedIn, below) the boarding clock does
// not run and beginBoarding refuses every caller, ATC is held (atc.setHold — no auto-choices, no
// proactive calls to his flight, no chatter; he is on foot with no radio) and the ground interphone
// beats wait (CrewTalk env.hold). Silent GSE prep keeps running — airlines prep the aircraft before
// the crew arrives — and the crewtalk stand status reads those live vehicle states, so it stays
// truthful. Gate / runway / final / route starts have no sign-in and are untouched.
function captainSignedIn() { if (W.signedIn) return; W.signedIn = true; atc.setHold(false); }
// Past security is crew-only ground: the arch cannot be crossed without the sign-in (the terminal
// flow gates it) and the bridge / cabin / apron zones lie beyond it, so finding the captain airside
// on a departure means the sign-in happened — count it. This covers the paths that place him past
// the counter without running the counter interaction itself (the J skip releases explicitly in
// footSkip; this is the safety net for placement paths) and it cannot fire landside. The zone test
// WHITELISTS the aircraft-side tags: landside floor rects can be untagged (''), so "not hall" must
// never read as airside — inside the hall, only the geometry test (past the security wall line)
// decides.
const AIRSIDE_TAGS = new Set(['bridge', 'gatedoor', 'entry', 'door', 'aisle', 'apron']);
function captainAirside() {
  if (!W.onFoot || W.footMode !== 'dep' || !foot.parts) return false;
  if (AIRSIDE_TAGS.has(foot.zoneTag())) return true; // at the aircraft — past security by construction
  const t = foot.parts.term; if (!t || !t.flow || !t.flow.sec) return false;
  return t.group.worldToLocal(foot.pos.clone()).z < t.flow.sec.wallOut - 0.5;
}
// ---------------------------------------------------------------- real boarding: the gate session.
// At a gate departure the cabin starts EMPTY and the load waits in the lounge. Boarding is part of the
// turnaround — and it runs in the real sequence: the cabin is CLEANED first (the turnaround's cleaning
// lifecycle, env-turnaround.js — 45 s of the van actually working; at Stand 7 the captain conducts it
// himself), the purser reports the cabin clean and checked, the crew take a short prep beat, and only
// then does boarding open — on its own with automatic services, or by the captain's call (J / next
// step, or walking down the jet bridge on foot). Nobody boards a dirty cabin, on any path in.
// Groups are called rear-rows-first over the PA; on foot the lounge crowd walks the bridge for real and
// admits the cabin passengers one-for-one at the door, in the cockpit the passengers file in at the L1
// door on the same group calls. Completion runs the doors ritual (captain's call, purser's confirm)
// ahead of the purser's welcome and the safety briefing, then hands back to the departure flow.
// [Real turnaround] the departure cleaning state, read off the live turnaround: other systems
// (CrewTalk, the service panel) can ask the same question of turn.cleanDone()/cleanState().
function cleanDone() { const T = crew && crew.turn; return !!(T && T.mode === 'dep' && T.cleanDone()); }
// [Real turnaround] the truthful "waiting on cleaning" words for a refused boarding call:
// at Stand 7 cleaning is the captain's own to conduct, so an uncalled van is pointed at the
// ramp sequence panel — everywhere else (or once it is rolling) Rosa and Ken are simply
// still working, and the purser's report is the signal to wait for.
function cleanWaitMsg() { const T = crew && crew.turn; if (T && T.mode === 'dep' && !T.auto && T.cleanState() === 'away') return stand7.active ? 'Boarding waits on cabin cleaning, Captain — at Stand 7 that one is yours to call: Cabin cleaning on the ramp sequence. Boarding opens when Rosa and Ken are done.' : 'Boarding waits on cabin cleaning, Captain — call Cabin cleaning from the services panel and boarding opens when Rosa and Ken are done.'; return 'Boarding waits on cabin cleaning, Captain — Rosa and Ken are still working in there. The purser will call it when the cabin is clean and checked.'; }
function beginBoarding() {
  const S = W.boarding; if (!S || S.phase !== 'pending') return false;
  if (!W.signedIn) return false; // [Nothing starts until sign-in] every caller — the auto clock, the bridge crossing, the next step — waits for the captain
  if (!Walkaround.boardingOpen()) return false; // [Walk-around preflight] on a terminal departure boarding also waits for the captain's walk-around — or his release at the aircraft (inert on every other start: nothing armed, gate open)
  if (!cleanDone()) return false; // [Real turnaround] boarding never opens on a dirty cabin — cleaning and the cabin crew's checks finish first, on EVERY path in (auto clock, bridge, next step, foot skip, the seat)
  const c = ensureCabin(); if (!c) return false;
  S.phase = 'boarding'; S.group = 0; S.callT = 0;
  c.beginBoarding(); if (foot.parts && foot.parts.cabin === c) foot.boarding = true;
  if (W.charter) { c.setFeeder('stairs'); StairsBus.startBoarding(); } // [Stairs + bus] on the PJ-1 the bus drives the admits — no bridge, no door clock
  const dest = W.dest ? (SHORT[W.dest.icao] || W.dest.city) : 'our destination';
  audio.chime(); paSpeak(W.charter ? `Ladies and gentlemen, the Foxheart Charter flight to ${dest} is now boarding ${W.stand && W.stand.remote ? 'at the apron stand' : 'at gate ' + S.gate}. Would our charter guests please make their way to the aircraft.` : `Ladies and gentlemen, Nicofoxheart Air flight four one two to ${dest} is now boarding at gate ${S.gate}. Please have your boarding pass ready, and listen for your group number.`, 'GATE'); // [Charter apron] the charter PA names the apron, not a gate
  toast(W.charter ? 'Your clients are boarding ' + (W.stand && W.stand.remote ? 'at the apron' : 'at gate ' + S.gate) + ' — all ' + W.charter.n + ' of them.' : 'Boarding has begun at gate ' + S.gate + ' — the cabin fills group by group.', 4500); // [Charter apron]
  cabSay(W.charter ? 'Captain, your guests are coming aboard — we will look after them.' : 'Boarding now, Captain — we have them at the door. I will call you when the cabin is secure.'); // [Crew voices] the purser checks in on the interphone as the first passengers step on
  return true;
}
function callBoardingGroup(g) {
  const S = W.boarding, c = cabinObj(); if (!S || !c) return;
  S.group = g; S.callT = 0; c.callGroup(g);
  const info = c.boardingInfo(), G = info.groups[g - 1]; if (!G || G.size === 0) return; // [Private charter] an empty group (only possible on the jet's tiny manifests) is never announced — boardingStep moves past it on its own rule
  audio.chime();
  const isFinal = !info.groups.slice(g).some(x => x.size > 0); // the last group WITH anyone in it gets the final call (for airline loads that is simply the last group, as before)
  paSpeak(isFinal ? (W.charter ? `Group ${g}, our remaining charter guests, now boarding at gate ${S.gate}. This is the final call for the Foxheart Charter flight.` : `Group ${g}, all remaining passengers, now boarding at gate ${S.gate}. This is the final call for flight four one two.`) : `Group ${g}, passengers seated in rows ${G.rLo} to ${G.rHi}, now boarding at gate ${S.gate}.`, 'GATE');
}
function boardingStep(dt) { // dt is sim seconds; called from cabinStep every frame
  const S = W.boarding; if (!S || W.menuMode || !W.started) return;
  if (!W.signedIn && captainAirside()) captainSignedIn(); // [Nothing starts until sign-in] airside ⇒ signed in (see captainAirside)
  if (S.phase === 'pending') {
    // [Real turnaround] the purser reports the moment cleaning and the cabin checks are done —
    // once, to a captain who is there to hear it (if cleaning finished before sign-in, the
    // report lands on the first signed-in frame).
    if (W.signedIn && cleanDone() && !S.cleanTold) { S.cleanTold = true; cabSay('Captain — cleaning is complete and the cabin checks are done. We are ready to board.'); }
    // …and only then does the clock run: a short crew-prep beat (6 s — the cabin crew's safety
    // checks) after clean-done, then boarding opens on its own with automatic services, or at
    // Stand 7 where the captain conducts ([HOME FIELD 1a] stand7.active stands in for
    // autoServices — he runs cleaning from the sequence panel, boarding still opens itself).
    // A manual gate waits for his call, gated by the same cleanDone() inside beginBoarding().
    if ((crew.autoServices || stand7.active) && W.signedIn && cleanDone()) { S.t += dt; if (S.t > 6) beginBoarding(); }
    return;
  }
  if (S.phase !== 'boarding') return;
  const c = cabinObj(); if (!c) return;
  const info = c.boardingInfo();
  if (info.done) { S.phase = 'done'; doorsArmed(); if (foot.parts && foot.parts.cabin === c) foot.boardingDone = true;
    if (!W.onFoot) { audio.chime(); announce(); } return; } // on foot, foot's own 'boarded' event announces — the doors ritual above fires on both paths
  S.callT += dt;
  if (S.group === 0) { if (S.callT > 6) callBoardingGroup(1); return; }
  const G = info.groups[S.group - 1];
  if (G && S.group < info.groups.length && (info.gEntered >= G.size || S.callT > 55)) callBoardingGroup(S.group + 1);
}
// [Crew voices] boarding complete: the doors ritual, in the real order — the captain calls
// it on the PA, the purser confirms on the interphone. It fires on the phase→'done'
// transition (boardingStep) and on the captain's deliberate skip-ahead (finishBoardingNow,
// pushback's force-complete) — always ahead of the safety briefing, which only starts on a
// later frame once briefStep sees phase 'done'. Once per flight (W._doorsArmed).
function doorsArmed() {
  if (W._doorsArmed) return; W._doorsArmed = true;
  paSpeak('Flight attendants, prepare doors for departure and cross-check.', 'CAPTAIN');
  setTimeout(() => { if (W.boarding && W.boarding.phase === 'done') cabSay('Doors armed and cross-checked — cabin secure, captain.'); }, 2600);
}
function finishBoardingNow() { // the game's skip-ahead idiom: wrap boarding up and seat whoever is left
  const S = W.boarding; if (!S || S.phase === 'done') return;
  const c = cabinObj(); if (c) c.seatAll();
  if (foot.parts) foot.boardingDone = true;
  S.phase = 'done'; doorsArmed(); toast('Boarding complete — everyone is aboard.', 3500); // [Crew voices] a deliberate wrap-up still closes the doors properly
  StairsBus.cancel(); // [Stairs + bus] boarding wrapped up early — the bus heads back
}
function takeSeat() {
  captainSignedIn(); // [Nothing starts until sign-in] taking the seat is taking command — the gate releases here, so no path can strand the flight
  const BS = W.boarding;
  if (BS && BS.phase === 'boarding') { if (W.charter) StairsBus.collectAll(); else foot.parts?.cabin.setFeeder?.('door'); } // boarding continues behind the captain — [Stairs + bus] on a charter the bus keeps driving the admits and gathers whoever is still in the hall; on an airline flight the lounge hands over to the door clock
  else if (BS && BS.phase === 'pending') { foot.parts?.cabin.setFeeder?.('door'); } // [Real turnaround] taking the seat no longer wraps a pending session up as 'done': the cabin may still be dirty, and boarding runs its real course (clean → prep → board) behind the seated captain, on the door clock
  else { if (!foot.boardingDone) { audio.chime(); foot.boardingDone = true; foot.parts?.cabin.seatAll(); } }
  W.onFoot = false; foot.active = false; foot.hideInteriors(false);
  try { document.exitPointerLock && document.exitPointerLock(); } catch (e) { }
  $('#foot').hidden = true; $('#flight').hidden = false; setView('cockpit'); look.yaw = 0; look.pitch = -13; look.target = null;
  toast('In the captain’s seat. Press T for the radio: ask Delivery for your clearance.', 6000);
}
function parkAtGate(st) {
  const b = W.primary; placeAtStand(b, st); W.parkedAt = st; W.standB = b; W.autoTaxi = null; showTaxi(null);
  fdm.tl = 0; fdm.parkBrake = true; audio.chime(); foot.dispose(); disposeFlightCabin();
  // shut down at the gate: APU on, engines off, beacon off; the purser welcomes everyone, then the seat belt sign goes off
  Object.assign(sys.sw, { master1: false, master2: false, apuMaster: true, apuBleed: true, beacon: false }); sys.apuN = 100; sys.apuFlap = 1; W.autoStart = null;
  setTimeout(() => { if (W.parkedAt === st) paSay('arrival'); }, 1500); setTimeout(() => { if (W.parkedAt === st) setSigns(false, W.signs.smoke); }, 9000); aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true);
  setTimeout(() => { if (W.parkedAt === st) cabSay('Doors to manual and cross-checked, Captain — deplaning now.'); }, 4500); // [Crew voices] the arrival mirror of the doors ritual: after the purser's welcome PA, the doors come to manual and the passengers start out
  // [Era Four 1c] the apron arrival generalizes the charter branch: a charter
  // flight, a remote stand, or ANY field whose ground class is not 'full'
  // arrives the Era Two way — stairs + bus on the apron, no jet bridge, no
  // fake terminal lifecycle. 'full' fields with an airliner keep the gate
  // path exactly as before.
  const apronArr = !!W.charter || !!st.remote || (b.b.ground && b.b.ground.cls !== 'full');
  foot.build({ mode: 'arr', apt: b.apt, b, stand: st, dest: W.cfg.apt, featured: featured(), apron: apronArr, world: apronArr ? null : { geo: W.geo, terrain, cityGroup: city.group, hood, camera } }); foot.hideInteriors(false); // [Charter apron] a charter arrival builds the apron session — the captain steps off onto the apron
  crew.atStand(aircraft, ground, true);
  crew.turn.holdCleaners(); // [Real turnaround] the arrival cleaners hold back until deplaning completes — nobody cleans around passengers still leaving (the turnaround releases them itself if the captain never steps out)
  if (apronArr) StairsBus.setupArrival(scene, aircraft, ground(aircraft.position.x, aircraft.position.z).h, W.charter ? W.charter.n : (TYPE.cabin.pax || 0)); else st.jb?.userData?.setDocked?.(true); // [Stairs + bus] an apron arrival gets the stairs + bus, not the bridge
  toast(apronArr ? 'Parked on the apron at ' + b.apt.icao + '. Press Enter to stand up and walk out with ' + (W.charter ? 'your clients.' : 'the passengers.') : 'Parked at gate ' + st.gateName + '. Press Enter to stand up and walk out with the passengers.', 6000); // [Charter apron] — [Era Four 1c] apron wording at any non-full field
}
function finishTrip() {
  if (W.tripDone) return; W.tripDone = true; try { document.exitPointerLock && document.exitPointerLock(); } catch (e) { }
  const s = lastScore; const from = W.cfg.apt, to = W.primary.apt;
  const entry = { date: new Date().toISOString().slice(0, 16).replace('T', ' '), mode: W.charter ? 'charter' : 'trip', apt: from.icao + '→' + to.icao, rwy: s?.rwy || '-', fpm: s?.fpm ?? '-', score: s?.score ?? '-', grade: s?.grade || '-', wx: W.wx, tod: fmtTime(W.tod) };
  // [Era Four 1a · Amend] planned vs flown, recorded factually and never graded:
  // the filed route, the route as flown, and each amendment's time. Arriving at
  // the amended destination earns the Trust Record's one binary line.
  if (W.amend && W.amend.list.length) { entry.planned = from.icao + '→' + W.amend.filed.icao; entry.flown = entry.apt; entry.amends = W.amend.list.map(a => a.to + ' @ ' + fmtTime(a.tod)); if (to.icao === W.amend.list[W.amend.list.length - 1].to) entry.trustAmend = true; }
  // [Era Four 1c] an unplanned arrival (no amend, no divert — the captain
  // simply landed somewhere else) records planned-vs-flown the same factual
  // way, flagged unplanned, with NO trust line and NO grading: the plan is
  // recorded, never judged.
  else if (W.unplanned && W.unplanned.filed && W.unplanned.filed !== to.icao) { entry.planned = from.icao + '→' + W.unplanned.filed; entry.flown = entry.apt; entry.unplanned = true; }
  if (W.damage) { entry.damage = W.damage.tier === 3 ? 'destructive' : W.damage.tier === 2 ? 'severe' : 'hard'; entry.fire = !!W.damage.fire; } // [Hard landings] the trip entry records the damaged arrival factually, like planned-vs-flown
  const log = store.get('log', []); log.unshift(entry); store.set('log', log.slice(0, 200));
  writePos(to.icao); // [Era Four 1d] the jet IS at the arrival field now — walk-out and damaged ended-in-place alike, both endings flow through here
  const storyLetter = Stories.completeTrip({ from: from.icao, to: to.icao }); // [Stories era] their letter lands with the trip (route as actually flown — a divert writes the divert field)
  const charterNote = W.charter ? Charter.completeTrip({ from: from.icao, to: to.icao, score: s?.score ?? null, grade: s?.grade || null, fpm: s?.fpm ?? null }) : null; // [Private charter] the clients' note lands with the trip, the landing recorded as their satisfaction
  const amendLine = entry.amends ? `<p style="color:var(--mute);margin:8px 0 0">Filed ${entry.planned} · flown ${entry.flown} — amended in the air (${entry.amends.join(', ')}).</p>` : entry.unplanned ? `<p style="color:var(--mute);margin:8px 0 0">Filed ${entry.planned} · flown ${entry.flown} — landed where the day took you.</p>` : ''; // [Era Four 1a] planned vs flown, stated plainly — [Era Four 1c] the unplanned line states the same facts with no amend language
  $('#resultBox').innerHTML = `<span class="eyebrow">Trip complete · ${from.icao} → ${to.icao}</span><h2>Welcome to ${SHORT[to.icao] || to.city}</h2><p style="color:var(--mute);margin:0">${W.charter ? 'Your charter is in the logbook' : 'Flight 412 is in the logbook'}${s ? ` with a ${s.grade} landing (${s.score}/100, ${s.fpm} fpm)` : ''}. ${W.charter ? 'Thank you for looking after them, captain.' : 'Thanks for flying Nicofoxheart Air.'}</p>${amendLine}${storyLetter ? '<p style="color:var(--fox2);margin:8px 0 0">✉ A letter is waiting in your logbook.</p>' : ''}${charterNote ? '<p style="color:var(--fox2);margin:8px 0 0">✦ Your clients left a note in the Charter Book.</p>' : ''}<div class="btnrow"><button class="go" id="rMenu">Main menu</button><button class="go ghost" id="rCont">Keep exploring</button></div>`;
  // [Hard landings] a WRECKED arrival (tier 2/3) ends in place with the response
  // on scene: the bookkeeping above (logbook, Stories, Charter) all still
  // lands, but NO dialog is shown — the captain stays with the aircraft and
  // the crews. [Leeway Nov 29] a tier 1 arrival reaches this through the gate
  // like any other flight, so she gets the normal trip-complete dialog — the
  // logbook entry above still records the hard landing.
  if (W.damage && W.damage.tier >= 2) { $('#result').hidden = true; toast(W.damage.fire ? 'The trip ends here — fire crews have her. The landing is in your logbook.' : 'The trip ends here — she is going nowhere on that gear. The landing is in your logbook.', 7000); return; }
  $('#result').hidden = false; $('#rMenu').onclick = () => { $('#result').hidden = true; toMenu(); }; $('#rCont').onclick = () => { $('#result').hidden = true; W.tripDone = false; };
}
function nearestFreeStand(maxD) { const b = W.primary; if (!b) return null;
  // [Era Four 1c] graceful degrade at a field with no usable stands: an apron
  // stand derived from the field's OWN geometry (never a snapshot of wherever
  // the jet happened to stop — [owner defect] a stop-point stand can sit in
  // the generated town; an airport-derived spot cannot). When the primary is
  // not full-detail, or has no stands at all, and the aircraft is on the
  // ground after a touchdown inside the field's ground zone, the spot is the
  // build's placed apron when it placed one, else abeam the main runway on
  // the apron side, offset clear of the strip, inside the footprint (cached
  // on W so every caller — prompt, park, taxi-in — agrees on the same object).
  const synth = () => { if (!fdm.onGround || !fdm.td) return null; const g0 = ground(fdm.pos.x, fdm.pos.z); if (!g0.apt || g0.apt !== b) return null;
    if (W._synthStand && W._synthStand._for === b) return W._synthStand;
    const g = b.geom; if (!g || !g.runways || !g.runways.length) return null;
    const main = [...g.runways].sort((p, q) => q.L - p.L)[0], hdgOf = (dx, dz) => (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
    let sx, sz, sh;
    if (b.b && b.b.ground && b.b.ground.placed && g.apron) { sx = g.apron.x; sz = g.apron.z; sh = hdgOf(g.apron.dx, g.apron.dz); } // the build placed a real apron site clear of every strip — park on it
    else { const nx = -main.dir.z, nz = main.dir.x, side = Math.sign((g.apron.x - main.cx) * nx + (g.apron.z - main.cz) * nz) || 1, off = main.W / 2 + 110; sx = main.cx + nx * off * side; sz = main.cz + nz * off * side; sh = hdgOf(main.dir.x, main.dir.z); } // abeam the main runway, apron side, 110 m clear of the strip edge
    const st = { x: sx, z: sz, s: 0, gate: 'Apron', gateName: 'Apron', outHdg: sh, inHdg: sh, used: true, jb: null, remote: true, synth: true, _for: b }; W._synthStand = st; return st; };
  if (!b.full) return synth();
  if (W.charter) { const rs = charterRemoteStand(b); if (rs) { const d = Math.hypot(b.x + rs.x - fdm.pos.x, b.z + rs.z - fdm.pos.z); return d < maxD ? rs : null; } return synth(); } // [Charter apron] a charter flight parks at its remote stand, never a gate — [Era Four 1c] with no anchor stand, park where you stopped
  let best = null, bd = maxD; for (const st of b.b.stands) { if (st.used && st !== W.arrStand) continue; const d = Math.hypot(b.x + st.x - fdm.pos.x, b.z + st.z - fdm.pos.z); if (d < bd) { bd = d; best = st; } } return best || (b.b.stands.length ? null : synth()); }
// The nearest airport this jet can actually land at, from the whole world data (every airport object
// carries its runway lengths — no need to be built or streamed in first, so a mid-ocean emergency still
// finds the real nearest field). Suitable = longest PAVED runway >= 1,900 m, the game's own landing floor
// (the same 1,900 m the old built-only divert used). Nearest by direct distance wins, nothing else scores:
// the origin and the destination are ordinary candidates — the origin is picked only when it genuinely
// is the closest suitable field, never because it is where you came from.
let _suitMemo = null;
function nearestSuitable(lat, lon) {
  const key = Math.round(lat * 20) + ',' + Math.round(lon * 20); // ~3 NM cells: the radio options ask often
  if (_suitMemo && _suitMemo.key === key) return _suitMemo.out;
  let best = null, bd = 1e18, brwy = 0;
  for (const a of World.airports) {
    let L = 0; for (const r of a.runways) if ((r.surface === 'A' || r.surface === 'C') && r.lengthFt * FT > L) L = r.lengthFt * FT;
    if (L < 1900) continue;
    const d = haversine(lat, lon, a.lat, a.lon); if (d < bd) { bd = d; best = a; brwy = L; }
  }
  const out = best ? { apt: best, distNm: bd / NM, rwyM: Math.round(brwy) } : null;
  _suitMemo = { key, out }; return out;
}
// [Era Four 1e · The Sky Offers] the honest reach: how far the fuel actually in
// the tanks carries this aeroplane from here. Pure display arithmetic on the
// fdm's own numbers — the current ΣN1 burn rate through the same formula fdm.js
// burns by (signed load sheet's burnFactor included), a 45-minute reserve held
// back at that rate, at the current groundspeed. No new physics: if the tanks
// or the burn change, the ring tells the truth about the new numbers. The
// alternate list is the divert standard (nearest suitable fields), memoised
// per ~3 NM cell like nearestSuitable; the in-reach flags are recomputed from
// the live radius on every call.
let _altMemo = null;
function suitableAlts(lat, lon) {
  const key = Math.round(lat * 20) + ',' + Math.round(lon * 20);
  if (_altMemo && _altMemo.key === key) return _altMemo.list;
  const list = [];
  for (const a of World.airports) { let L = 0; for (const r of a.runways) if ((r.surface === 'A' || r.surface === 'C') && r.lengthFt * FT > L) L = r.lengthFt * FT; if (L < 1900) continue; list.push({ apt: a, distNm: haversine(lat, lon, a.lat, a.lon) / NM }); }
  list.sort((x, y) => x.distNm - y.distNm);
  const out = list.slice(0, 6); _altMemo = { key, list: out }; return out;
}
function reachInfo() {
  const f = fdm, ll = W.geo.toLatLon(f.pos.x, f.pos.z);
  const burnKgS = ((f.engRun[0] ? f.n1[0] : 0) + (f.engRun[1] ? f.n1[1] : 0)) * 0.0095 * (f.spec.thrust / 120000) * (f.burnFactor || 1); // kg/s — fdm.js's own burn line, factored the same way
  const gsKt = Math.hypot(f.vel.x, f.vel.z) / KT;
  const usableKg = Math.max(0, f.fuel - burnKgS * 2700); // the 45-minute reserve, held at the current burn rate
  const nm = burnKgS > 0.01 && gsKt > 25 ? usableKg / burnKgS / 3600 * gsKt : 0;
  const alts = suitableAlts(ll.lat, ll.lon).map(a => ({ icao: a.apt.icao, x: W.geo.x(a.apt.lon), z: W.geo.z(a.apt.lat), distNm: a.distNm, inReach: a.distNm <= nm }));
  return { nm, burnKgS, fuelKg: f.fuel, gsKt, alts };
}
function updateDivertBtn() { const b = $('#divertBtn'); if (!b) return; const A = atc.divertApt || W.divertApt; const on = !!A;
  if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
  b.title = on ? `Diverting to ${A.icao} (${SHORT[A.icao] || A.city}) — click to cancel the diversion and continue to ${atc.divertedFrom ? atc.divertedFrom.icao + ' (' + (SHORT[atc.divertedFrom.icao] || atc.divertedFrom.city) + ')' : 'your destination'}` : 'Divert to the nearest suitable airport (U) — ATC clears you there and the map lights it up amber'; }
function clearDivertDisplay() { if (W.divertApt || nav.divert) { nav.setDivert(null); W.divertApt = null; if (atc.divertApt) atc.divertApt = null; updateDivertBtn(); } }
const atcCtx = {
  state() { const d = W.ils ? ilsDeviation(W.ils, fdm.pos) : null; const arr = atc.arr; const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z);
    const gs = Math.hypot(fdm.vel.x, fdm.vel.z); const arrIls = W.ils && W.ils.apt === arr && W.ils !== W.depIls ? W.ils : (W.cfg?.start === 'final' ? W.ils : null);
    return { onGround: fdm.onGround, gsKt: gs / KT, altFt: fdm.pos.y / FT, aglFt: fdm.ra / FT, vsFpm: fdm.vel.y / FT * 60, distArrNm: arr ? haversine(ll.lat, ll.lon, arr.lat, arr.lon) / NM : 999, thrNm: d && d.valid ? d.thrDist / NM : 99, locCaptured: fdm.ap.lat === 'LOC',
      lat: ll.lat, lon: ll.lon, ias: fdm.ias, trk: gs > 15 ? (Math.atan2(fdm.vel.x, -fdm.vel.z) * R2D + 360) % 360 : fdm.euler().hdg, tl: fdm.tl, gearDown: fdm.gearDown, flaps: fdm.flapIdx, apOn: fdm.ap.on,
      locDots: d && d.valid ? d.locDots : 0, gsDots: d && d.valid ? d.gsDots : 0, onDepRwy: onRunwayOf(W.depIls), onArrRwy: onRunwayOf(arrIls) }; },
  assist: () => fdm.assist, pushing: () => !!W.push, boardingDone: () => !W.boarding || W.boarding.phase === 'done', // [Departure rush fix] ATC offers/executes pushback only once boarding is complete; starts with no boarding session (runway/final/air) have W.boarding null and are unaffected
  onRoute: () => !!(W.route && fdm.ap.lat === 'NAV'),
  navTrack() { // [Playtest fix · check heading] the pilot's navigation truth for ATC's heading
    // monitor: when he is established on a route — AP engaged in NAV, steering the active leg —
    // the desired track is the LIVE bearing to that leg's waypoint (world frame, the same frame
    // as state().trk). The route bends leg to leg, so this is the only honest standard; a frozen
    // assigned heading, or a direct bearing to a fix his plan sequences past, is not. Null when
    // he is not on a route (vectors / HDG select / AP off): there ATC's own assignment rules.
    const ap = fdm.ap; if (!ap.on || fdm.onGround || ap.lat !== 'NAV') return null;
    if (ap.route && ap.route.length) { const wp = ap.route[Math.min(ap.wp, ap.route.length - 1)]; if (wp && wp.x != null) { const dx = wp.x - fdm.pos.x, dz = wp.z - fdm.pos.z; if (dx * dx + dz * dz > 100) return { trk: (Math.atan2(dx, -dz) * R2D + 360) % 360, leg: wp.name || null }; } return null; }
    if (nav.arr) { const dx = W.geo.x(nav.arr.lon) - fdm.pos.x, dz = W.geo.z(nav.arr.lat) - fdm.pos.z; return { trk: (Math.atan2(dx, -dz) * R2D + 360) % 360, leg: nav.arr.icao }; }
    return null;
  },
  fcu(o) { // the first officer sets what ATC assigned (not in Realistic assist)
    if (fdm.assist === 'realistic') return false; const ap = fdm.ap, parts = [];
    if (o.alt != null && !['G/S', 'FLARE', 'ROLL OUT'].includes(ap.vert)) { ap.alt = o.alt; parts.push('ALT ' + o.alt.toLocaleString('en-US')); }
    if (o.hdg != null && ap.lat !== 'LOC' && !(W.route && ap.lat === 'NAV')) { ap.hdg = Math.round(o.hdg) % 360 || 360; if (ap.on && ap.lat === 'NAV') ap.lat = 'HDG'; parts.push('HDG ' + String(ap.hdg).padStart(3, '0')); }
    if (o.spd != null) { ap.spd = o.spd; parts.push('SPD ' + o.spd); }
    if (parts.length) toast('First officer set ' + parts.join(' · '), 3000); return true; },
  fixNear(A) { const k = 'fix_' + A.icao; if (k in W) return W[k]; let best = null, bd = 40; for (const n of World.navaids) { if (n.type[0] !== 'V' || Math.abs(n.lat - A.lat) > 0.8) continue; const d = haversine(A.lat, A.lon, n.lat, n.lon) / NM; if (d < bd) { bd = d; best = n; } } return (W[k] = best && { id: best.id, lat: best.lat, lon: best.lon }); },
  approachGeo() { const A = atc.arr, E = atcCtx.arrEnd(); const il = ilsFor(A, E, aptPos(A)); const d = ilsDeviation(il, fdm.pos); const ix = il.thr.x - il.dir.x * 14 * NM - fdm.pos.x, iz = il.thr.z - il.dir.z * 14 * NM - fdm.pos.z;
    return { ipHdg: (Math.atan2(ix, -iz) * R2D + 360) % 360, ipNm: Math.hypot(ix, iz) / NM, thrNm: d.thrDist / NM, crossNm: d.cross / NM }; },
  exitInfo() { const e = exitConn(); return { side: atcCtx.exitSide(), name: e ? e.conn.name : null }; },
  // emergencies: what is wrong, souls on board, endurance, the nearest suitable airport (see nearestSuitable)
  emergency: () => fails.emergency ? { kind: fails.emergency, nature: fails.nature() } : null, souls: () => W.souls || 156, fuelMin: () => Math.round(fdm.fuel / 2500 * 60),
  divert() { const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z); const c = nearestSuitable(ll.lat, ll.lon); return c ? { apt: c.apt, distNm: c.distNm, rwyM: c.rwyM } : { apt: atc.arr || atc.dep }; },
  divertShown(A) { W.divertApt = A || null; nav.setDivert(A || null); updateDivertBtn(); }, // ATC lights / clears the amber divert target on the ND + HUD strip
  setArr(A) { atc.arr = A; W.dest = A; if (W.ils && W.ils.apt !== A) { W.ils = fdm.ap.ils = null; } },
  // [Era Four 1a · Amend] the re-plan verb's session hooks, mirroring divertShown:
  // candidates for the pick list (nearest suitable fields, the divert standard —
  // longest paved runway >= 1,900 m — with the filed destination always offered
  // first once an amendment is live, so the captain can amend back), the moment
  // an amendment lands (ghost line + record + the cabin PA), and small lookups.
  amendCands() { const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z); const list = [];
    for (const a of World.airports) { let L = 0; for (const r of a.runways) if ((r.surface === 'A' || r.surface === 'C') && r.lengthFt * FT > L) L = r.lengthFt * FT; if (L < 1900 || a === atc.arr) continue; list.push({ apt: a, distNm: haversine(ll.lat, ll.lon, a.lat, a.lon) / NM }); }
    list.sort((x, y) => x.distNm - y.distNm); const top = list.slice(0, 5);
    if (atc.amendedFrom && atc.amendedFrom !== atc.arr && !top.some(x => x.apt === atc.amendedFrom)) top.unshift({ apt: atc.amendedFrom, distNm: haversine(ll.lat, ll.lon, atc.amendedFrom.lat, atc.amendedFrom.lon) / NM });
    return top; },
  amendShown(A, filed) { if (!W.amend) W.amend = { filed, list: [] }; const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z);
    W.amend.list.push({ to: A.icao, tod: W.tod, lat: +ll.lat.toFixed(3), lon: +ll.lon.toFixed(3) });
    nav.setGhost(A === filed ? null : filed); // the original route stays on the ND as a ghost until the plan matches it again
    if (!W.charter) paSay('amend'); }, // commercial amends acknowledge the passengers — one calm line; charter amends freely, no PA
  aptByIcao: icao => World.byIcao.get(icao) || null,
  // [Era Four 1e · The Sky Offers] offer-deck lookups: the per-flight radio-quiet
  // setting, and nearest-suitable searches (the divert standard — longest paved
  // runway >= 1,900 m) with exclusions, for the company alternate near the
  // destination and the charter client's extra leg near the route.
  offersQuiet: () => !!W.offersQuiet,
  nearSuitable(lat, lon, excl) { const ex = new Set(excl || []); let best = null, bd = 1e18; for (const a of World.airports) { if (ex.has(a.icao)) continue; let L = 0; for (const r of a.runways) if ((r.surface === 'A' || r.surface === 'C') && r.lengthFt * FT > L) L = r.lengthFt * FT; if (L < 1900) continue; const d = haversine(lat, lon, a.lat, a.lon); if (d < bd) { bd = d; best = a; } } return best; },
  nearDestAlt(arr, dep) { if (!arr) return null; const A = atcCtx.nearSuitable(arr.lat, arr.lon, [arr.icao, dep && dep.icao]); if (!A) return null; return haversine(arr.lat, arr.lon, A.lat, A.lon) / NM <= 150 ? A : null; }, // "near the destination" is capped honestly at 150 NM — beyond that the sky stays silent
  isCharter: () => !!W.charter,
  rescue: () => rescueDispatch(),
  weather() { const A = atc.apt(); const temp = (W.realWx && W.realWxReport && W.realWxReport.tempC != null) ? W.realWxReport.tempC : Math.round(({ desert: 31, tropical: 29, subtropical: 26, mediterranean: 21, temperate: 13, 'temperate-green': 12, boreal: 4 })[climateFor(A.lat, A.lon)] ?? 18) - (W.wx === 'rain' ? 3 : 0); // [Real Weather] ATC reports the real temperature too
    return { kind: W.wx, dir: W.windFrom, kt: W.windKt, gust: W.gust > 2.5, vis: sky.weather.vis, temp, utcMin: W.tod - tzFor(A) * 60, localMin: W.tod }; },
  // [Traffic density] enroute overflights (kind 'enr') report vs 0 — they cruise level; the h>1 climb guess below is for departures only.
  traffic() { const e = fdm.euler(); return traffic.list.map(a => { if (!a.type) a.type = [['737', 'seven three seven'], ['A320', 'Airbus three twenty'], ['E175', 'Embraer one seventy five'], ['787', 'seven eight seven'], ['A350', 'Airbus three fifty']][(Math.random() * 5) | 0]; const dx = a.x - fdm.pos.x, dz = a.z - fdm.pos.z; const brg = Math.atan2(dx, -dz) * R2D; let rel = ((brg - e.hdg) % 360 + 360) % 360; a.clock = String(Math.round(rel / 30) || 12); a.distNm = Math.hypot(dx, dz) / NM; a.dAltFt = (a.y - fdm.pos.y) / FT; a.vs = a.phase && a.phase !== 'air' ? 0 : a.kind === 'arr' ? -700 : a.kind === 'enr' ? 0 : a.h > 1 ? 1800 : 0; return a; }); },
  arrEnd() { if (W.ils && W.ils.apt === atc.arr) return W.ils.end; return activeRunwayEnd({ geom: airportGeometry(atc.arr) }) || airportGeometry(atc.arr).ends[0]; },
  runwayBusy(apt, E) {
    // [Playtest fixes Nov 14] (P1) ONE occupancy model, shared with traffic
    // itself: Traffic.runwayUse sees every phase (ground movers on the strip
    // included). The old inline test read air-phase traffic only, so the tower
    // cleared the captain for takeoff over a jet sitting on the runway. The
    // airport match is by WORLD POSITION: ATC holds the airport DATA record
    // while traffic holds the built record — different objects, same airport,
    // and neither carries a shared id field.
    if (!traffic.gnd || !apt) return { busy: false };
    const P = aptPos(apt);
    if (!P || P.distanceTo(traffic.aptPos) > 2000) return { busy: false };
    return traffic.runwayUse(E);
  },
  pushFace() { const u = pushDir(); return u ? compass(u) : 'west'; },
  startPushback, pushDone: () => !!(W.push && W.push.done), crewState: () => ({ state: crew.state, t: +crew.t.toFixed(1), push: W.push && +W.push.t.toFixed(1), tug: crew.tug.visible, cones: crew.cones.filter(c => c.visible).length, chocks: crew.chocks.filter(c => c.visible).length }),
  taxiOut() { return taxiOutRoute(); }, taxiIn() { return taxiInRoute(); }, showTaxi,
  nearHold() { return !!(W.taxiR && W.taxiR.holdPt && fdm.pos.distanceTo(W.taxiR.holdPt) < 200); },
  armIls(hdg, alt) { const A = atc.arr, E = atcCtx.arrEnd(); W.ils = fdm.ap.ils = ilsFor(A, E, aptPos(A)); atc.setAssigned(alt);
    if (fdm.ap.on) { if (hdg != null) { fdm.ap.lat = 'HDG'; fdm.ap.hdg = hdg; if (fdm.ap.route) fdm.ap.route = null; } fdm.ap.alt = alt; fdm.ap.locArmed = fdm.ap.gsArmed = fdm.ap.appr = true; } },
  vectorHeading() { const A = atc.arr, E = atcCtx.arrEnd(); const il = ilsFor(A, E, aptPos(A)); const d = ilsDeviation(il, fdm.pos); const c = E.hdg; const h = Math.abs(d.cross) < 600 ? c : c + (d.cross > 0 ? -30 : 30); const hh = Math.round(((h % 360) + 360) % 360 / 10) * 10 || 360;
    const cur = fdm.euler().hdg; return { hdg: hh, turn: (((hh - cur + 540) % 360) - 180) >= 0 ? 'right' : 'left' }; },
  exitSide() { const E = atcCtx.arrEnd(); const b = W.built.find(x => x.apt === atc.arr); const net = b?.b.taxiNet.find(t => t.r.a === E || t.r.b === E); if (!net) return 'right'; return (net.r.a === E) === (net.sd > 0) ? 'right' : 'left'; },
  atGate() { const st = W.arrStand; if (!st || !W.primary) return false; return Math.hypot(W.primary.x + st.x - fdm.pos.x, W.primary.z + st.z - fdm.pos.z) < 60 && Math.hypot(fdm.vel.x, fdm.vel.z) < 2; },
};
// ---------------------------------------------------------------- [Era Four · FINGERS S1] free-talk radio host adapter
// The engine (js/env-fingers.js) is dependency-free; everything sim-shaped
// reaches it through this adapter over atcCtx. Pilot lines ride
// atc.other('AIR', …) so voices hash per callsign like ambient chatter and
// pumpTx serializes them behind ATC (ATC always wins the speaker — the
// engine's tick holds replies while atcBusy()). The captain's typed lines go
// straight into atc.log as ME — NOT atc.me(), so a typed line never drops
// chatter or triggers a facility switch.
let fingers = null;
const COMPASS8 = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const compassPt = deg => COMPASS8[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const DIGW = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const spokenNum = n => String(Math.round(Math.abs(n))).split('').map(c => DIGW[+c]).join(' ');
function fingersHost() {
  return {
    traffic: () => atcCtx.traffic().map(a => { const trk = a.dir ? (Math.atan2(a.dir.x, -a.dir.z) * R2D + 360) % 360 : null; return { ...a,
      fromDir: a.kind === 'arr' && trk != null ? compassPt(trk + 180) : undefined, // his true inbound bearing, reversed: where he is coming FROM
      toDir: a.kind === 'dep' && trk != null ? compassPt(trk) : undefined,
      // busyNearField (spec §2.1: too busy to chat), calibrated to this sim's
      // traffic lifecycle — traffic.js arrivals fly ONE 16 km final (s from
      // -16000 m) and departures despawn at h 1200 m, so the plan's 10 NM /
      // 1,500 ft absolutes would mark every aircraft busy for its entire
      // life. The sim's own runwayUse conventions are the honest scale:
      // an arrival is busy on SHORT final (s > -6000, ≈3 NM), a departure
      // while holding or in initial climb (hold > 0 or h < 250 m).
      busyNearField: a.kind === 'arr' ? (a.s != null && a.s > -6000) : (a.kind === 'dep' && a.phase === 'air' && ((a.hold || 0) > 0 || (a.h || 0) < 250)) }; }),
    state: () => atcCtx.state(),
    weather: () => { const w = atcCtx.weather(); return { kind: W.wx, ride: W.gust > 2.5 ? 'chop' : 'smooth', windD: w.dir + ' at ' + w.kt, windS: spokenNum(w.dir) + ' at ' + spokenNum(w.kt) }; },
    me: () => ({ csD: atc.cs, csS: atc.csS, typeS: (currentType()?.name || 'jet').replace(/-style$/, ''), destCity: atc.arr?.city, origCity: atc.dep?.city }),
    arrCity: () => atc.arr?.city, depCity: () => atc.dep?.city,
    geo: () => { const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z); const near = nearestAirports(ll.lat, ll.lon, 70000, 1)[0]; return near ? (SHORT[near.icao] || near.city) : null; },
    tod: () => W.tod, quiet: () => atc.offerState === 'quiet',
    atcBusy: () => !!(atc.tx || atc.queue.length),
    emit: ev => { if (ev.who === 'ME') { atc.log.push({ who: 'ME', fac: atc.cs, text: ev.d, t: atc.t }); if (atc.log.length > 80) atc.log.shift(); atc.emit(); }
      else if (ev.who === 'PILOT') atc.other('AIR', ev.cs, { d: ev.d, s: ev.s });
      else atc.note(ev.d); },
  };
}
// radio panel
let radioOpen = false;
function renderRadio() {
  const r = $('#radio'); if (!r) return;
  const t = atc.tuned; $('#rFreq').textContent = t ? t.mhz.toFixed(t.mhz * 100 % 5 ? 3 : 2) + (t.real ? '' : '*') : '---.--'; $('#rName').textContent = t ? t.name.toUpperCase() : '';
  const A = atc.apt ? atc.apt() : null;
  const airN = fingers ? fingers.inRange().length : 0, airDim = !fingers || fingers.sterile(); // [FINGERS S1] the AIR row: count badge from the engine, dimmed under the sterile line
  $('#rFacs').innerHTML = (A ? ['ATIS', 'DEL', 'GND', 'TWR', 'DEP', 'CTR', 'APP'].map(k => { const f = k === 'CTR' ? atc.fac('CTR') : facility(A, k); return `<button class="rfac" data-k="${k}" aria-pressed="${t && t.kind === k}"><b>${k}</b><span>${f.mhz.toFixed(f.mhz * 100 % 5 ? 3 : 2)}${f.real ? '' : '*'}</span></button>`; }).join('') : '')
    + `<button class="rfac${airDim ? ' rdim' : ''}" data-k="AIR" aria-pressed="${t && t.kind === 'AIR'}"><b>AIR${airN ? ' · ' + airN : ''}</b><span>${AIR_FACILITY.mhz.toFixed(2)}*</span></button>`;
  $$('#rFacs .rfac').forEach(b => b.onclick = () => { if (b.dataset.k !== 'AIR' && fingers) fingers.endThread(); atc.tune(b.dataset.k); canvas.focus(); });
  $('#rLog').innerHTML = atc.log.slice(-9).map(l => `<div class="rl ${l.who === 'ME' ? 'me' : l.other ? 'oth' : ''}"><b>${l.who === 'ME' ? 'YOU' : l.fac.toUpperCase()}</b> ${l.text}</div>`).join('') || '<div class="rl"><b>RADIO</b> Pick a call below. Frequencies marked * are simulated; the rest are from the airport data.</div>';
  const lg = $('#rLog'); lg.scrollTop = lg.scrollHeight;
  if (t && t.kind === 'AIR' && fingers) renderAirOpts(); // [FINGERS S1] on fingers, the options area is the sky
  else { const opts = atc.options(); $('#rOpts').innerHTML = opts.length ? opts.map((o, i) => `<button class="ropt" data-id="${o.id}"><kbd>${i + 1}</kbd><span>${o.label}</span><small>${o.kind} ${o.freq}</small></button>`).join('') : '<div class="rnone">Nothing to say right now. Fly the aircraft; ATC will call you.</div>';
  $$('#rOpts .ropt').forEach(b => b.onclick = () => { atc.choose(b.dataset.id); canvas.focus(); }); }
  { const ra = $('#rAuto'), rs = $('#rSpeak'); if (ra) ra.checked = atc.auto; if (rs) rs.checked = atc.speakMe; }
  updateDivertBtn();
  // (spoken lines are shown by the shared subtitle bar, in sync with the voice)
}
// [FINGERS S1] the AIR options area: sterile note / in-range hail list / an open
// thread's quick-lines (the scripted floor), plus the free-text input row.
// The input's value + focus survive re-renders (atc.emit fires constantly);
// Enter transmits via engine.say(), Esc returns focus to the aircraft, and
// the global key handler already suspends sim hotkeys while an INPUT has focus.
function renderAirOpts() {
  const box = $('#rOpts'); if (!box || !fingers) return;
  const old = $('#rSay'), keep = old ? { v: old.value, f: document.activeElement === old } : null;
  const sterile = fingers.sterile(), snap = fingers.snapshot();
  let h = '';
  if (sterile) h += `<div class="rnone">${FRAG.sterileNote}</div>`;
  if (fingers.state === 'open' || fingers.state === 'hail' || fingers.state === 'standby') {
    if (snap.partner) h += `<div class="rnone">On fingers with ${snap.partner.cs} — ${snap.partner.name}, flying ${snap.partner.temp === 'quiet' ? 'a quiet frequency' : 'the same sky'}. Tune away and the thread closes, no ceremony.</div>`;
    h += fingers.quickLines().map((q, i) => `<button class="ropt" data-q="${i}"><kbd>${i + 1}</kbd><span>${q}</span><small>AIR 123.45</small></button>`).join('');
  } else {
    const list = fingers.inRange();
    h += list.length ? list.map((a, i) => { const p = seedPilot(a, REGION_CS.US); return `<button class="ropt" data-hail="${i}"><kbd>${i + 1}</kbd><span>Hail ${p.cs} · ${a.type ? a.type[1] : 'jet'}</span><small>${Math.max(1, Math.round(a.distNm))} NM · ${a.clock || '12'} o'clock</small></button>`; }).join('')
      : '<div class="rnone">No one in range on fingers. The sky is quiet up here.</div>';
  }
  h += `<div class="rinputrow"><input id="rSay" type="text" autocomplete="off" spellcheck="false" placeholder="Type on fingers — Enter to transmit, Esc to fly"><button class="ropt rsend" id="rSend">TX</button></div>`;
  box.innerHTML = h;
  $$('#rOpts [data-hail]').forEach(b => b.onclick = () => { fingers.hail(fingers.inRange()[+b.dataset.hail]); renderRadio(); });
  $$('#rOpts [data-q]').forEach(b => b.onclick = () => { fingers.say(fingers.quickLines()[+b.dataset.q]); renderRadio(); });
  const inp = $('#rSay'), send = () => { const v = inp.value.trim(); if (v) { fingers.say(v); inp.value = ''; } renderRadio(); };
  $('#rSend').onclick = () => { send(); inp.focus(); };
  inp.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') send(); else if (ev.key === 'Escape') { inp.blur(); canvas.focus(); } });
  if (keep) { inp.value = keep.v; if (keep.f) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) { } } }
}
atc.on(() => renderRadio()); atc.onNote = t => toast(t, 4000);
function paKey(n) { if (n === 0) setSigns(!W.signs.belt, W.signs.smoke); else { const l = PA_LINES[n - 1]; if (l) paSay(l.id); } }
function toggleRadio(v) { radioOpen = v ?? !radioOpen; $('#radio').hidden = !radioOpen; if (radioOpen && svcPanel.open) svcPanel.toggle(false); if (radioOpen && paOpen) togglePA(false); if (radioOpen) $('#atcCap').style.opacity = 0; renderRadio(); }
// ---------------------------------------------------------------- cabin PA, signs, passenger comfort, cabin camera
let paOpen = false; const paLog = [];
W.signs = { belt: true, smoke: true };
const CC = { v: 78, cd: {}, warnT: 0, why: null, hints: {} };
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function cabinObj() { return foot.parts?.cabin || W.flightCabin || null; }
function ensureCabin() {
  let c = cabinObj(); if (c) return c; const A = W.cfg?.apt || W.apt; if (!A) return null;
  c = buildCabin(A.icao, rng((Date.now() & 0xffff) + 7)); if (!W.boarding || W.boarding.phase === 'done') c.seatAll(); // during a boarding session the cabin starts empty and fills for real
  aircraft.add(c.group); W.flightCabin = c; c.setSigns(W.signs.belt, W.signs.smoke); talkSides(c.crowd); c.crowd.setSvcPlan?.(svcPlanFor()); return c;
}
// cabin service plan from the scheduled flight time (same estimate the PA context quotes):
// 75+ minutes gets the full meal pass, 40–74 a drinks-only pass, under 40 no service at all.
function svcPlanFor() { const ft = Math.round((paContext().distNm || 200) / 450 * 60 + 25); return ft >= 75 ? 'full' : ft >= 40 ? 'drinks' : 'none'; }
// cabin passengers with the 'talk' act need a side to talk to (the seated pose reads p.talkSide; undefined made NaN bones,
// which hid people and, with bloom on, blacked out the whole frame)
function talkSides(crowd) { for (const p of crowd.p) if (p.talkSide == null) p.talkSide = p.i % 2 ? 1 : -1; }
function disposeFlightCabin() { const c = W.flightCabin; if (!c) return; aircraft.remove(c.group); c.dispose(); W.flightCabin = null; }
// cabin crew phases (ppl-service.js through the cabin People set): jump seats for taxi / takeoff / landing, trolley service in cruise
function setCabPhase(ph) { if (W.cabPhase !== ph) { W.cabPhase = ph; W.cabDesT = 0; W._cruiseLvlT = 0; } }
function cabinPhaseStep(dt) {
  const ph = W.cabPhase || 'boarding', gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT, agl = fdm.ra / FT, vs = fdm.vel.y / FT * 60, altFt = fdm.pos.y / FT;
  if (W.parkedAt) setCabPhase('arrived');
  else if (fdm.onGround) { if (ph !== 'landing' && ph !== 'arrived') { if (fdm.ias > 45 && fdm.tl > 0.5) setCabPhase('takeoff'); else if ((W.push || gs > 3) && (ph !== 'takeoff' || fdm.ias < 30)) setCabPhase('taxi'); } }
  else if (ph === 'boarding' || ph === 'taxi') setCabPhase('takeoff');
  else if (ph === 'takeoff' && altFt > 10000 && vs > -300) setCabPhase('cruise'); // cruise is a flight condition (above 10,000 ft, not descending) — the belt sign no longer gates the phase itself (owner playtest fix: an untouched belt sign used to block cruise, and with it all cabin service, forever)
  else if ((ph === 'takeoff' || ph === 'cruise' || ph === 'descent') && ((W.signs.belt && agl < 10000 && vs < -300 && ph !== 'takeoff') || (fdm.gearDown && agl < 5000 && vs < -300))) setCabPhase('landing');
  else if (ph === 'cruise') { W.cabDesT = vs < -900 && agl > 3000 ? (W.cabDesT || 0) + dt : 0; if (W.descending || W.cabDesT > 25) setCabPhase('descent'); }
  // FO belt-sign duty: once the flight is level in smooth cruise the first officer switches the seat
  // belt sign off (real crews do this routinely) so the cabin service can begin. Gusty weather keeps
  // the sign on — and the service waits, as it should. Once done (or if the captain works the sign
  // himself) the FO never touches it again this flight, and never fights the captain for it.
  if (W.cabPhase === 'cruise' && W.signs.belt && !W._beltAutoOff) {
    W._cruiseLvlT = Math.abs(vs) < 500 && altFt > 10000 ? (W._cruiseLvlT || 0) + dt : 0;
    if (W._cruiseLvlT > 5 && !(W.gust > 2.5)) { W._beltAutoOff = true; setSigns(false, W.signs.smoke, true); foSay('Seat belt sign off, Captain — the cabin crew can start their service.'); toast('First officer: seat belt sign off — cabin service can begin', 4500); } // [Crew voices] the FO's belt-sign duty is spoken now, not just toasted — the toast stays, as it does for his other switch work
  }
  // [Crew voices] the phase changes speak, like a real crew day: the cabin crew are called to
  // their stations as the takeoff roll begins, the captain announces the descent, and the
  // cabin is prepared for landing. Each line is the PA panel's own (pa.js) — fired here on
  // the transition instead of waiting for a manual key — and each is skipped if the captain
  // already said it himself this stretch (paSay's own cooldown map, CC.cd, would otherwise
  // charge him comfort for a repeat). The takeoff call only counts on the ground roll: the
  // airborne boarding/taxi→takeoff branch (air starts, finals) is not a departure.
  if (W.cabPhase !== ph) {
    if (W.cabPhase === 'takeoff' && fdm.onGround && CC.cd.crew_takeoff == null) paSay('crew_takeoff');
    else if (W.cabPhase === 'descent' && ph === 'cruise' && CC.cd.descent == null) paSay('descent');
    else if (W.cabPhase === 'landing' && CC.cd.crew_landing == null) paSay('crew_landing');
  }
  const c = cabinObj(); if (c && c.crowd && c.crowd.cabinPhase && c._cabPh !== W.cabPhase) { c._cabPh = W.cabPhase; c.crowd.setSvcPlan?.(svcPlanFor()); c.crowd.cabinPhase(W.cabPhase || 'boarding'); } // also brings a newly built cabin up to date
}
function mealService() {
  if (W.signs.belt) { toast('Cabin crew: “We will start the service once the seat belt sign is off, captain.”', 4500); return false; }
  const c = ensureCabin(); if (!c || !c.crowd.service) return false; cabinPhaseStep(0);
  const plan = c.crowd.crewState?.().plan || 'full';
  if (plan === 'none') { toast('Cabin crew: “This hop is too short for a cabin service, captain.”', 4500); return false; }
  const ok = c.crowd.service('start');
  toast(ok ? (plan === 'drinks' ? 'Cabin crew: “Starting the drinks service, captain.”' : 'Cabin crew: “Starting the meal service, captain.”') : W.cabPhase === 'cruise' || W.cabPhase === 'descent' ? 'Cabin crew: “The service is already under way.”' : 'Cabin crew: “We can serve once we are in cruise.”', 4000); return ok;
}
function paContext() {
  const cfg = W.cfg || {}; const fin = cfg.start === 'final'; const A = cfg.apt || W.apt;
  const origin = fin ? (W.dest || A) : A, dest = fin ? A : (atc.arr || W.dest || A);
  const dist = haversine(origin.lat, origin.lon, dest.lat, dest.lon) / NM;
  const temp = Math.round(({ desert: 31, tropical: 29, subtropical: 26, mediterranean: 21, temperate: 13, 'temperate-green': 12, boreal: 4 })[climateFor(dest.lat, dest.lon)] ?? 18) - (W.wx === 'rain' ? 3 : 0);
  return { origin, dest, distNm: dist, cruiseFt: cfg.route?.alt || (dist < 150 ? 24000 : dist < 450 ? 33000 : 37000), destLocalMin: W.tod, localMin: W.tod, temp, wx: W.wx };
}
function moodOf(v) { return v >= 80 ? 'Happy' : v >= 60 ? 'Content' : v >= 40 ? 'Uneasy' : v >= 20 ? 'Nervous' : 'Terrified'; }
function setSigns(belt, smoke, quiet) {
  const ch = belt !== W.signs.belt || smoke !== W.signs.smoke; W.signs.belt = belt; W.signs.smoke = smoke; sys.sw.belts = belt; sys.sw.smoke = smoke;
  if (ch && !quiet) { audio.start(); audio.signDing(); }
  const c = cabinObj(); if (c) c.setSigns(belt, smoke);
  if (belt && ch && W.cabPhase === 'cruise') c?.crowd.service?.('stop'); // the trolleys go back to the galley
  if (ch && !quiet) toast('Seat belt sign ' + (belt ? 'ON' : 'OFF') + (smoke ? '' : ' · no smoking sign off'));
  renderPA();
}
function paSpeak(text, who) { // crew lines that are not in the menu (boarding complete etc.)
  pa.context(paContext()); audio.paBusy = true; clearTimeout(paSpeak._h); paSpeak._h = setTimeout(() => audio.paBusy = false, 2000 + text.length * 75);
  if (settings.voice) pa.announce(null, text); else audio.paChime();
  paLog.push({ who, text }); cabinObj()?.react('listen', Math.min(14, 3 + text.length * 0.05)); renderPA();
}
function paSay(id, custom) {
  audio.start(); pa.context(paContext()); const L = PA_LINES.find(l => l.id === id) || PA_EMERG.find(l => l.id === id);
  if (L && L.sign !== undefined) setSigns(L.sign, W.signs.smoke, true);
  const saved = audio.voice; if (!settings.voice) audio.voice = false;
  const r = pa.announce(custom != null ? null : id, custom != null ? custom : undefined); audio.voice = saved;
  audio.paBusy = true; clearTimeout(paSpeak._h); paSpeak._h = setTimeout(() => audio.paBusy = false, 2000 + r.spokenText.length * 75);
  paLog.push({ who: custom != null ? 'YOU' : L.who === 'crew' ? 'PURSER' : 'CAPTAIN', text: r.text, note: r.note, lang: r.lang });
  const key = custom != null ? 'custom' : id, lastT = CC.cd[key];
  if (lastT != null && W.simTime - lastT < (custom != null ? 20 : 90)) { CC.v = Math.max(0, CC.v - 2); toast('Passengers: “We heard you the first time…”', 3500); }
  else CC.v = Math.min(100, CC.v + (custom != null ? 1.5 : r.boost));
  CC.cd[key] = W.simTime; if (id === 'turbulence') CC.warnT = 150;
  cabinObj()?.react('listen', Math.min(14, 3 + r.spokenText.length * 0.05));
  if (id === 'crew_landing' && !fdm.onGround) setCabPhase('landing'); else if (id === 'crew_takeoff' && fdm.onGround && W.cabPhase === 'boarding') setCabPhase('taxi'); else if (id === 'meal') mealService();
  renderPA();
}
function renderPA() {
  if (!paOpen) return;
  if (!$('#pLines').childElementCount) {
    $('#pLines').innerHTML = PA_LINES.map((l, i) => `<button class="paline" data-id="${l.id}"><kbd>${i < 9 ? i + 1 : '·'}</kbd><span>${l.label}</span><small>${l.who === 'crew' ? 'PURSER' : 'CAPT'}</small></button>`).join('');
    $$('#pLines .paline').forEach(b => b.onclick = () => { paSay(b.dataset.id); canvas.focus(); });
  }
  $$('.palang button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === pa.lang)));
  $('#pBelt').setAttribute('aria-pressed', String(W.signs.belt)); $('#pSmoke').setAttribute('aria-pressed', String(W.signs.smoke));
  $('#pLog').innerHTML = paLog.slice(-4).map(l => `<div class="rl"><b>${l.who}</b>${esc(l.text)}${l.note ? `<div class="note">${esc(l.note)}</div>` : ''}</div>`).join('') || '<div class="rl"><b>PA</b> Pick an announcement or type your own. Turn the seat belt sign off in cruise and back on for descent; the cabin mood reacts to how you fly and talk.</div>';
  const lg = $('#pLog'); lg.scrollTop = lg.scrollHeight; updateMood();
}
function updateMood() {
  if (!paOpen) return; const v = Math.round(CC.v); const m = $('#pMeter'); m.style.width = v + '%'; m.style.background = v >= 60 ? 'var(--green)' : v >= 35 ? 'var(--amber)' : '#e0564c';
  $('#pMood').textContent = moodOf(v) + ' ' + v + '%';
}
function togglePA(v) { paOpen = v ?? !paOpen; $('#pa').hidden = !paOpen; if (paOpen && svcPanel.open) svcPanel.toggle(false); if (paOpen && radioOpen) toggleRadio(false); renderPA(); }
$('#pClose').onclick = () => { togglePA(false); canvas.focus(); };
$('#pBelt').onclick = () => { setSigns(!W.signs.belt, W.signs.smoke); canvas.focus(); };
$('#pSmoke').onclick = () => { setSigns(W.signs.belt, !W.signs.smoke); canvas.focus(); };
$$('.palang button').forEach(b => b.onclick = () => { pa.lang = b.dataset.l; renderPA(); });
$('#pForm').addEventListener('submit', e => { e.preventDefault(); const t = $('#pText').value.trim(); if (!t) return; paSay(null, t); $('#pText').value = ''; canvas.focus(); });
function gpuConnected() { const gs = Math.hypot(fdm.vel.x, fdm.vel.z); return fdm.onGround && gs < 0.6 && ((W.stand && W.standB && !W.push) || !!W.parkedAt); }
function updateComfort(dt) {
  if (W.menuMode || !W.started || W.mode === 'challenge') return;
  const e = fdm.euler(), bank = Math.abs(e.bank), dg = Math.abs(fdm.nz - 1), vs = fdm.vel.y / FT * 60, agl = fdm.ra / FT;
  let d = 0, why = null;
  if (!fdm.onGround) {
    if (bank > 33) { d -= (bank - 33) * 0.12; why = 'steep bank'; }
    if (e.pitch > 20) { d -= (e.pitch - 20) * 0.15; why = 'steep climb'; }
    if (e.pitch < -7) { d -= (-7 - e.pitch) * 0.2; why = 'nose-down'; }
    if (dg > 0.22) { d -= (dg - 0.22) * (CC.warnT > 0 ? 5 : 12); why = 'bumps'; }
    if (vs < -3800) { d -= 0.6; why = 'fast descent'; }
    if (fdm.stall > 0.25) { d -= 5; why = 'stall warning'; }
    if (!W.signs.belt && (dg > 0.18 || agl < 2500)) { d -= 0.5; why = why || 'belt sign off'; }
  } else { const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT; if (fdm.brake > 0.85 && gs > 50) { d -= 0.8; why = 'heavy braking'; } }
  if (d === 0) d = (86 - CC.v) * 0.012;
  CC.v = THREE.MathUtils.clamp(CC.v + d * dt, 0, 100); CC.warnT -= dt; CC.why = why;
  // nudges, once per flight
  const above = fdm.pos.y / FT - (W.cfg?.apt ? airportGeometry(W.cfg.apt).elevFt : 0);
  if (!fdm.onGround && vs > 300 && above > 10000 && W.signs.belt && !CC.hints.up) { CC.hints.up = true; toast('Tip: Y opens the cabin PA. Switch the seat belt sign off and tell the passengers about the cruise.', 7000); }
  if (!fdm.onGround && vs < -300 && agl < 9000 && !W.signs.belt && !CC.hints.dn) { CC.hints.dn = true; toast('Tip: seat belt sign back on for the descent (Y, then 0).', 6000); }
}

// ---------------------------------------------------------------- input
const keys = {}; const inp = { pitch: 0, roll: 0, yaw: 0 }; let mouseYoke = false, mouse = { x: 0, y: 0, dx: 0, dy: 0, drag: false };
const look = { yaw: 0, pitch: -13, fov: 70, target: null }; const orbit = { yaw: 200, pitch: 12, dist: 62 }; const chase = { yaw: 0, pitch: 0, dist: 1 };
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  audio.start(); // a key press is a user gesture: the audio context may start / resume now
  if (!W.started || W.menuMode) return;
  const k = e.key; keys[e.code] = true;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown', 'Tab', '/'].includes(k)) e.preventDefault();
  // [Flight systems] FCU targets from the keyboard: Ctrl+arrows = HDG/ALT, Alt+arrows = SPD/V-S
  // (Shift = bigger steps). Handled before the repeat filter so holding the keys keeps turning,
  // and the arrow is swallowed so it does not also pitch/roll the jet via pollInput.
  if ((e.ctrlKey || e.altKey) && !e.metaKey && k.startsWith('Arrow') && !W.onFoot && !paOpen && !radioOpen && !svcPanel.open) {
    e.preventDefault(); keys[e.code] = false; const m = e.shiftKey ? 5 : 1, mX = e.shiftKey ? 10 : 1;
    if (e.ctrlKey) { if (k === 'ArrowLeft') fcuAdj('hdg', -1, mX); else if (k === 'ArrowRight') fcuAdj('hdg', 1, mX); else if (k === 'ArrowUp') fcuAdj('alt', 1, mX); else if (k === 'ArrowDown') fcuAdj('alt', -1, mX); }
    else { if (k === 'ArrowLeft') fcuAdj('spd', -1, m); else if (k === 'ArrowRight') fcuAdj('spd', 1, m); else if (k === 'ArrowUp') fcuAdj('vs', 1, m); else if (k === 'ArrowDown') fcuAdj('vs', -1, m); }
    return;
  }
  if (e.repeat) return;
  if (W.onFoot) {
    if (e.code === 'KeyE') footInteract();
    if (e.code === 'KeyJ') footSkip();
    if (e.code === 'KeyV') toggleFootCam();
    if (e.code === 'KeyY') togglePA();
    if (paOpen && /^(Digit|Numpad)\d$/.test(e.code)) paKey(+e.code.slice(-1));
    if (e.code === 'Escape') { if (paOpen) togglePA(false); else togglePause(); }
    return;
  }
  // an open panel is modal for number keys and Esc
  if ((svcPanel.open || stand7.open || sig.open) && e.code === 'Escape') { svcPanel.toggle(false); stand7.toggle(false); sig.toggle(false); return; }
  if (e.code === 'KeyI' && !W.onFoot && !W.menuMode) { toggleSvc(); return; }
  if ((radioOpen || paOpen) && e.code === 'Escape') { if (radioOpen) toggleRadio(false); if (paOpen) togglePA(false); return; }
  if (radioOpen && /^(Digit|Numpad)\d$/.test(e.code)) { const n = +e.code.slice(-1); if (n && atc.tuned?.kind === 'AIR') { const b = $$('#rOpts .ropt')[n - 1]; if (b) b.click(); return; } const o = n ? atc.options()[n - 1] : null; if (o) atc.choose(o.id); return; } // [FINGERS S1] on AIR, number keys work the hail/quick-line buttons, never ATC options
  if (paOpen && /^(Digit|Numpad)\d$/.test(e.code)) { paKey(+e.code.slice(-1)); return; }
  if (W.view === 'cockpit' && /^Digit[089]$/.test(e.code)) { quickLook(+e.code.slice(5)); return; }
  if (/^Digit[089]$/.test(e.code)) return; // quick looks only exist on the flight deck
  if (e.code === 'KeyY') { togglePA(); return; }
  if (e.code === 'KeyT' && !e.shiftKey) { toggleRadio(); return; }
  if (e.code === 'Enter') { parkPromptAction(); return; }
  if (e.code === 'KeyK') { if (W.standB && fdm.onGround && !W.push) startPushback(); return; }
  const ap = fdm.ap;
  switch (e.code) {
    case 'KeyG': fdm.setGear(!fdm.gearDown); if (fdm.onGround && !fdm.gearDown) toast('Gear cannot retract on the ground'); break;
    case 'KeyF': fdm.setFlaps(fdm.flapIdx + 1); toast('Flaps ' + FLAPS[fdm.flapIdx].name); break;
    case 'KeyV': fdm.setFlaps(fdm.flapIdx - 1); toast('Flaps ' + FLAPS[fdm.flapIdx].name); break;
    case 'Space': fdm.parkBrake = !fdm.parkBrake; toast('Parking brake ' + (fdm.parkBrake ? 'set' : 'released')); break;
    case 'KeyR': if (fdm.onGround) { fdm.revCmd = !fdm.revCmd; if (fdm.revCmd) fdm.tl = 0; toast(fdm.revCmd ? 'Reversers deployed' : 'Reversers stowed'); } break;
    case 'Slash': fdm.speedbrake = fdm.speedbrake >= 1 ? 0 : fdm.speedbrake + 0.5; toast('Speed brake ' + Math.round(fdm.speedbrake * 100) + '%'); break;
    case 'KeyZ': if (e.shiftKey) { ap.athr = !ap.athr; if (ap.athr) ap.spd = Math.round(fdm.ias); toast('A/THR ' + (ap.athr ? 'on' : 'off')); } else toggleAP(); break;
    case 'KeyO': armAppr(); break;
    case 'KeyL': { const on = !(sys.sw.landL || sys.sw.landR); sys.sw.landL = sys.sw.landR = on; sys.touched.landL = sys.touched.landR = true; toast('Landing lights ' + (on ? 'on' : 'off')); break; }
    case 'KeyH': if (W.view === 'cockpit' || W.view === 'cabin') { settings.hud = !settings.hud; break; } settings.hud = true; settings.extHud = settings.extHud === 'full' ? 'min' : 'full'; store.set('settings', settings); layoutOverlays(); toast(settings.extHud === 'full' ? 'Full HUD + PFD' : 'Clean HUD (H for the full one)'); break;
    case 'KeyC': setView(VIEWS[(VIEWS.indexOf(W.view) + 1) % VIEWS.length]); break;
    case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4': case 'Digit5': case 'Digit6': setView(VIEWS[+e.code.slice(5) - 1]); break;
    case 'Digit7': if (W.view === 'cabin') { cabLook.rear = !cabLook.rear; cabLook.yaw = cabLook.rear ? 0 : 180; cabLook.pitch = -6; } else setView('cabin'); break;
    case 'KeyP': W.paused = !W.paused; toast(W.paused ? 'Paused' : 'Resumed'); break;
    case 'Escape': togglePause(); break;
    case 'KeyM': mouseYoke = !mouseYoke; $('#yoke').hidden = !mouseYoke; toast('Mouse yoke ' + (mouseYoke ? 'on (move the mouse from the centre)' : 'off')); break;
    case 'KeyN': if (e.shiftKey && FLY_ANYWHERE) { directTo(); break; } ndOverlay = !ndOverlay; layoutOverlays(); break;
    case 'Period': W.timeAccel = Math.min(maxAccel(), W.timeAccel * 2); toast('Time ×' + W.timeAccel + (W.timeAccel >= maxAccel() && maxAccel() < 64 ? (maxAccel() < 16 ? '' : ' (×64 in cruise on autopilot)') : '')); break;
    case 'Comma': W.timeAccel = Math.max(1, W.timeAccel / 2); toast('Time ×' + W.timeAccel); break;
    case 'KeyT': if (e.shiftKey) { fdm.tl = 1; ap.athr = false; toast('TOGA'); } break;
    case 'KeyB': break;
    case 'KeyJ': { const s = nextStep(); if (s && s.run) { audio.start(); s.run(); toast(s.label, 2500); } else toast(s ? s.label : 'Nothing to do right now', 2000); break; } // smart next step on the keyboard (checklists, ATC, ECAM actions)
    case 'KeyU': if (atc.divertApt) atc.choose('canceldiv'); else atc.choose('divert'); break; // divert to the nearest suitable airport (again: cancel the diversion)
  }
  if (k === '?') $('#help').hidden = !$('#help').hidden;
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
canvas.addEventListener('mousedown', e => { mouse.drag = true; mouse.lx = e.clientX; mouse.ly = e.clientY; mouse.dx0 = e.clientX; mouse.dy0 = e.clientY; mouse.t0 = performance.now(); canvas.focus(); audio.start(); if (W.onFoot) { try { const r = canvas.requestPointerLock && canvas.requestPointerLock(); r && r.catch && r.catch(() => { }); } catch (err) { } } });
const footLook = { dx: 0, dy: 0 };
addEventListener('mouseup', e => { mouse.drag = false;
  if (e.target === canvas && W.view === 'cockpit' && !W.onFoot && Math.hypot(e.clientX - (mouse.dx0 ?? -99), e.clientY - (mouse.dy0 ?? -99)) < 5 && performance.now() - mouse.t0 < 600) { const c = pickControl(e.clientX, e.clientY); if (c) { cockpit.userData.click(c, deckCtx(), e.shiftKey || e.button === 2 ? -1 : 1); showTip(e.clientX, e.clientY); } } });
addEventListener('mousemove', e => {
  mouse.x = (e.clientX / innerWidth) * 2 - 1; mouse.y = (e.clientY / innerHeight) * 2 - 1;
  if (mouseYoke) { const y = $('#yoke'); y.style.left = e.clientX + 'px'; y.style.top = e.clientY + 'px'; }
  if (W.onFoot) { if (document.pointerLockElement === canvas) { footLook.dx += e.movementX; footLook.dy += e.movementY; } else if (mouse.drag) { footLook.dx += e.clientX - mouse.lx; footLook.dy += e.clientY - mouse.ly; mouse.lx = e.clientX; mouse.ly = e.clientY; } return; }
  if (!mouse.drag) { if (W.view === 'cockpit' && performance.now() - tipT > 60) { tipT = performance.now(); showTip(e.clientX, e.clientY); } return; } const dx = e.clientX - mouse.lx, dy = e.clientY - mouse.ly; mouse.lx = e.clientX; mouse.ly = e.clientY;
  if (W.view === 'cabin') { cabLook.yaw -= dx * 0.2; cabLook.pitch = THREE.MathUtils.clamp(cabLook.pitch - dy * 0.2, -50, 40); }
  else if (W.view === 'cockpit') { look.target = null; look.yaw = THREE.MathUtils.clamp(look.yaw - dx * 0.2, -150, 150); look.pitch = THREE.MathUtils.clamp(look.pitch - dy * 0.2, -70, 75); }
  else if (W.view === 'chase') { chase.yaw -= dx * 0.3; chase.pitch = THREE.MathUtils.clamp(chase.pitch + dy * 0.2, -10, 60); }
  else { orbit.yaw -= dx * 0.3; orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + dy * 0.25, -8, 85); }
});
canvas.addEventListener('wheel', e => { e.preventDefault(); const s = Math.sign(e.deltaY);
  if (W.onFoot) { const m = foot.camMode; foot.zoom(s); settings.footZoom = +foot.camDist.toFixed(2); if (foot.camMode !== m) settings.footCam = foot.camMode; store.set('settings', settings); return; }
  if (W.view === 'cockpit') { const c = pickControl(e.clientX, e.clientY); if (c && cockpit.userData.wheel(c, deckCtx(), -s)) { showTip(e.clientX, e.clientY); return; } }
  if (W.view === 'cabin') cabLook.fov = THREE.MathUtils.clamp(cabLook.fov + s * 4, 30, 90); else if (W.view === 'cockpit') look.fov = THREE.MathUtils.clamp(look.fov + s * 4, 25, 80); else if (W.view === 'chase') chase.dist = THREE.MathUtils.clamp(chase.dist * (1 + s * 0.1), 0.45, 4); else orbit.dist = THREE.MathUtils.clamp(orbit.dist * (1 + s * 0.1), 25, 900); }, { passive: false });
canvas.addEventListener('dblclick', () => { if (W.view === 'cockpit') { look.yaw = 0; look.pitch = -13; look.fov = 70; look.target = null; } });

// ---------------------------------------------------------------- Xbox controller: menus by pad, flying layout, smart next step, help overlay, rumble
let padTick = 0, padUIActive = false, navEl = null, navIdx = 0, padHelpOn = false, padHelpUntil = 0, rumT = 0;
function padPoll(dt) { if (pad._tick === padTick) return pad.gp; pad._tick = padTick; return pad.poll(dt); }
function padRoot() {
  const vis = s => { const e = $(s); return e && !e.hidden ? e : null; };
  return vis('#result') || vis('#help') || vis('#pause') || (paOpen ? $('#pa') : null) || (svcPanel.open ? svcPanel.el : null) || (stand7.open ? stand7.el : null) || (sig.open ? sig.el : null) || (radioOpen ? $('#radio') : null) || (W.menuMode ? vis('#menu') : null);
}
function setNav(el) { if (navEl === el) return; if (navEl) navEl.classList.remove('padfocus'); navEl = el; if (el) { el.classList.add('padfocus'); try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { } } }
function navStep(els, cur, d) {
  const r = cur.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2; let best = null, bs = 1e9;
  for (const e of els) { if (e === cur) continue; const q = e.getBoundingClientRect(); const x = q.left + q.width / 2 - cx, y = q.top + q.height / 2 - cy;
    const along = d === 'U' ? -y : d === 'D' ? y : d === 'L' ? -x : x, perp = d === 'U' || d === 'D' ? Math.abs(x) : Math.abs(y); if (along < 4) continue; const sc = along + perp * 2.2; if (sc < bs) { bs = sc; best = e; } }
  return best;
}
// menus, dialogs and the ATC / PA panels: d-pad or left stick moves, A selects, B backs out
function padUI(dt) {
  padUIActive = false; if (!pad.gp) return false;
  if (W.padCapture) { for (let i = 0; i < 16; i++) if (pad.down(i)) { assignPad(W.padCapture, i); return (padUIActive = true); } }
  const root = padRoot(); if (!root) { setNav(null); return false; }
  padUIActive = true;
  if (root.id === 'pause' && pad.down(BTN.MENU)) { togglePause(); return true; }
  const els = [...root.querySelectorAll('button, input[type=range], input[type=checkbox], select')].filter(e => !e.disabled && e.offsetParent !== null && e.getBoundingClientRect().width > 0);
  if (!els.length) return true;
  if (!navEl || !els.includes(navEl)) { const first = root.id === 'radio' ? els.find(e => e.classList.contains('ropt')) : root.id === 'pa' ? els.find(e => e.classList.contains('paline')) : null; setNav(first || els[Math.max(0, Math.min(navIdx, els.length - 1))]); }
  navIdx = els.indexOf(navEl);
  const d = pad.repeat(BTN.UP, dt) ? 'U' : pad.repeat(BTN.DOWN, dt) ? 'D' : pad.repeat(BTN.LEFT, dt) ? 'L' : pad.repeat(BTN.RIGHT, dt) ? 'R' : pad.stickDir(dt);
  if (d) { if (navEl.type === 'range' && (d === 'L' || d === 'R')) { const st = +navEl.step || 1; navEl.value = +navEl.value + (d === 'R' ? st : -st); navEl.dispatchEvent(new Event('input', { bubbles: true })); navEl.dispatchEvent(new Event('change', { bubbles: true })); } else { const nb = navStep(els, navEl, d); if (nb) setNav(nb); } }
  if (pad.down(BTN.A)) { audio.start(); if (navEl.tagName === 'SELECT') { navEl.selectedIndex = (navEl.selectedIndex + 1) % navEl.options.length; navEl.dispatchEvent(new Event('change', { bubbles: true })); } else navEl.click(); }
  if (pad.down(BTN.B)) { if (root.id === 'help') $('#helpClose').click(); else if (root.id === 'pause') togglePause(); else if (root.id === 'pa') togglePA(false); else if (root.id === 'radio') toggleRadio(false); }
  if (root.id === 'pa' && pad.down(BTN.X)) setSigns(!W.signs.belt, W.signs.smoke);
  if (root.id === 'pa' && pad.down(BTN.Y)) { const L = ['en', 'es', 'ko']; pa.lang = L[(L.indexOf(pa.lang) + 1) % 3]; renderPA(); }
  return true;
}
// flying: left stick flies (steers on the ground), right stick looks, triggers thrust, B brakes, LB/RB flaps, hold LB = shift layer
function padFlight(dt) {
  const a = pad.axes, pinv = settings.padInvert === '1' ? -1 : 1, P = k => pad.phys(k), out = { fly: !!(a[0] || a[1]), tr: a[0], tp: a[1] * pinv, ty: fdm.onGround ? a[0] : 0 };
  const rt = pad.val[BTN.RT], lt = pad.val[BTN.LT], gsKt = Math.hypot(fdm.vel.x, fdm.vel.z) / KT;
  if (fdm.onGround && gsKt > 40 && fdm.tl < 0.03 && lt > 0.35 && !fdm.revCmd) { fdm.revCmd = true; W.padRev = true; toast('Reverse thrust'); }
  if (W.padRev && fdm.revCmd) { if (lt < 0.08) { fdm.revCmd = false; W.padRev = false; fdm.tl = 0; } else fdm.tl = lt; }
  else if (rt > 0.06 || lt > 0.06) { fdm.tl = THREE.MathUtils.clamp(fdm.tl + (rt * 1.1 - lt * 1.2) * dt, 0, 1); if (fdm.ap.athr) { fdm.ap.athr = false; toast('A/THR off (manual thrust)'); } }
  padLook(dt, a[2], a[3]); if (pad.down(BTN.RS)) padRecentre();
  const lb = P('flapsUp');
  if (pad.held(lb)) {
    const sh = (b, f) => { if (pad.down(b)) { pad.markUsed(lb); f(); } };
    sh(P('next'), () => { fdm.setGear(!fdm.gearDown); if (fdm.onGround && !fdm.gearDown) { fdm.setGear(true); toast('Gear cannot retract on the ground'); } else toast('Gear ' + (fdm.gearDown ? 'down' : 'up')); });
    sh(P('atc'), () => toggleAP());
    sh(P('brake'), () => { if (fdm.onGround) { fdm.spoilersArmed = !fdm.spoilersArmed; toast('Ground spoilers ' + (fdm.spoilersArmed ? 'armed' : 'disarmed')); } else { fdm.speedbrake = fdm.speedbrake >= 1 ? 0 : fdm.speedbrake + 0.5; toast('Speed brake ' + Math.round(fdm.speedbrake * 100) + '%'); } });
    sh(P('pa'), () => { const on = !(sys.sw.landL || sys.sw.landR); sys.sw.landL = sys.sw.landR = on; sys.touched.landL = sys.touched.landR = true; toast('Landing lights ' + (on ? 'on' : 'off')); });
  } else {
    if (pad.down(P('next'))) doNextStep();
    if (pad.down(P('atc'))) toggleRadio(true);
    if (pad.down(P('pa'))) togglePA(true);
  }
  if (pad.tap(lb, 0.35)) { fdm.setFlaps(fdm.flapIdx - 1); toast('Flaps ' + FLAPS[fdm.flapIdx].name); }
  if (pad.down(P('flapsDown'))) { fdm.setFlaps(fdm.flapIdx + 1); toast('Flaps ' + FLAPS[fdm.flapIdx].name); }
  if (pad.down(BTN.UP)) setView('cockpit'); if (pad.down(BTN.DOWN)) setView('chase');
  if (pad.down(BTN.LEFT)) setView(VIEWS[(VIEWS.indexOf(W.view) + VIEWS.length - 1) % VIEWS.length]); if (pad.down(BTN.RIGHT)) setView(VIEWS[(VIEWS.indexOf(W.view) + 1) % VIEWS.length]);
  if (pad.long(BTN.VIEW, 0.6)) togglePadHelp(); else if (pad.tap(BTN.VIEW, 0.5)) setView(VIEWS[(VIEWS.indexOf(W.view) + 1) % VIEWS.length]);
  if (pad.down(BTN.MENU)) togglePause();
  return out;
}
function onDepRunway() {
  const il = W.depIls; if (!il) return false; const d = ilsDeviation(il, fdm.pos); const E = il.end || W.end; if (!E) return false;
  const hd = Math.abs(((fdm.euler().hdg - E.hdg + 540) % 360) - 180); return Math.abs(d.cross) < 15 && d.thrDist < 40 && d.thrDist > -(il.length || 2500) + 900 && hd < 15;
}
// the smart A button: whatever the next sensible thing is
function nextStep() {
  if (W.menuMode || W.onFoot || !W.started) return null;
  const f = fdm, gs = Math.hypot(f.vel.x, f.vel.z) / KT, eng = f.engRun[0] && f.engRun[1], agl = (f.pos.y - (f.gnd?.h || 0)) / FT, vs = f.vel.y / FT * 60;
  const opts = atc.options(), o = opts.find(x => x.pri), atcStep = o ? { label: o.label, run: () => atc.choose(o.id) } : null;
  if (f.onGround) {
    if (W.parkedAt) return { label: 'Stand up and walk out', run: () => enterFoot('arr') };
    { const fa = fails.nextAction(); if (fa) return fa; }
    if (gs < 3 && fdm.td && !W.evac && (fdm.belly || sys.fire[0].on || sys.fire[1].on || (atc.flags.emer && fails.emergency === 'mayday') || (W.damage && W.damage.offField))) return { label: 'Evacuate the aircraft', run: evacuate }; // [Evac] the union, stopped on the ground: belly, fire, MAYDAY — and now any damage that came to rest OFF-FIELD, where no gate exists to limp to
    if (W.damage && W.damage.tier >= 2) return null; // [Hard landings] no gate/taxi/start steps for a WRECKED jet — the ECAM/evac steps above are its whole world now · [Leeway Nov 29] a tier 1 bent-gear jet keeps its steps: limping to a gate IS its world
    if (W.autoStart) return { label: (AUTOSTART[Math.min(W.autoStart.i, AUTOSTART.length - 1)][0]) + '…', run: null };
    if (atcStep && ['rb', 'ho', 'clr'].includes(o.id)) return atcStep;
    { const bs = W.boarding; if (bs && bs.phase === 'pending') return { label: 'Begin boarding', run: () => { if (!beginBoarding() && !cleanDone()) toast(cleanWaitMsg(), 4500); } }; if (bs && bs.phase === 'boarding') return { label: 'Finish boarding now', run: () => finishBoardingNow() }; } // [Real turnaround] a refused start says why, here too
    if (atcStep && o.id === 'push') return atcStep;
    if (!eng) return { label: 'Start engines', run: startEngines };
    if (W.push && !W.push.done) return { label: 'Pushback in progress…', run: null };
    if (f.td && gs < 4) { const st = nearestFreeStand(120); if (st) return { label: 'Park at gate ' + (st.gateName || ''), run: () => parkAtGate(st) }; }
    if (gs < 3 && fdm.td && !W.evac && W.damage) return { label: 'Evacuate the aircraft', run: evacuate }; // [Evac] a damaged jet stopped anywhere is the captain's to evacuate — on-airport tier 1 reaches this only when no park step is on offer, so "limp to the gate OR evacuate" both stay his choice (tier 2/3 never get here: the null return above owns them)
    if (onDepRunway() && f.tl < 0.6 && !f.td) return { label: 'Take off: brakes off, takeoff thrust', run: () => { f.parkBrake = false; if (f.flapIdx === 0) f.setFlaps(1); f.tl = 1; f.ap.athr = false; f.spoilersArmed = true; toast('Takeoff thrust. At VR pull the left stick back gently.', 5000); } };
    if (atcStep) return atcStep;
    if (f.parkBrake && gs < 1) return { label: 'Release the parking brake', run: () => { f.parkBrake = false; toast('Parking brake released'); } };
    return null;
  }
  if (f.gearDown && vs > 400 && agl > 50 && agl < 4000) return { label: 'Gear up', run: () => { f.setGear(false); } };
  { const fa = fails.nextAction(); if (fa) return fa; }
  if (fails.emergency && !atc.flags.emer && agl > 300) return { label: 'Radio: declare ' + (fails.emergency === 'mayday' ? 'MAYDAY' : 'PAN-PAN'), run: () => atc.choose(fails.emergency) };
  if (atc.flags.emer && !W.emergPA && agl > 1500) return { label: 'PA: brief the cabin for the emergency', run: () => { W.emergPA = true; paSay('emerg'); } };
  if (fails.has('gear') && f.gearPos < 0.5 && agl < 1100 && agl > 150 && !W.braced) return { label: 'PA: “Brace! Brace! Brace!”', run: () => { W.braced = true; paSay('brace'); } };
  if (f.flapIdx > 0 && vs > 300 && agl > 1000 && f.ias > 185) return { label: 'Flaps ' + FLAPS[f.flapIdx - 1].name, run: () => { f.setFlaps(f.flapIdx - 1); toast('Flaps ' + FLAPS[f.flapIdx].name); } };
  if (!f.ap.on && agl > 1200 && vs > -800) return { label: 'Autopilot on', run: () => { f.ap.hdg = Math.round(f.euler().hdg); if (!f.ap.alt || Math.abs(f.ap.alt - f.pos.y / FT) > 30000) f.ap.alt = Math.round(f.pos.y / FT / 100) * 100; toggleAP(); if (!f.ap.athr) { f.ap.athr = true; f.ap.spd = f.ap.spd || Math.round(f.ias); } } };
  if (W.ils) {
    const d = ilsDeviation(W.ils, f.pos), nm = d.thrDist / NM;
    if (nm > 0 && nm < 30 && W.ils !== W.depIls || (W.cfg?.start === 'final' && nm > 0)) {
      if (f.ap.on && !(f.ap.appr || f.ap.lat === 'LOC')) return { label: 'Arm the ILS approach', run: () => armAppr() };
      if (nm < 15 && f.flapIdx < 4 && f.ias < FLAPS[f.flapIdx + 1].vfe - 6) return { label: 'Flaps ' + FLAPS[f.flapIdx + 1].name, run: () => { f.setFlaps(f.flapIdx + 1); toast('Flaps ' + FLAPS[f.flapIdx].name); } };
      if (nm < 9 && !f.gearDown) return { label: 'Gear down', run: () => f.setGear(true) };
      if (nm < 12 && !f.spoilersArmed) return { label: 'Arm ground spoilers', run: () => { f.spoilersArmed = true; toast('Ground spoilers armed'); } };
      if (nm < 12 && !f.autobrake) return { label: 'Autobrake MED', run: () => { f.autobrake = 2; toast('Autobrake MED'); } };
    }
  }
  return atcStep;
}
function doNextStep() { const s = nextStep(); if (s && s.run) { audio.start(); s.run(); } }
function togglePadHelp() { padHelpOn = !padHelpOn; padHelpUntil = 0; updatePadHUD(true); }
let padHudT = 0;
function updatePadHUD(force) {
  padHudT += 1; if (!force && padHudT % 8) return;
  const nx = $('#padNext'), hp = $('#padHelp'); if (!nx || !hp) return; const act = pad.gp && pad.active && W.started && !W.menuMode;
  let label = null; if (act && !padUIActive) { if (W.onFoot) { const p = foot.prompt || ''; label = /^E\s+/.test(p) ? p.replace(/^E\s+/, '') : null; } else { const s = nextStep(); label = s ? s.label : null; } }
  const html = label ? glyph(pad.phys('next')) + ' ' + esc(label) : ''; if (nx._h !== html) { nx._h = html; nx.innerHTML = html; nx.hidden = !html; }
  const show = act && (padHelpOn || padT() < padHelpUntil); const ctx = !show ? '' : padUIActive ? 'panel' : W.onFoot ? 'foot' : 'fly';
  if (hp._c !== ctx + (label || '')) { hp._c = ctx + (label || ''); hp.hidden = !show; if (show) hp.innerHTML = padHelpHTML(ctx, label); }
  const pp = $('#parkPrompt'); if (pp && act && !pp.hidden) pp.hidden = true;
}
function padT() { return pad.t; }
function padHelpHTML(ctx, label) {
  const g = glyph, P = k => g(pad.phys(k)), row = (k, t) => `<div><span>${k}</span><span>${t}</span></div>`;
  if (ctx === 'panel') return `<b>Controller</b>${row(g('↑') + g('↓') + ' / ' + g('LS'), 'Choose')}${row(g('A'), 'Select')}${row(g('B'), 'Close / back')}${paOpen ? row(g('X'), 'Seat belt sign') + row(g('Y'), 'Language') : ''}`;
  if (ctx === 'foot') return `<b>Controller · on foot</b>${row(g('LS'), 'Walk')}${row(g('RS'), 'Look / orbit')}${row(g('RT'), 'Run')}${row(g('A'), label || 'Interact')}${row(g('Y'), 'Skip ahead')}${row(g('X'), 'Cabin PA')}${row(g('View'), 'Third / first person')}${row(g('Menu'), 'Pause')}`;
  return `<b>Controller · ${({ easy: 'Easy', normal: 'Normal', realistic: 'Realistic' })[settings.padAssist || 'easy']} assist</b>${row(g('LS'), fdm.onGround ? 'Fly / steer on the ground' : 'Fly (let go: holds attitude)')}${row(g('RS'), 'Look around · press to recentre')}${row(g('RT') + g('LT'), 'Thrust up / down (LT on landing roll: reverse)')}${row(P('next'), label || 'Next step')}${row(P('brake'), 'Brakes (hold)')}${row(P('atc'), 'ATC radio menu')}${row(P('pa'), 'Cabin PA menu')}${row(P('flapsUp') + P('flapsDown'), 'Flaps up / down')}${row('hold ' + P('flapsUp') + ' +', P('next') + ' gear ' + P('atc') + ' autopilot ' + P('brake') + ' spoilers ' + P('pa') + ' lights')}${row(g('↑') + g('↓') + g('←') + g('→'), 'Flight deck · chase · views')}${row(g('View'), 'Camera · hold for this help')}${row(g('Menu'), 'Pause')}`;
}
function padRumble(dt) {
  if (!pad.gp || !pad.cfg.rumble || W.menuMode || W.paused || W.onFoot) return; rumT -= dt; if (rumT > 0) return; rumT = 0.12;
  const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT; let strong = 0, weak = 0;
  if (fdm.onGround && gs > 5) { weak = Math.min(0.35, gs / 300) * (0.6 + Math.random() * 0.4); if (Math.random() < gs / 1500) strong = 0.22; }
  if (fdm.stall > 0.25 && !fdm.onGround) { strong = Math.max(strong, 0.5); weak = 0.9; }
  for (const e of sys.eng) if (e.st === 'start') weak = Math.max(weak, 0.1 + 0.15 * Math.random());
  if (strong || weak) pad.rumble(strong, weak, 150);
}
// controller settings: remap a button by pressing it
function assignPad(action, btn) {
  const map = Object.assign({}, pad.cfg.map); const old = pad.phys(action);
  for (const k in ACTIONS) if (k !== action && pad.phys(k) === btn) map[k] = old;
  map[action] = btn; pad.cfg.map = map; settings.padMap = map; store.set('settings', settings); W.padCapture = null; renderPadMap(); toast(ACTIONS[action][0] + ': ' + btnName(btn));
}
function renderPadMap() {
  const el = $('#padMap'); if (!el) return;
  el.innerHTML = Object.keys(ACTIONS).map(k => `<div class="pmrow"><span>${ACTIONS[k][0]}</span><span>${W.padCapture === k ? '<i>press a button…</i>' : glyph(pad.phys(k))}</span><button class="go ghost" data-k="${k}">${W.padCapture === k ? 'Cancel' : 'Change'}</button></div>`).join('') + '<div class="pmrow"><span></span><span></span><button class="go ghost" id="padMapReset">Reset</button></div>';
  el.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { W.padCapture = W.padCapture === b.dataset.k ? null : b.dataset.k; renderPadMap(); });
  $('#padMapReset').onclick = () => { pad.cfg.map = {}; settings.padMap = {}; store.set('settings', settings); W.padCapture = null; renderPadMap(); };
}
function pollInput(dt) {
  const inv = settings.invert === '1' ? -1 : 1;
  let tp = 0, tr = 0, ty = 0;
  if (keys.ArrowUp || keys.KeyW) tp -= inv; if (keys.ArrowDown || keys.KeyS) tp += inv;
  if (keys.ArrowLeft || keys.KeyA) tr -= 1; if (keys.ArrowRight || keys.KeyD) tr += 1;
  if (keys.KeyQ) ty -= 1; if (keys.KeyE) ty += 1;
  if (mouseYoke) { const s = settings.mouseSens; const dz = v => Math.abs(v) < 0.04 ? 0 : (v - Math.sign(v) * 0.04) / 0.96; tr = THREE.MathUtils.clamp(dz(mouse.x) * 1.6 * s, -1, 1); tp = THREE.MathUtils.clamp(dz(mouse.y) * 1.6 * s, -1, 1) * inv; }
  // gamepad: flying layout in padFlight(); menus / panels are handled by padUI() (see the controller section)
  if (tp || tr || ty || mouseYoke) W.lastDev = 'kb'; // the assist level follows the device last used to fly, not a 30 s timeout
  const gp = padPoll(dt); if (gp && pad.t - pad.lastInput < 0.001) W.lastDev = 'pad';
  if (gp && W.onFoot) { if (!padUIActive) { if (pad.down(BTN.A)) footInteract(); if (pad.down(BTN.Y)) footSkip(); if (pad.down(BTN.X)) togglePA(true); if (pad.down(BTN.MENU)) togglePause(); if (pad.down(BTN.RS)) toggleFootCam(); if (pad.long(BTN.VIEW, 0.6)) togglePadHelp(); else if (pad.tap(BTN.VIEW, 0.5)) toggleFootCam(); } }
  else if (gp && !padUIActive) { const r = padFlight(dt); if (r.fly) { tr = r.tr; tp = r.tp; } if (r.ty) ty = r.ty; }
  fdm.assist = pad.gp && W.lastDev === 'pad' ? (settings.padAssist || 'easy') : 'normal';
  if (testInput) { tp = testInput.pitch ?? tp; tr = testInput.roll ?? tr; ty = testInput.yaw ?? ty; }
  const ramp = (cur, tgt, r) => cur + THREE.MathUtils.clamp(tgt - cur, -r * dt, r * dt);
  inp.pitch = ramp(inp.pitch, tp, tp ? 2.2 : 4); inp.roll = ramp(inp.roll, tr, tr ? 3 : 5); inp.yaw = ramp(inp.yaw, ty, 3);
  fdm.in.pitch = inp.pitch; fdm.in.roll = inp.roll; fdm.in.yaw = inp.yaw;
  // throttle & brakes
  const shiftThr = (keys.ShiftLeft || keys.ShiftRight) && !keys.Enter && !keys.NumpadEnter && !keys.KeyT && !keys.KeyZ && !mouse.drag; // Shift+Enter / Shift+T / Shift+Z / Shift+click are not thrust
  const up = keys.PageUp || keys.Equal || keys.NumpadAdd || shiftThr, dn = keys.PageDown || keys.Minus || keys.NumpadSubtract || keys.KeyX;
  if (up && !keys.KeyZ) { fdm.tl = Math.min(1, fdm.tl + dt * 0.75); if (fdm.ap.athr) { fdm.ap.athr = false; toast('A/THR off (manual thrust)'); } }
  if (dn) { fdm.tl = Math.max(0, fdm.tl - dt * 0.85); if (fdm.ap.athr) { fdm.ap.athr = false; toast('A/THR off (manual thrust)'); } }
  // wheel brakes: held = on, released = off (keyboard B or pad B)
  const brakeIn = !!keys.KeyB || (!!gp && !W.onFoot && !padUIActive && pad.held(pad.phys('brake')) && !pad.held(pad.phys('flapsUp')));
  if (brakeIn && fdm.autobrake && fdm.onGround) { fdm.autobrake = 0; toast('Autobrake disarmed'); }
  if (!fdm.autobrake) fdm.brake = THREE.MathUtils.clamp(fdm.brake + (brakeIn ? 3 : -4) * dt, 0, 1);
  if (keys.BracketLeft) fdm.trim = Math.max(-4, fdm.trim - dt * 0.8); if (keys.BracketRight) fdm.trim = Math.min(13, fdm.trim + dt * 0.8);
}
let testInput = null;
// right stick looks around (rate), R3 recentres
function padLook(dt, rx, ry) {
  if (!rx && !ry) return; const v = W.view;
  if (v === 'cockpit') { look.target = null; look.yaw = THREE.MathUtils.clamp(look.yaw - rx * 130 * dt, -150, 150); look.pitch = THREE.MathUtils.clamp(look.pitch - ry * 90 * dt, -70, 75); }
  else if (v === 'cabin') { cabLook.yaw -= rx * 110 * dt; cabLook.pitch = THREE.MathUtils.clamp(cabLook.pitch - ry * 70 * dt, -50, 40); }
  else if (v === 'chase') { chase.yaw -= rx * 110 * dt; chase.pitch = THREE.MathUtils.clamp(chase.pitch + ry * 60 * dt, -10, 60); }
  else { orbit.yaw -= rx * 110 * dt; orbit.pitch = THREE.MathUtils.clamp(orbit.pitch + ry * 70 * dt, -8, 85); }
}
function padRecentre() { const v = W.view; if (v === 'cockpit') look.target = LOOKS.fwd; else if (v === 'cabin') { cabLook.yaw = cabLook.rear ? 0 : 180; cabLook.pitch = -6; } else if (v === 'chase') { chase.yaw = 0; chase.pitch = 0; } else { orbit.yaw = 200; orbit.pitch = 12; } }
// long flights: time acceleration up to ×64 in cruise on autopilot (×16 otherwise), and a direct-to destination on NAV
function rebase(lat, lon, primary) { // pre-streaming: rebuild the world around a new origin (FLY_ANYWHERE off)
  const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z);
  buildWorldAt(lat, lon, primary);
  fdm.pos.x = W.geo.x(ll.lon); fdm.pos.z = W.geo.z(ll.lat);
  if (W.route) { W.route.forEach(w => { w.x = W.geo.x(w.lon); w.z = W.geo.z(w.lat); }); fdm.ap.route = W.route; }
  if (fdm.ap.ils) { const A = fdm.ap.ils.apt; fdm.ap.ils = W.ils = ilsFor(A, fdm.ap.ils.end, aptPos(A)); }
  if (W.primary) { const act = activeRunwayEnd(W.primary); traffic.setup(W.primary.apt, new THREE.Vector3(W.primary.x, W.primary.elev, W.primary.z), W.primary.geom.ends, act, W.primary); }
  sky.envAge = 1e9; flyby.set = false;
}
function maxAccel() { if (!FLY_ANYWHERE) return 16; const agl = fdm.pos.y - (fdm.gnd?.h || 0); return !fdm.onGround && fdm.ap.on && agl > 3000 ? 64 : 16; }
function directTo(A) {
  A = A || atc.arr || W.dest; if (!A || fdm.onGround) { toast(fdm.onGround ? 'Direct-to works in the air' : 'No destination set'); return false; }
  W.dct = { apt: A }; W.descending = false; W.route = [{ lat: A.lat, lon: A.lon, name: A.icao, x: W.geo.x(A.lon), z: W.geo.z(A.lat) }];
  const ap = fdm.ap; ap.route = W.route; ap.wp = 0; ap.lat = 'NAV'; if (!ap.on) toggleAP(); ap.athr = true; ap.autoConfig = true;
  const nm = Math.round(haversine(W.geo.toLatLon(fdm.pos.x, fdm.pos.z).lat, W.geo.toLatLon(fdm.pos.x, fdm.pos.z).lon, A.lat, A.lon) / NM);
  if (nm > 120 && (ap.alt * FT < fdm.pos.y - 300 || ap.alt < 10000)) { ap.alt = Math.max(10000, Math.min(37000, atc.cruise || 35000)); ap.vert = 'ALT'; } // long leg: climb to cruise
  else if (nm <= 120) { ap.alt = Math.max(Math.round((A.elevFt + 3000) / 100) * 100, Math.min(ap.alt, Math.round(fdm.pos.y / FT / 100) * 100)); ap.vert = 'ALT'; } // short leg: no climb, the descent comes from the distance
  toast(`Direct to ${A.icao} · ${nm} nm · autopilot NAV. Use . for time acceleration (×64 in cruise); descent and the ILS are automatic.`, 6000); return true;
}
// direct-to, once the destination is built: a simple approach path onto the ILS from the side the aircraft is on
// (abeam the runway if it is beyond or beside it, a base entry, the 10 nm final fix); the FDM arms LOC / G/S at the final fix
function dctApproach() {
  const il = W.ils, thr = il.thr, d = il.dir, n0 = V3(-d.z, 0, d.x), rel = V3(fdm.pos.x - thr.x, 0, fdm.pos.z - thr.z), s = rel.dot(d), lat = rel.dot(n0), n = n0.clone().multiplyScalar(Math.sign(lat) || 1);
  const P = (along, off, name) => { const v = thr.clone().addScaledVector(d, along).addScaledVector(n, off), q = W.geo.toLatLon(v.x, v.z); return { x: v.x, z: v.z, lat: q.lat, lon: q.lon, name }; };
  const pts = []; if (s > -3 * NM) pts.push(P(2 * NM, 9 * NM, 'ABM')); if (s > -14 * NM || Math.abs(lat) > 5 * NM) pts.push(P(-15 * NM, 6 * NM, 'BASE')); pts.push(P(-10 * NM, 0, 'FINAL'));
  W.route = pts; fdm.ap.route = W.route; fdm.ap.wp = 0; fdm.ap.lat = 'NAV'; fdm.ap.locArmed = fdm.ap.gsArmed = false; fdm.ap.autoConfig = true;
}
function toggleAP() {
  const ap = fdm.ap;
  if (ap.on) { fdm.disconnectAP('pilot'); return; }
  if (fdm.onGround || fdm.ra < 30) { toast('Autopilot engages above 100 ft after takeoff'); return; }
  if (fdm.fail.noAP) { toast('Autopilot unavailable: electrical emergency configuration. Start the APU.'); return; }
  ap.on = true; ap.flare = false; ap.retard = false; ap.rollout = false; const e = fdm.euler();
  if (ap.lat !== 'NAV' && ap.lat !== 'LOC') { ap.lat = 'HDG'; ap.hdg = Math.round(e.hdg); }
  if (!['G/S', 'FLARE'].includes(ap.vert)) { ap.vert = 'ALT'; if (Math.abs(ap.alt - fdm.pos.y / FT) > 6000) ap.alt = Math.round(fdm.pos.y / FT / 100) * 100; }
  audio.chime(); toast('AP1 engaged');
}
function armAppr() {
  // pick the best-aligned runway end ahead within 40 km
  let best = W.ils, bs = 1e9;
  for (const b of W.built) for (const E of b.geom.ends) {
    const il = ilsFor(b.apt, E, new THREE.Vector3(b.x, b.elev, b.z)); const d = ilsDeviation(il, fdm.pos); if (!d.valid || d.along > 45000) continue;
    const s = Math.abs(d.loc) * 3 + d.along / 2000 + Math.abs(((fdm.euler().hdg - E.hdg + 540) % 360) - 180) * 0.3; if (s < bs) { bs = s; best = il; }
  }
  if (!best) { toast('No runway ahead to approach'); return; }
  W.ils = fdm.ap.ils = best; fdm.ap.locArmed = true; fdm.ap.gsArmed = true; fdm.ap.appr = true; if (!fdm.ap.on && !fdm.onGround) toggleAP();
  toast(`APPR armed: ${best.apt.icao} ILS ${best.ident} ${best.freq.toFixed(2)}${best.real ? '' : ' (simulated)'}`);
}
const lights = { nav: true, beacon: true, strobe: false, landing: false, taxi: false, logo: true };

// ---------------------------------------------------------------- cameras
const VIEWS = ['cockpit', 'chase', 'orbit', 'tower', 'runway', 'flyby', 'cabin'];
const VIEW_NAMES = { cockpit: 'Flight deck', chase: 'Chase', orbit: 'Free orbit', tower: 'Tower', runway: 'Runway', flyby: 'Fly-by', cabin: 'Cabin (7 front/rear)' };
const cabLook = { yaw: 180, pitch: -6, fov: 70, rear: false };
const CAB_EYE = [new THREE.Vector3(0.0, 1.0, -11.8), new THREE.Vector3(-0.2, 1.02, 11.7)];
const flyby = { set: false, p: new THREE.Vector3() };
let chasePos = null;
function setView(v) { if (v === 'cabin' && !ensureCabin()) v = 'cockpit'; W.view = v; flyby.set = false; chasePos = null; $('#camname').textContent = VIEW_NAMES[v] + '  ·  C to cycle'; layoutOverlays(); }
let ndOverlay = false;
function layoutOverlays() {
  const wrap = $('#pfdwrap'); wrap.innerHTML = '';
  if (W.view !== 'cockpit' && W.view !== 'cabin') { if (settings.extHud === 'full') wrap.appendChild(displays.pfd); if (ndOverlay) wrap.appendChild(displays.nd); }
}
// HUD flight-progress strip (bottom-left): route, distance to go, progress
// bar, ETE / ETA / groundspeed — the always-visible answer to "where am I
// and how long is left". Reads snapshot nav info only; rebuilt on change.
let _nsKey = '';
function updateNavStrip(S) {
  const el = $('#navstrip'); if (!el) return;
  const n = S && S.nav;
  const show = !!n && !W.menuMode && !W.onFoot && W.view !== 'cabin' && settings.hud;
  el.hidden = !show; if (!show) { _nsKey = ''; return; }
  const metric = settings.units === 'metric';
  const dist = metric ? Math.round(n.remainNm * 1.852) + ' km' : n.remainNm.toFixed(n.remainNm < 20 ? 1 : 0) + ' NM';
  const key = [n.dep ? n.dep.icao : '', n.arr.icao, dist, fmtEte(n.eteMin), n.etaClockMin, Math.round(n.progress * 100), Math.round(n.gsKt / 5), n.divert ? n.divert.icao : '', n.ghost ? n.ghost.icao : ''].join('|');
  if (key === _nsKey) return; _nsKey = key;
  el.innerHTML = `<div class="nsrow"><b>${n.dep ? n.dep.icao : '····'} → ${n.arr.icao}</b><span>${dist} to go</span><span>${Math.round(n.progress * 100)}%</span></div><div class="nsbar"><i style="width:${Math.round(n.progress * 100)}%"></i></div><div class="nsrow dim"><span>ETE ${fmtEte(n.eteMin)}</span><span>ETA ${fmtClock(n.etaClockMin)}</span><span>GS ${Math.round(n.gsKt)} kt</span>${n.divert ? `<span class="dv">DIVERT ${n.divert.icao} ${n.divert.distNm.toFixed(0)} NM</span>` : ''}${n.ghost ? `<span>AMENDED · filed ${n.ghost.icao}</span>` : ''}</div>`;
}
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
function updateCamera(dt) {
  const acp = aircraft.position; const v = W.view;
  cockpit.visible = v === 'cockpit' || (W.onFoot && ['cockpit', 'ckdoor', 'entry', 'aisle', 'door'].includes(foot.zoneTag()));
  if (W.onFoot) { if (camera.view && camera.view.enabled) { camera.clearViewOffset(); camera.aspect = innerWidth / innerHeight; } return; } aircraft.userData.parts && (aircraft.children[0].visible = true);
  camera.near = v === 'cockpit' ? 0.08 : 0.5;
  if (v === 'cabin') { camera.near = 0.05;
    camera.position.copy(CAB_EYE[cabLook.rear ? 1 : 0]).applyQuaternion(aircraft.quaternion).add(acp);
    _e.set(cabLook.pitch * D2R, cabLook.yaw * D2R, 0, 'YXZ'); _q.setFromEuler(_e); camera.quaternion.copy(aircraft.quaternion).multiply(_q); camera.fov = cabLook.fov;
  } else if (v === 'cockpit') {
    if (look.target) { const k = 1 - Math.exp(-dt * 7); look.yaw += (look.target.yaw - look.yaw) * k; look.pitch += (look.target.pitch - look.pitch) * k; if (Math.abs(look.target.yaw - look.yaw) + Math.abs(look.target.pitch - look.pitch) < 0.3) { look.yaw = look.target.yaw; look.pitch = look.target.pitch; } }
    camera.position.copy(COCKPIT_EYE).add(headMotion(dt)).applyQuaternion(aircraft.quaternion).add(acp);
    _e.set(look.pitch * D2R, look.yaw * D2R, 0, 'YXZ'); _q.setFromEuler(_e);
    camera.quaternion.copy(aircraft.quaternion).multiply(_q); camera.fov = look.fov;
  } else if (v === 'chase') {
    const e = fdm.euler(); const yaw = (-e.hdg + chase.yaw) * D2R; const dist = 44 * chase.dist, h = 9 * chase.dist + Math.sin(chase.pitch * D2R) * dist;
    const want = new THREE.Vector3(Math.sin(-yaw) * -dist * -1, h, Math.cos(-yaw) * dist);
    want.set(-Math.sin(yaw) * -dist, h, 0); want.set(Math.sin(yaw) * dist * -1 * -1, h, Math.cos(yaw) * dist);
    const back = new THREE.Vector3(0, 0, dist).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw); back.y = h; const target = acp.clone().add(back);
    if (!chasePos) chasePos = target.clone(); chasePos.lerp(target, 1 - Math.exp(-dt * 5));
    const gh = ground(chasePos.x, chasePos.z).h; if (chasePos.y < gh + 2) chasePos.y = gh + 2;
    camera.position.copy(chasePos); camera.lookAt(acp.x, acp.y + 3, acp.z); camera.fov = 52;
  } else if (v === 'orbit') {
    if (W.menuMode) orbit.yaw += dt * 4;
    const y = orbit.yaw * D2R, p = orbit.pitch * D2R; camera.position.set(acp.x + Math.sin(y) * Math.cos(p) * orbit.dist, acp.y + Math.sin(p) * orbit.dist + 1, acp.z + Math.cos(y) * Math.cos(p) * orbit.dist);
    const gh = ground(camera.position.x, camera.position.z).h; if (camera.position.y < gh + 1.5) camera.position.y = gh + 1.5;
    camera.lookAt(acp.x, acp.y + 1, acp.z); camera.fov = 50;
  } else if (v === 'tower' || v === 'runway') {
    const b = nearestBuilt(); if (!b) return setView('chase');
    if (v === 'tower') camera.position.copy(b.b.towerPos).add(new THREE.Vector3(b.x, b.elev, b.z));
    else { const E = (W.ils && W.ils.apt === b.apt) ? W.ils.end : b.geom.ends[0]; const r = -E.dir.z, rz = E.dir.x; camera.position.set(b.x + E.thrX + E.dir.x * 550 + r * (E.width / 2 + 70), b.elev + 1.8, b.z + E.thrZ + E.dir.z * 550 + rz * (E.width / 2 + 70)); }
    camera.lookAt(acp); const d = camera.position.distanceTo(acp); camera.fov = THREE.MathUtils.clamp(2 * Math.atan(55 / d) * R2D * 1.4, 1.5, 60);
  } else if (v === 'flyby') {
    if (!flyby.set || camera.position.distanceTo(acp) > 900) {
      const vel = fdm.vel.clone(); const sp = vel.length(); const dir = sp > 3 ? vel.normalize() : new THREE.Vector3(0, 0, -1).applyQuaternion(aircraft.quaternion);
      const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
      flyby.p.copy(acp).addScaledVector(dir, Math.max(80, sp * 7)).addScaledVector(side, 35 + sp * 0.3); flyby.p.y += 6;
      const gh = ground(flyby.p.x, flyby.p.z).h; flyby.p.y = Math.max(flyby.p.y, gh + 2); flyby.set = true;
    }
    camera.position.copy(flyby.p); camera.lookAt(acp); const d = camera.position.distanceTo(acp); camera.fov = THREE.MathUtils.clamp(2 * Math.atan(45 / d) * R2D, 10, 60);
  }
  if (W.menuMode && innerWidth > 900) { camera.aspect = innerWidth * 1.33 / innerHeight; camera.setViewOffset(innerWidth * 1.33, innerHeight, innerWidth * 0.33, 0, innerWidth, innerHeight); }
  else if (camera.view && camera.view.enabled) { camera.clearViewOffset(); camera.aspect = innerWidth / innerHeight; }
  camera.updateProjectionMatrix();
}
function nearestBuilt() { let best = null, bd = 1e12; for (const b of W.built) { const d = Math.hypot(b.x - fdm.pos.x, b.z - fdm.pos.z); if (b.full && d < bd) { bd = d; best = b; } } return best || W.built[0]; }

// ---------------------------------------------------------------- loop
let last = performance.now(), fpsAcc = 0, fpsN = 0, fps = 0, dynT = 0, dispT = 0, dispIdx = 0, frameMs = 16;
let _naCache = null;
function navAptsAround(lat, lon) { // airports for the ND dot pass, in current-frame coords; cached until we move 20 km, the origin shifts, or the destination changes
  const oKey = W.geo.lat0 + ',' + W.geo.lon0, dKey = W.dest ? W.dest.icao : '';
  if (_naCache && _naCache.o === oKey && _naCache.d === dKey && haversine(lat, lon, _naCache.lat, _naCache.lon) < 20000) return _naCache.list;
  const built = new Set(W.built.map(b => b.icao));
  const list = nearestAirports(lat, lon, 750000, 42).map(a => ({ icao: a.icao, large: !!a.large, x: W.geo.x(a.lon), z: W.geo.z(a.lat), built: built.has(a.icao) }));
  _naCache = { lat, lon, o: oKey, d: dKey, list }; return list;
}
function snapshot() {
  const e = fdm.euler(); const gh = fdm.gnd ? fdm.gnd.h : 0; const dev = W.ils ? ilsDeviation(W.ils, fdm.pos) : null;
  const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z);
  // navigation plan: synced with the session's own origin/destination (the
  // same pair flightInfo()/ATC use; a 'final' start flies dest -> here)
  let navInfo = null, navPts = null, navApts = null;
  if (W.started && !W.menuMode && W.cfg) {
    const fin = W.cfg.start === 'final';
    nav.setFlight(fin ? (W.dest || W.cfg.apt) : (W.cfg.apt || null), fin ? (W.cfg.apt || null) : (W.dest || null));
    navInfo = nav.update(ll.lat, ll.lon, Math.hypot(fdm.vel.x, fdm.vel.z) / KT, W.tod);
    if (navInfo) { const P = a => a ? { x: W.geo.x(a.lon), z: W.geo.z(a.lat) } : null; navPts = { dep: P(navInfo.dep), arr: P(navInfo.arr), divert: P(navInfo.divert), ghost: P(navInfo.ghost) }; }
    navApts = navAptsAround(ll.lat, ll.lon);
  }
  // ND auto range: the old altitude steps, widened so the destination is
  // actually on the map when it is further than the step (EFIS knob wins)
  let ndR = W.ndRange || (fdm.pos.y / FT - gh / FT < 4000 ? 10 : fdm.pos.y / FT < 12000 ? 20 : 40);
  if (!W.ndRange && navInfo && navInfo.remainNm > ndR) { for (const s of [80, 160, 320]) { ndR = s; if (navInfo.remainNm * 1.1 <= s) break; } }
  return { fdm, e, speeds: fdm.speeds(), ap: fdm.ap, altFt: fdm.pos.y / FT, groundFt: gh / FT, raFt: fdm.ra / FT, ils: W.ils, ilsDev: dev, track: (Math.atan2(fdm.vel.x, -fdm.vel.z) * R2D + 360) % 360, route: W.route,
    airports: W.built.map(b => ({ x: b.x, z: b.z, geom: b.geom, icao: b.icao })), navaids: W.navs, traffic: traffic.list, windFrom: W.windFrom, windKt: W.windKt, localMin: W.tod, phase: W.phase,
    nav: navInfo, navPts, navApts, reach: W.started && !W.menuMode ? reachInfo() : null, // [Era Four 1e] honest fuel reach + nearest suitable alternates, for the ND ring
    ndRange: ndR, warnings: warnings(e, dev), elecEmer: sys.emerElec, fd: fdm.ap.on || !(W.ils !== W.depIls || W.cfg?.start === 'final') ? null : fdGuide(fdm, W.ils, dev, e), lat: ll.lat, lon: ll.lon };
}
function warnings(e, dev) {
  const m = fails.ecam([]); const f = fdm; const sp = f.speeds();
  if (f.crashed) m.push({ t: f.crashed.toUpperCase(), c: 'r' });
  if (f.stall > 0.25 && !f.onGround) m.push({ t: 'STALL  STALL', c: 'r' });
  if (f.ias > sp.vfe + 4 && f.flapIdx) m.push({ t: 'OVERSPEED  VFE ' + sp.vfe, c: 'r' });
  if ((!f.gearDown || f.gearPos < 0.97) && f.ra / FT < 750 && f.flapIdx >= 3 && !f.onGround) m.push({ t: 'L/G GEAR NOT DOWN', c: 'r' });
  if (f.tailStrike) m.push({ t: 'TAIL STRIKE', c: 'a' });
  if (f.parkBrake && f.tl > 0.3) m.push({ t: 'CONFIG PARK BRK ON', c: 'a' });
  if (f.onGround && f.tl > 0.6 && f.flapIdx === 0) m.push({ t: 'CONFIG FLAPS NOT IN T.O CONFIG', c: 'a' });
  if (dev && dev.valid && fdm.ap.vert === 'G/S' && Math.abs(dev.gsDots) > 1) m.push({ t: 'GLIDESLOPE', c: 'a' });
  if (f.ap.on) m.push({ t: 'AP1 ' + (f.ap.lat === 'LOC' ? 'LAND' : f.ap.lat), c: 'g' }); else m.push({ t: 'SEAT BELTS', c: 'g' });
  if (f.spoilersArmed) m.push({ t: 'GND SPLRS ARMED', c: 'g' }); if (f.autobrake) m.push({ t: 'AUTO BRK ' + (f.autobrake === 1 ? 'LO' : 'MED'), c: 'g' });
  if (W.wx === 'rain' || W.wx === 'fog' || W.wx === 'snow') m.push({ t: 'WX: ' + W.wx.toUpperCase(), c: 'g' });
  for (let i = 0; i < 2; i++) if (sys.eng[i].st === 'start') m.unshift({ t: `ENG ${i + 1} START · ${sys.eng[i].msg}`, c: 'g' }); for (const t of sys.memo) m.unshift({ t, c: 'a' }); if (sys.cold && sys.sw.apuStart && !sys.apuAvail) m.unshift({ t: `APU START ${Math.round(sys.apuN)}%`, c: 'g' }); else if (sys.apuAvail) m.push({ t: 'APU AVAIL', c: 'g' });
  return m;
}
const STEP = 1 / 240;
function simulate(dtReal) {
  if (W.paused || !W.started) return;
  if (W.timeAccel > 16 && W.timeAccel > maxAccel()) { W.timeAccel = 16; toast('Time ×16 (×64 only in cruise on autopilot)'); }
  let simDt = Math.min(dtReal, 0.1) * W.timeAccel; const steps = Math.min(W.timeAccel > 16 ? 400 : 200, Math.ceil(simDt / STEP)); const h = simDt / steps;
  const env = { ground, wind: W.wind, gust: W.gust, wet: W.wet.value };
  if (W.push && !W.push.finished) pushStep(simDt);
  else if (W.autoTaxi) autoTaxiStep(simDt);
  else for (let i = 0; i < steps; i++) { fdm.step(h, env); autoConfig(h); }
  if (crew.state !== 'off') { aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true); crew.update(simDt, aircraft, fdm, ground); }
  stand7.update(simDt); sig.update(simDt); // [Home Field 1a + 1b] the conducted sequence and the load sheet tick with the sim (no-ops unless armed)
  Neighbours.frame(simDt, { scene, ground, standB: W.standB, apt: W.menuMode ? null : (W.standB?.apt?.icao || null), camPos: camera.position, q: settings.quality }); // [RAMP LIFE Phase 5] neighbour turns either side of Stand 7 tick with sim time (inert away from KTPA)
  atc.update(simDt); fails.update(simDt); emergencyStep(simDt); damageStep(simDt); updateComfort(simDt); sys.update(simDt, fdm, { gpu: gpuConnected(), oat: 24 }); autoStartStep(simDt);
  if (fingers) { if (atc.tuned && atc.tuned.kind !== 'AIR' && fingers.state !== 'idle') fingers.endThread(); // [FINGERS S1] tuning away closes the thread without ceremony
    W.fingT = (W.fingT || 0) + simDt; if (W.fingT >= 0.5) { const d = W.fingT; W.fingT = 0; fingers.tick(d); if (radioOpen) renderRadio(); } } // the engine ticks at ~2 Hz beside ATC — event-driven, zero per-frame cost
  W.simTime += simDt;
  if (W.realTime) { // [Real Time] 1:1 with the wall clock (time acceleration does not bend it); sun re-placed every few seconds
    W.tod = RealTime.nowMinutes();
    if ((W._rtT = (W._rtT || 0) + dtReal) > 5) { W._rtT = 0; setTimeOfDay(W.tod); }
  } else if (W.timeAccel > 1) { W.tod = (W.tod + simDt / 60) % 1440; if ((W.todT = (W.todT || 0) + simDt) > 30) { W.todT = 0; setTimeOfDay(W.tod); } }
  if (W.realWx && (W._rwT = (W._rwT || 0) + dtReal) > 20) { W._rwT = 0; // [Real Weather] follows the player: new airport on the ground (arrival/divert) or the 30-min report cadence — never per-frame
    const cur = W.standB?.apt || W.primary?.apt || W.apt;
    if (cur && ((fdm.onGround && cur.icao !== W._rwIcao) || Date.now() - (W._rwAt || 0) > 30 * 60000)) fetchRealWeather(cur, cur.icao !== W._rwIcao);
  }
  handleEvents();
  // scenic routes and direct-to: once the destination is built, the last leg ends on a 10 nm final; top of descent from the remaining distance
  if (W.route && (W.cfg?.route || W.dct)) {
    const dest0 = W.dct ? W.dct.apt : W.cfg.route.toApt, rEnd = W.dct ? null : W.cfg.route.end;
    if (!fdm.ap.ils || fdm.ap.ils.apt !== dest0) { const b = W.built.find(b => b.apt === dest0); if (b) { const E = (rEnd && b.geom.ends.find(e => e.ident === rEnd)) || (atc.arr === dest0 ? atcCtx.arrEnd() : activeRunwayEnd(b)) || b.geom.ends[0]; W.ils = fdm.ap.ils = ilsFor(dest0, E, new THREE.Vector3(b.x, b.elev, b.z));
      const last = W.route[W.route.length - 1], fp = W.ils.thr.clone().addScaledVector(W.ils.dir, -10 * NM), fl = W.geo.toLatLon(fp.x, fp.z); Object.assign(last, { x: fp.x, z: fp.z, lat: fl.lat, lon: fl.lon });
      if (W.dct) dctApproach(); } }
    let rem = 0, px = fdm.pos.x, pz = fdm.pos.z; for (let i = fdm.ap.wp; i < W.route.length; i++) { rem += Math.hypot(W.route[i].x - px, W.route[i].z - pz); px = W.route[i].x; pz = W.route[i].z; }
    const tgtAlt = Math.round((airportGeometry(dest0).elevFt + 3000) / 100) * 100;
    if (!W.descending && fdm.ap.lat === 'NAV' && rem / NM < (fdm.pos.y / FT - tgtAlt) / 250 + 5) { W.descending = true; fdm.ap.alt = tgtAlt; fdm.ap.spd = 220; toast('Top of descent: ' + tgtAlt + ' ft'); }
  }
  if (FLY_ANYWHERE) streamStep(simDt); // airports, city blocks and the floating origin follow the aircraft (no rebuild, no edge)
  else { const dO = Math.hypot(fdm.pos.x, fdm.pos.z); // pre-streaming origin management
    if (W.route && W.cfg?.route) { const dest = W.dest || W.cfg.route.toApt, ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z), dd = haversine(ll.lat, ll.lon, dest.lat, dest.lon); if (dd < 40000 && W.primary?.apt !== dest) rebase(dest.lat, dest.lon, dest); else if (dO > 85000) rebase(ll.lat, ll.lon, null); } // [Era Four 1a] the rebase follows the LIVE destination (W.dest, kept current by setArr) — an amended or diverted route flight rebuilds at the field it will actually land at; identical to before while the plan is un-amended (W.dest starts as the filed toApt)
    else if (dO > 120000) { const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z); rebase(ll.lat, ll.lon, nearestAirports(ll.lat, ll.lon, 30000, 1)[0] || null); } }
  traffic.update(simDt, W.simTime, fdm.pos, ATM.uNight.value > 0.5);
  if (W.phase === 'takeoff' && !fdm.onGround && fdm.pos.y - (fdm.gnd?.h || 0) > 300) W.phase = 'climb';
}
// first-officer assistance on approach when the autopilot flies (gear/flaps/speed)
function autoConfig(dt) {
  const ap = fdm.ap; if (!ap.autoConfig || !ap.on || fdm.onGround) return;
  const sp = fdm.speeds(); const dev = W.ils ? ilsDeviation(W.ils, fdm.pos) : null; if (!dev || !dev.valid) return;
  const nm = dev.thrDist / NM;
  if (ap.vert === 'G/S' || ap.vert === 'FLARE') {
    if (nm < 7 && fdm.flapIdx < 3) { fdm.setFlaps(3); }
    if (nm < 6.5 && !fdm.gearDown) { fdm.setGear(true); }
    if (nm < 5 && fdm.flapIdx < 4) { fdm.setFlaps(4); }
    const tgt = fdm.flapIdx >= 4 ? Math.round(sp.vapp) : nm > 7 ? 170 : nm > 5 ? Math.max(sp.vapp, 150) : Math.round(sp.vapp);
    if (ap.athr && !ap.retard) ap.spd = tgt;
    if (nm < 4) fdm.autobrake = fdm.autobrake || 2;
  }
}
function handleEvents() {
  for (const ev of fdm.events) {
    switch (ev.t) {
      case 'gear': audio.gearClunk(); toast('Gear ' + (ev.v ? 'down' : 'up')); pad.rumble(0.25, 0.15, 120); break;
      case 'touchdown': audio.touchdown(ev.v); { const gb = fdm.td ? ground(fdm.td.x, fdm.td.z).apt : null; if (gb) anointArrival(gb); } onTouchdown(); clearDivertDisplay(); { const k = Math.min(1, Math.abs(ev.v) / 3); pad.rumble(0.3 + 0.7 * k, 0.6, 260); } break; // [Era Four 1c] touchdown anointment (fallback): any touchdown on a built field becomes an arrival there, even if the approach anointment never fired // the divert target is reached: the amber light goes out, the arrival flow continues to this airport
      case 'call': audio.call(ev.v); callout(ev.v); (W.callLog ||= []).push(ev.v); break;
      case 'retard': audio.call('RETARD'); callout('RETARD'); (W.callLog ||= []).push('RETARD'); break;
      case 'apoff': audio.apOff(); toast('Autopilot disconnected' + (ev.v === 'rollout complete' ? '' : '')); break;
      case 'mode': toast(ev.v + ' captured'); break;
      case 'crash': audio.thump(1); showCrash(ev.v); break;
      case 'tailstrike': toast('Tail strike!'); break;
      case 'belly': audio.thump(1); audio.noiseHit(2.5, 2600, 300, 0.4); fails.touchdown(true); clearDivertDisplay(); W.bellyT = W.simTime; toast('Belly landing! Keep the wings level and the nose straight…', 5000); pad.rumble(1, 1, 900); break;
      case 'liftoff': toast('Liftoff'); break;
      case 'wp': toast('Next waypoint: ' + (W.route?.[ev.v]?.name || '')); break;
    }
  }
  fdm.events.length = 0;
  if (fdm.td && !W.scored && (Math.hypot(fdm.vel.x, fdm.vel.z) < 16 * KT || W.simTime - fdm.td.t > 28)) { W.scored = true; showScore(); }
}
function onTouchdown() { const fpm = Math.round(-fdm.td.vs / FT * 60); callout(fpm + ' FPM');
  applyHardLanding(fpm); // [Era Four · Hard landings] damage + fire + ARFF, scaled by this same fpm — in place of the old popup/crash outcome
  if (W.mode === 'challenge') return;
  if (fpm > 600) { CC.v = Math.max(0, CC.v - 32); }
  else if (fpm > 400) CC.v = Math.max(0, CC.v - 15); else if (fpm > 260) CC.v = Math.max(0, CC.v - 5);
  else if ((fpm < 200 && CC.v > 45) || fpm < 130) { CC.v = Math.min(100, CC.v + 6); setTimeout(() => { audio.applause(6); cabinObj()?.react('clap', 6.5); toast('Applause from the cabin!', 4000); }, 2200); }
}
function scoreLanding() {
  const td = fdm.td; let il = td.ils || W.ils;
  // [Era Four 1c] score at the field actually touched down at: if the armed ILS
  // is missing or belongs to another airport, synthesize the actual field's ILS
  // for the runway end whose centreline the touchdown sits closest to (thrDist
  // kept in a sane window). The normal path — the ILS belongs to the landing
  // field — is untouched.
  const actual = W.arrivalApt || (td ? (ground(td.x, td.z).apt?.apt || null) : null);
  if (actual && (!il || il.apt !== actual)) {
    const P = aptPos(actual); let bestIl = null, bestCross = 1e18, fbIl = null, fbCross = 1e18;
    for (const E of airportGeometry(actual).ends) { const cand = ilsFor(actual, E, P); const dev = ilsDeviation(cand, new THREE.Vector3(td.x, cand.elev, td.z)); const ac = Math.abs(dev.cross);
      if (ac < fbCross) { fbCross = ac; fbIl = cand; }
      if (dev.thrDist > -(cand.length || 2500) - 500 && dev.thrDist < 15000 && ac < bestCross) { bestCross = ac; bestIl = cand; } }
    if (bestIl || fbIl) il = bestIl || fbIl;
  }
  if (!il) return null;
  const dev = ilsDeviation(il, new THREE.Vector3(td.x, il.elev, td.z));
  const fpm = Math.max(0, -td.vs / FT * 60); const past = -dev.thrDist; const lat = Math.abs(dev.cross); const vref = fdm.speeds().vref; const dv = td.ias - vref;
  const sRate = fpm <= 60 ? 34 : fpm <= 240 ? 40 : fpm <= 600 ? 40 * (1 - (fpm - 240) / 360) : 0;
  const sCl = Math.max(0, 25 * (1 - lat / 12));
  const sZone = past >= 150 && past <= 600 ? 20 : past >= 0 && past <= 900 ? 10 : 0;
  const sSpd = dv >= -5 && dv <= 10 ? 15 : Math.max(0, 15 * (1 - (dv < -5 ? (-5 - dv) / 10 : (dv - 10) / 15)));
  const onRwy = lat < il.width / 2 && past > -1 && past < il.length;
  let score = Math.round(sRate + sCl + sZone + sSpd); if (!onRwy) score = Math.min(score, 20);
  if (Math.abs(td.bank) > 5) score -= 10; score = Math.max(0, score);
  const grade = score >= 92 ? 'A+' : score >= 82 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'F';
  return { score, grade, fpm: Math.round(fpm), past: Math.round(past), lat: +lat.toFixed(1), ias: Math.round(td.ias), vref: Math.round(vref), dv: Math.round(dv), parts: { rate: sRate, cl: sCl, zone: sZone, spd: sSpd }, apt: il.apt.icao, rwy: il.ident, onRwy, bank: +td.bank.toFixed(1), pitch: +td.pitch.toFixed(1) };
}
let lastScore = null;
function showScore() {
  const s = scoreLanding(); if (!s) return; lastScore = s;
  // [Era Four 1c] Fields record: the first touchdown at a field stamps it —
  // ICAO, the date, and the field's own city/name/featured facts. A record,
  // never a score: no counts, no percentages, nothing graded.
  { const A = World.byIcao.get(s.apt); if (A) { const fields = store.get('fields', {}); if (!fields[A.icao]) { fields[A.icao] = { d: new Date().toISOString().slice(0, 10), city: A.city || '', name: A.name || '', featured: !!A.featured }; store.set('fields', fields); toast('First visit — ' + (A.city || A.name) + ' (' + A.icao + ') is in your Fields record.', 6000); } } }
  const log = store.get('log', []); log.unshift({ date: new Date().toISOString().slice(0, 16).replace('T', ' '), mode: W.mode, apt: s.apt, rwy: s.rwy, fpm: s.fpm, score: s.score, grade: s.grade, wx: W.wx, tod: fmtTime(W.tod) }); store.set('log', log.slice(0, 200));
  if (W.mode === 'challenge' && W.cfg.chId) { const best = store.get('best', {}); if (!best[W.cfg.chId] || best[W.cfg.chId] < s.score) { best[W.cfg.chId] = s.score; store.set('best', best); } }
  if (W.mode !== 'challenge') { toast(`Landing ${s.grade} · ${s.score}/100 · ${s.fpm} fpm · ${s.lat} m off centreline`, 7000); if (W.damage) { const log = store.get('log', []); if (log[0] && log[0].apt === s.apt && log[0].fpm === s.fpm) { log[0].damage = W.damage.tier === 3 ? 'destructive' : W.damage.tier === 2 ? 'severe' : 'hard'; log[0].fire = !!W.damage.fire; store.set('log', log); } } return; } // [Hard landings] the landing log entry itself carries the damage outcome — the record, not a popup
  const bar = (n, v, max, t) => `<div class="b"><span>${n}</span><span class="t"><i style="width:${Math.round(v / max * 100)}%"></i></span><span>${t}</span></div>`;
  $('#resultBox').innerHTML = `<span class="eyebrow">${s.apt} · Runway ${s.rwy} · ${W.cfg.title || 'Landing'}</span>
    <div class="score"><div class="big">${s.score}</div><div><div class="gr">Grade ${s.grade}</div><div style="color:var(--mute);font:12px var(--f-mono)">${s.onRwy ? 'Touchdown on the runway' : 'Touchdown off the runway surface'}</div></div></div>
    <div class="bars">${bar('Touchdown rate', s.parts.rate, 40, s.fpm + ' fpm')}${bar('Centreline', s.parts.cl, 25, s.lat + ' m')}${bar('Touchdown zone', s.parts.zone, 20, s.past + ' m past thr')}${bar('Speed vs VREF', s.parts.spd, 15, (s.dv >= 0 ? '+' : '') + s.dv + ' kt')}</div>
    <div class="btnrow"><button class="go" id="rRetry">Fly it again</button><button class="go ghost" id="rCont">Keep rolling</button><button class="go ghost" id="rMenu">Main menu</button></div>`;
  $('#result').hidden = false;
  $('#rRetry').onclick = () => { $('#result').hidden = true; startFlight(W.cfg); };
  $('#rCont').onclick = () => { $('#result').hidden = true; };
  $('#rMenu').onclick = () => { $('#result').hidden = true; toMenu(); };
}
function showCrash(why) {
  if (W.crashShown) return; W.crashShown = true;
  $('#resultBox').innerHTML = `<span class="eyebrow">Flight ended</span><h2>${why}</h2><p style="color:var(--mute);margin:0">Vertical speed ${Math.round(-fdm.vel.y / FT * 60)} fpm. Try again with a gentler flare, or let the autopilot show you the profile first.</p><div class="btnrow"><button class="go" id="rRetry">Restart flight</button><button class="go ghost" id="rMenu">Main menu</button></div>`;
  $('#result').hidden = false; $('#rRetry').onclick = () => { $('#result').hidden = true; startFlight(W.cfg); }; $('#rMenu').onclick = () => { $('#result').hidden = true; toMenu(); };
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.25, (now - last) / 1000); last = now; frameMs = frameMs * 0.9 + dt * 1000 * 0.1;
  fpsAcc += dt; fpsN++; if (fpsAcc > 1) { fps = Math.round(fpsN / fpsAcc); fpsAcc = 0; fpsN = 0; }
  if (!W.started) return;
  padTick++; padPoll(dt); padUI(dt);
  if (!W.menuMode) pollInput(dt); else { fdm.in.pitch = fdm.in.roll = fdm.in.yaw = 0; }
  simulate(dt);
  renderFrame(dt); updateEngStart(); updatePadHUD(); padRumble(dt);
  // dynamic resolution
  if (settings.res === 'auto' && !W.menuMode) { dynT += dt; if (dynT > 2) { dynT = 0; const old = renderScale; if (frameMs > 20 && renderScale > 0.55) renderScale *= 0.88; else if (frameMs < 13 && renderScale < 1) renderScale = Math.min(1, renderScale * 1.08); if (old !== renderScale) applyRes(); } }
}
function renderFrame(dt) {
  aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q);
  // [Hard landings] a damaged jet sits WRONG: bent gear lists her a little,
  // collapsed gear drops and lists her hard — visible in every exterior view.
  if (W.damage && fdm.onGround) { const D = W.damage; aircraft.rotateZ(D.tier === 1 ? 0.035 : 0.085); aircraft.rotateX(D.tier === 3 ? 0.02 : 0); aircraft.position.y -= D.tier === 1 ? 0.22 : 0.55; }
  const night = ATM.uNight.value;
  if (W.menuMode) { lights.strobe = !fdm.onGround || fdm.tl > 0.5; lights.nav = true; lights.beacon = true; lights.landing = night > 0.5; lights.taxi = night > 0.5; }
  else { // exterior lights follow the overhead switches; on a normal (not cold & dark) flight the first officer works the landing / nose lights until you touch them
    const sw = sys.sw, tch = sys.touched;
    if (!sys.cold && !tch.landL && !tch.landR) { const agl = fdm.pos.y - (fdm.gnd?.h || 0); const want = (fdm.onGround && fdm.tl > 0.5) || (!fdm.onGround && agl < 3000 * FT); const w2 = want || (night > 0.5 && fdm.onGround); if (w2 !== lights._auto) { lights._auto = w2; sw.landL = sw.landR = w2; } }
    if (!sys.cold && !tch.nose) sw.nose = fdm.onGround ? (fdm.tl > 0.5 ? 'TO' : 'TAXI') : (fdm.gearDown ? 'TAXI' : 'OFF');
    Object.assign(lights, sys.lights(fdm.onGround)); lights.logo = lights.nav;
  }
  aircraft.userData.lights = lights; // shared light-state interface for the aircraft model
  const sp = Math.hypot(fdm.vel.x, fdm.vel.z);
  animateAircraft(aircraft, { flapPos: fdm.flapPos, slatPos: fdm.slatPos, ailR: -fdm.da, ailL: fdm.da, spoilerRollR: Math.max(0, fdm.da / (25 * D2R) - 0.3), spoilerRollL: Math.max(0, -fdm.da / (25 * D2R) - 0.3), speedbrake: Math.max(fdm.speedbrake * 0.6, fdm.groundSpoilers),
    elevator: fdm.de, rudder: fdm.dr, gearPos: fdm.gearDamage >= 2 ? 0 : fdm.gearPos, steer: fdm.steer, groundSpeed: sp, onGround: fdm.onGround, n1: fdm.n1, reverser: fdm.reverser, lights }, dt * W.timeAccel, W.simTime, night); // [Gear-off slide] torn gear renders GONE: hinges fold away + hide, nose doors close
  updateCamera(dt);
  if (!W.onFoot) { hood.update(camera.position, 1); roads.update(W.paused ? 0 : Math.min(dt, 0.1), camera.position); }
  if (!FLY_ANYWHERE && !W.onFoot && W.started && city.at) { // the far ring of tall buildings follows the camera (time-sliced rebuild)
    if (city.job) city.step(2); else if (Math.hypot(camera.position.x - city.at.x, camera.position.z - city.at.z) > 8000 && camera.position.y - ground(camera.position.x, camera.position.z).h < 5000) city.start(terrain, W.geo, camera.position.x, camera.position.z, legacyZones()); }
  sky.update(dt, camera, W.simTime);
  updateShadows();
  cabinStep(dt);
  if (W.onFoot) { const fi = footInput(dt); foot.update(dt, fi, sky.exposure); $('#footPrompt').textContent = foot.prompt; $('#foot').classList.toggle('tp', foot.fpK < 0.5); }
  // [Arrival ending] stepping into the arrivals exit pocket completes the trip by itself, so
  // the flight ends on EVERY real walk-out (keyboard, pad, auto-walk), not only on an E press
  // inside the 6.5 m prompt radius (that path still works as the early/explicit finish).
  // Armed by leaving the prompt radius, so KEEP EXPLORING inside the pocket cannot re-fire it.
  if (W.onFoot && W.footMode === 'arr' && !W.tripDone && foot.exitPos) { const dExit = foot.pos.distanceTo(foot.exitPos); if (dExit > 6.5) W._tripArm = true; else if (W._tripArm && dExit < 3.4) { W._tripArm = false; finishTrip(); } }
  if (cockpit.userData.setDoor) cockpit.userData.setDoor(W.onFoot);
  foStep(dt);
  updateDeck(dt);
  terrain.update(camera.position); terrain.tick(dt); terrain.uniforms.uWet.value = W.wet.value;
  renderRest(dt, night);
}
function cabinStep(dt) { // flight cabin (people, crew director) + cabin crew phases; also run by the cabinRun test hook
  if (!W.onFoot && W.view === 'cabin' && !cabinObj()) ensureCabin(); // pushback disposes the boarding cabin: the cabin view gets the flight cabin
  { const cb = cabinObj(); if (cb && !W.onFoot) { const vis = W.view === 'cabin'; cb.group.visible = vis; if (vis) { const k = Math.min(1.05, 0.5 / sky.exposure); cb.mat.color.setScalar(k); cb.crowd.setExposure(k * ({ bright: 1.05, dim: 0.7, night: 0.45, off: 0.22 }[W.cabLv] ?? 1)); cb.light(k); }
    // interiors.js live() still walks the second cabin crew member on its own; while the crew director (ppl-service.js) has that crew
    // member (jump seat, service, going home) keep the director's pose, then commit (or tick the director when the cabin is hidden)
    const c2 = cb._c2 || (cb._c2 = cb.crowd.p.filter(p => p.crew).pop()), dir = cb.crowd.dir, held = c2 && dir && dir.crewSt && (dir.crewSt.get(c2.i) || 'free') !== 'free';
    if (held) { const s = _c2s; s.x = c2.x; s.z = c2.z; s.mode = c2.mode; s.act = c2.act; s.yaw = c2.yaw; s.speed = c2.speed; }
    cb.live(W.paused ? 0 : dt * W.timeAccel, W.simTime, null, { belt: W.signs.belt, airborne: !fdm.onGround, comfort: CC.v, visible: false, lights: cabinLights(dt) });
    if (held) Object.assign(c2, _c2s);
    if (W.boarding && W.boarding.phase === 'boarding' && cb.update) cb.update(W.paused ? 0 : dt * W.timeAccel, W.simTime, camera.position); // walk the boarding chain while the captain watches from the deck or the cabin (on foot, foot.update drives it instead)
    if (W.evac && cb.evacInfo && cb.evacInfo().on && !cb.evacInfo().done) cb.updateOut(W.paused ? 0 : dt * W.timeAccel, W.simTime, null); // [Evac] drive the cabin's rush for the door while the evac runs — updateOut is otherwise only stepped on foot, and a crash-landed captain is in his seat
    if (W.brief && (W.brief.st === 'title' || W.brief.st === 'run')) pinDemo(cb, W.brief.st === 'run' ? W.brief.beat : null); // the safety demonstrator holds the aisle spot live() would otherwise walk away from; briefStep owns the timeline
    if (vis) cb.crowd.commit(W.simTime, cb.group.worldToLocal(_cabCam.copy(camera.position))); else cb.crowd.tickCrew?.(W.simTime); } }
  boardingStep(W.paused ? 0 : dt * W.timeAccel);
  briefStep(W.paused ? 0 : dt * W.timeAccel);
  svcPaStep();
  if (W.started && !W.menuMode) cabinPhaseStep(dt);
  foCallStep();
}
// ---------------------------------------------------------------- [Crew voices] the first officer's
// takeoff callouts on EVERY roll — eighty knots, V1, rotate, positive rate — the cadence
// the failures script runs for its engine-failure-at-V1 case (failures.js), generalised to
// the normal departure. Thresholds mirror that script exactly (speeds() for V1/VR; liftoff
// at vel.y > 1.5 with 30 ft of radio altitude for positive rate). The callout is a callout:
// the gear stays the captain's to raise, as the failures script leaves it too.
// CRITICAL: the failure script OWNS its roll. If a V1 failure is armed (fails.armV1) or any
// failure is active (the V1 engine failure joins fails.active the instant it triggers),
// this stays silent for the whole roll — checked when the roll arms AND again at the V1
// point — so the two never talk over each other. (fails.v1Calls is deliberately NOT part
// of the test: failures.reset() never clears it, so a stale object would mute clean rolls
// on later flights; armV1 + active cover the real window exactly.)
function foCallStep() {
  if (!W.started || W.menuMode) return;
  const f = fdm;
  if (f.onGround && f.ias < 30) { W._foCalls = null; return; } // parked, taxiing, or rolling out after landing: re-arm for the next departure
  if (!W._foCalls) { if (!(f.onGround && f.tl > 0.5 && f.ias >= 30)) return; W._foCalls = { s80: false, v1: false, vr: false, pos: false, fail: !!(fails.armV1 || fails.active.length) }; }
  const C = W._foCalls; if (C.fail) return;
  const sp = f.speeds();
  if (!C.s80 && f.onGround && f.ias >= 80) { C.s80 = true; foSay('Eighty knots.'); foSay('Checked.'); } // the PM calls it, the PF answers — the FO voices the exchange, as the failure script voices its whole sequence
  if (!C.v1 && f.onGround && f.ias >= sp.v1) { if (fails.armV1 || fails.active.length) { C.fail = true; return; } C.v1 = true; foSay('V one.'); }
  if (!C.vr && f.onGround && f.ias >= sp.vr) { C.vr = true; foSay('Rotate.'); }
  if (!C.pos && !f.onGround && f.vel.y > 1.5 && f.ra / FT > 30) { C.pos = true; foSay('Positive rate — gear up.'); }
}
const _c2s = {}, _cabCam = new THREE.Vector3();
// [Perf] per-frame scratch (was: fresh Vector3/Matrix4/array allocations every frame
// in updateShadows / updateInteriorVolumes — same values, reused objects)
const _shDir = new THREE.Vector3(), _deckCtr = new THREE.Vector3();
const _cabinVol = { name: 'cabin', m: new THREE.Matrix4(), min: new THREE.Vector3(-2.05, -0.8, -19.9), max: new THREE.Vector3(2.05, 2.15, 13.1) };
const _ivArr = [];
// [Weather] interior volumes for rain occlusion (see Sky.setInteriorVolumes): the terminal
// (the exact on-foot hall when it exists, else the airport-frame terminal block), the jet
// bridge, and the aircraft cabin + flight deck. Slow volumes refresh at 4 Hz (the hall and
// bridge are static or slow); the cabin volume follows the aircraft every frame.
const _ivSlow = { t: -1, key: null, vols: [] };
function interiorVolumesSlow() {
  const parts0 = (typeof foot !== 'undefined' && foot) ? foot.parts : null;
  const key = parts0 && parts0.term ? parts0.term : (W.primary || null);
  // simTime restarts at 0 on every flight, so a plain time check would serve the PREVIOUS
  // flight's volumes after a restart — the key (hall build / primary airport) must match too.
  if (_ivSlow.key === key && W.simTime >= _ivSlow.t && W.simTime - _ivSlow.t < 0.25) return _ivSlow.vols;
  _ivSlow.t = W.simTime; _ivSlow.key = key; const vols = [];
  const parts = (typeof foot !== 'undefined' && foot) ? foot.parts : null;
  if (parts && parts.term) {
    const term = parts.term; term.group.updateMatrixWorld();
    const HW = term.walk && term.walk.zones[0] ? term.walk.zones[0].hl + 0.6 : 46;
    vols.push({ name: 'terminal', m: new THREE.Matrix4().copy(term.group.matrixWorld).invert(), min: new THREE.Vector3(-HW - 0.4, term.F - 0.4, -0.6), max: new THREE.Vector3(HW + 0.4, term.F + 15.6, term.D + 0.6) });
    if (parts.bridge && parts.bridge.group) { const bb = new THREE.Box3().setFromObject(parts.bridge.group); if (!bb.isEmpty()) { bb.expandByScalar(0.3); vols.push({ name: 'bridge', m: new THREE.Matrix4(), min: bb.min, max: bb.max }); } }
  } else if (W.primary && W.primary.b && W.primary.b.frame) {
    const fr = W.primary.b.frame, C = new THREE.Vector3(W.primary.x + fr.ax, W.primary.elev, W.primary.z + fr.az);
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(fr.adx, 0, fr.adz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-fr.nx, 0, -fr.nz)).setPosition(C).invert();
    vols.push({ name: 'terminal', m, min: new THREE.Vector3(-fr.L2 / 2 - 2, -1, fr.facadeD - 2), max: new THREE.Vector3(fr.L2 / 2 + 2, fr.termH + 2, fr.facadeD + fr.termDepth + 2) });
  }
  _ivSlow.vols = vols; return vols;
}
function updateInteriorVolumes() {
  const slow = interiorVolumesSlow(); _ivArr.length = 0; for (const v of slow) _ivArr.push(v);
  aircraft.updateMatrixWorld();
  _cabinVol.m.copy(aircraft.matrixWorld).invert(); _ivArr.push(_cabinVol); // setInteriorVolumes copies the values out — scratch is safe
  sky.setInteriorVolumes(_ivArr);
}
function renderRest(dt, night) {
  renderer.toneMappingExposure = sky.exposure; bloom.threshold = Math.max(1.0, 1.15 / sky.exposure); bloom.strength = 0.22 + 0.06 * night; bloom.radius = 0.38; // [Playtest2] the old 1.15/exposure threshold fell to ~0.44 at night, so every lamp and lit window bloomed into one white wash; floor it at 1.0 (only true light sources bloom), keep the night strength gain small, and tighten the radius (was 0.55) so a stand floodlight blooms as a lamp halo, not a screen-wide glare core
  LIGHT_U.uDay.value = 1 - ATM.uNight.value; aircraft.userData.parts.lightPts.mat.uniforms.uPx.value = renderer.getPixelRatio();
  sky.rainMat.uniforms.uVel.value.copy(fdm.vel).sub(W.wind); // [Weather] streaks slant with the weather wind, not just the aircraft's motion
  updateInteriorVolumes();
  // blob shadow
  const gh = ground(fdm.pos.x, fdm.pos.z).h; const agl = fdm.pos.y - gh; blob.visible = settings.quality !== 'ultra' && agl < 80 && ATM.uNight.value < 0.95;
  if (blob.visible) { blob.position.set(fdm.pos.x, gh + 0.12, fdm.pos.z); const e = fdm.euler(); blob.rotation.y = -e.hdg * D2R; blob.scale.set(30, 1, 38); blob.material.opacity = (1 - agl / 80) * (1 - W.sky_oc) * 0.9; }
  W.sky_oc = sky.weather.overcast;
  if (!W.menuMode && W.ils) aids.update(W.ils, fdm.pos, { px: renderer.getPixelRatio() }, ground); aids.g.visible = !W.menuMode && !!W.ils;
  if (composerOk) composer.render(dt); else renderer.render(scene, camera); // [Black screen fix] safety net: a dead composer must never leave a black canvas
  // instruments at ~20 Hz, spread across frames
  dispT += dt; if (dispT > (W.view === 'cockpit' ? 0.05 : 0.08)) { dispT = 0; const S = snapshot(); const order = W.view === 'cockpit' ? [['pfd'], ['nd'], ['ewd', 'sd']] : [['pfd'], ['pfd', 'nd']]; displays.draw(S, order[dispIdx++ % order.length]); W.S = S; updateNavStrip(S); }
  const hc = $('#hudc'); const hx = hc.getContext('2d');
  if (!W.menuMode && !W.onFoot && settings.hud && W.view !== 'cockpit' && W.view !== 'cabin' && W.S) drawHUD(hx, hc.width, hc.height, W.S, camera, settings.units, settings.extHud); else hx.clearRect(0, 0, hc.width, hc.height);
  audio.update({ fdm, apuN: sys.apuN, paused: W.paused || W.menuMode, ground: fdm.onGround, camDist: camera.position.distanceTo(aircraft.position), rain: W.wx === 'rain', nearAirport: true, groundH: gh, flapTarget: FLAPS[fdm.flapIdx].flap }, dt, W.view);
  music.update(dt, musicWant()); musicNowUI(); if (svcPanel.open) svcPanel.update(dt);
  Stories.frame(dt * (W.timeAccel || 1), { phase: W.cabPhase, onGround: fdm.onGround, toast }); // [Stories era] marker bob + the one cruise beat
  Charter.frame(dt * (W.timeAccel || 1), { phase: W.cabPhase, onGround: fdm.onGround, toast, foot, onFoot: W.onFoot, leadPos: () => StairsBus.leadPos(), leadWaiting: () => StairsBus.leadWaiting() }); // [Private charter] client marker bob + the one cruise beat (inert unless a charter is armed) — [Charter apron] env extended: the apron encounter rides the lead client's wait at the stairs
  Walkaround.frame(dt * (W.timeAccel || 1), { foot, onFoot: W.onFoot, signedIn: W.signedIn, toast }); // [Walk-around preflight] checkpoint prompts + markers on the apron (inert unless a terminal departure armed it)
  StairsBus.frame(W.paused ? 0 : dt * (W.timeAccel || 1), { camera, exposure: sky.exposure, simTime: W.simTime, admitNext: () => { const c = cabinObj(); return c ? c.admitNext() : false; }, entered: () => { const c = cabinObj(); return c ? c.boardingInfo().entered : 0; }, outCount: () => { const c = cabinObj(); return c ? c.boarders.reduce((n, p) => n + (p.state === 'gone' ? 1 : 0), 0) : 0; }, loungeDown: () => { const f = foot.parts && foot.parts.term && foot.parts.term.flightPax; return f ? f.reduce((n, p) => n + (p.bp && p.bp.state === 'gone' ? 1 : 0), 0) : 0; } }); // [Stairs + bus] bus routes, stair climbs, deplane mirror (inert unless a charter flight set it up)
  CityWalk.frame(dt * (W.timeAccel || 1), { foot, onFoot: W.onFoot, toast }); // [Walkable cities] shuttle prompts + ride fade + street life (inert unless a district armed)
  CrewTalk.frame(dt * (W.timeAccel || 1), { crew, foot, onFoot: W.onFoot, hold: !W.signedIn, home: !!(W.stand && W.stand.gateName === '7' && W.standB && W.standB.apt && W.standB.apt.icao === 'KTPA'), tod: W.tod, wx: W.wx, realTime: !!W.realTime, realWx: W.realWx && W.realWxReport ? { kind: W.realWxReport.kind, ts: W.realWxReport.ts, tempC: W.realWxReport.tempC, windKt: W.realWxReport.windKt } : null, ts: !!(W.realWx && W.realWxReport && W.realWxReport.ts), weekday: new Date().getDay(), beacon: !!sys.sw.beacon, eng: fdm.engRun, n1: Math.max(fdm.n1[0], fdm.n1[1]), temp: rampTempC(), apt: W.standB?.apt?.icao || null, ac: aircraft, fdm, onGround: fdm.onGround, altFt: fdm.pos.y / FT, toast }); // [RAMP LIFE Phase 4] beacon/engine/temp feed bad-day ops // [Crew conversations] talk prompt on the apron + the pushback interphone beats; [Nothing starts until sign-in] hold: the interphone beats wait for the captain (on-foot crew talk is not held); [RAMP LIFE Phase 2] home/tod/wx feed the Stand 7 crew memory
  if (!W.menuMode && (rescue.g.visible || fdm.scrape > 0 || rescue.evac || sys.fire[0].on || sys.fire[1].on || rescue.sparks.live || rescue.smoke.live || rescue.flames.live || (W.damage && W.damage.smoke))) rescue.update(dt, aircraft, { scrape: fdm.scrape, fire: [sys.fire[0].on, sys.fire[1].on], ground, foamOn: W.foam, smoulder: (!!fdm.belly && W.simTime - W.bellyT < 120) || !!W.damage }); // [Hard landings] damage smoke rides the rescue emitters
  if (!W.menuMode && !W.onFoot) { updateUI(); updateParkPrompt(); }
}
// boarding / deplaning music in the cabin while parked with power on; ambient music in the terminal halls
const MOOD_NAME = { bossa: 'bossa nova', pentatonic: 'pentatonic', lounge: 'lounge jazz' };
// cabin lights: manual (PA panel) or automatic, like a real crew: dimmed for taxi/takeoff/landing at night, dimmed on long legs once
// the aircraft has been cruising for a while (night setting after dark)
function cabinLights(dt) {
  W.airT = fdm.onGround ? 0 : (W.airT || 0) + (W.paused ? 0 : dt * W.timeAccel); const m = settings.cabinLights || 'auto'; if (m !== 'auto') return (W.cabLv = m);
  const night = ATM.uNight.value > 0.5, run = fdm.engRun[0] || fdm.engRun[1];
  return (W.cabLv = fdm.onGround ? (night && run && !W.parkedAt ? 'dim' : 'auto') : fdm.pos.y / FT < 10000 ? (night ? 'dim' : 'auto') : W.airT > 1200 ? (night ? 'night' : 'dim') : 'auto');
}
function syncLightsUI() { $$('#pLights button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.c === (settings.cabinLights || 'auto')))); }
function musicNowUI() { // PA panel 'now playing' readout
  const el = $('#pMusicNow'); if (!el) return; const p = music.now;
  const t = settings.music === false ? 'off' : p ? '♪ ' + (p === 'ambient' ? 'terminal ambient' : MOOD_NAME[p] || p) : 'plays at the gate';
  if (el._t !== t) { el._t = t; el.textContent = t; }
}
function musicWant() {
  if (W.menuMode || !W.started || W.paused || W.crashShown) return null;
  const mood = moodFor((W.primary?.apt || W.apt)?.icao);
  if (W.onFoot) { const tag = foot.zoneTag(); if (tag === 'hall' || !tag) return { kind: 'terminal', mood, level: 0.9 }; if (tag === 'bridge' || tag === 'gatedoor') return { kind: 'cabin', mood, level: 0.3 }; return { kind: 'cabin', mood, level: tag === 'cockpit' || tag === 'ckdoor' ? 0.5 : 1 }; }
  if (!fdm.onGround && W.cabPhase === 'cruise') return { kind: 'cabin', mood: 'lounge', level: 0.45 }; // [Stories era] Golden Airflow scores the cruise — soft, under the cabin sounds; the music on/off setting still rules (Music.update)
  const parked = fdm.onGround && Math.hypot(fdm.vel.x, fdm.vel.z) < 0.5 && sys.ac && ((W.stand && !W.push && !fdm.engRun[0] && !fdm.engRun[1]) || W.parkedAt);
  const lv = !parked ? 0 : W.view === 'cabin' ? 1 : W.view === 'cockpit' ? 0.3 : 0; return lv ? { kind: 'cabin', mood, level: lv } : null;
}
// ---------------------------------------------------------------- flight deck: per-frame update, shadows, reflections
let deckEnvT = 1e9, deckEnvKey = '', exteriorCasters = null;
function deckVisible() { return cockpit.visible && !!cockpit.userData.update; }
function deckCtx() {
  const S = W.S; const warn = S && S.warnings ? (S.warnings.some(m => m.c === 'r') ? 'r' : S.warnings.some(m => m.c === 'a') ? 'a' : null) : null;
  const dest = atc.arr || W.dest || W.cfg?.apt; const r = W.cfg?.route;
  return { fdm, sys, inp, exposure: sky.exposure, night: ATM.uNight.value, daylight: THREE.MathUtils.smoothstep(sky.sunElev, -4, 14) * (1 - 0.45 * sky.weather.overcast), camera, tod: W.tod, S, warn, freq: atc.tuned ? atc.tuned.mhz : 118.7, actions: deckActions,
    route: { o: W.cfg?.apt?.icao, d: dest?.icao, alt: r?.alt || fdm.ap.alt, wps: W.route ? ['RWY', ...W.route.map(w => w.name)] : null } };
}
function updateDeck(dt) {
  if (!deckVisible()) return;
  aircraft.updateMatrixWorld(); camera.updateMatrixWorld(); camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const ctx = deckCtx(); cockpit.userData.update(dt, ctx);
  const L = cockpit.userData.light(); const key = [L.dome, L.flood, L.disp, Math.round(sky.sunElev)].join(',');
  deckEnvT += dt; if (deckEnvT > 20 || key !== deckEnvKey) { deckEnvT = 0; deckEnvKey = key; try { cockpit.userData.updateEnv(renderer, sky.pmrem, sky, L); } catch (e) { errors.push('deck env: ' + e.message); } }
}
// sun shadows: a tight shadow box around the flight deck when you sit in it, the wide ultra box otherwise
function updateShadows() {
  if (!renderer.shadowMap.enabled) return;
  const s = sky.sun; s.castShadow = true; const c = s.shadow.camera; const dir = _shDir.copy(s.position).sub(s.target.position).normalize();
  const inDeck = deckVisible() && (W.view === 'cockpit' || W.onFoot); // sun or moon: light only enters through the windows
  const setSize = n => { if (s.shadow.mapSize.x !== n) { s.shadow.mapSize.set(n, n); if (s.shadow.map) { s.shadow.map.dispose(); s.shadow.map = null; } } };
  if (!exteriorCasters) { exteriorCasters = []; aircraft.traverse(o => { if (o.isMesh && o.castShadow && !isInDeck(o)) exteriorCasters.push(o); }); }
  if (inDeck) {
    setSize(settings.quality === 'medium' ? 1024 : 2048); const ctr = aircraft.localToWorld(_deckCtr.set(0, 1.1 + (TYPE.deckDy || 0), -15.5 + TYPE.deckDz));
    c.left = c.bottom = -1.8; c.right = c.top = 1.8; c.near = 0.5; c.far = 40; c.updateProjectionMatrix(); s.shadow.bias = -0.0002; s.shadow.normalBias = 0.012;
    s.target.position.copy(ctr); s.position.copy(ctr).addScaledVector(dir, 18); exteriorCasters.forEach(o => o.castShadow = false);
  } else if (settings.quality === 'ultra') {
    setSize(2048); c.left = c.bottom = -70; c.right = c.top = 70; c.near = 1; c.far = 2500; c.updateProjectionMatrix(); s.shadow.bias = -0.0004; s.shadow.normalBias = 0.05;
    s.target.position.copy(aircraft.position); s.position.copy(aircraft.position).addScaledVector(dir, 1200); exteriorCasters.forEach(o => o.castShadow = ATM.uNight.value < 0.9);
  } else if (settings.quality === 'high' || settings.quality === 'medium') {
    // Realism pass v1 (DESIGN X-1 / X-F1): high/medium used to fall through to the 256 px, ±1 m box below, so
    // outside the cockpit nothing cast a sun shadow at all. Give them a real stand-sized box around the aircraft —
    // the casters were already flagged at build time (airport art builds with sh = high||ultra, apron/runways receive).
    // Tier cost: one extra shadow-map render of what falls inside the box (2048 high / 1024 medium); low keeps the stub.
    const hi = settings.quality === 'high', B = hi ? 60 : 45;
    setSize(hi ? 2048 : 1024); c.left = c.bottom = -B; c.right = c.top = B; c.near = 1; c.far = 2500; c.updateProjectionMatrix(); s.shadow.bias = -0.0004; s.shadow.normalBias = hi ? 0.05 : 0.07;
    s.target.position.copy(aircraft.position); s.position.copy(aircraft.position).addScaledVector(dir, 1200); exteriorCasters.forEach(o => o.castShadow = ATM.uNight.value < 0.9);
  } else { setSize(256); c.left = c.bottom = -1; c.right = c.top = 1; c.updateProjectionMatrix(); }
}
function isInDeck(o) { for (let p = o; p; p = p.parent) if (p === cockpit) return true; return false; }
// head motion in the flight deck: g-load, sideslip, acceleration, ground roll and turbulence
const head = { p: new THREE.Vector3(), j: new THREE.Vector3(), t: 0 };
function headMotion(dt) {
  const f = fdm; head.t += dt; const k = 1 - Math.exp(-dt * 6);
  const gs = Math.hypot(f.vel.x, f.vel.z);
  const tgt = new THREE.Vector3(THREE.MathUtils.clamp(-(f.beta || 0) * 0.35, -0.03, 0.03), THREE.MathUtils.clamp(-(f.nz - 1) * 0.028, -0.035, 0.035), THREE.MathUtils.clamp((f.accel || 0) * 0.0035, -0.03, 0.03));
  head.p.lerp(tgt, k);
  const rough = (f.onGround ? Math.min(1, gs / 45) * 0.0035 : 0) + Math.min(1, f.gust.length() / 7) * 0.005 + (f.onGround && f.n1[0] > 15 ? 0.0003 : 0);
  const t = head.t; head.j.set(Math.sin(t * 13.1) * 0.6 + Math.sin(t * 23.7) * 0.4, Math.sin(t * 17.3 + 1) * 0.7 + Math.sin(t * 31.1) * 0.3, Math.sin(t * 11.7 + 2) * 0.5).multiplyScalar(rough);
  return head.p.clone().add(head.j);
}
// quick-look presets (8 pedestal, 9 overhead, 0 side window; same key again looks ahead)
const LOOKS = { 8: { yaw: -20, pitch: -55 }, 9: { yaw: -22, pitch: 60 }, 0: { yaw: 82, pitch: -6 }, fwd: { yaw: 0, pitch: -13 } };
function quickLook(n) { const L = look.target === LOOKS[n] ? LOOKS.fwd : LOOKS[n]; look.target = L; }
// mouse picking of flight-deck controls
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pickControl(cx, cy) {
  if (!deckVisible() || W.view !== 'cockpit' || W.onFoot) return null;
  ndc.set(cx / innerWidth * 2 - 1, -(cy / innerHeight) * 2 + 1); camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera); ray.far = 3;
  const h = ray.intersectObject(cockpit.userData.hit, false)[0]; return h ? cockpit.userData.controls[h.instanceId] : null;
}
let tipT = 0;
function showTip(cx, cy) {
  const el = $('#ckTip'); if (!el) return; const c = pickControl(cx, cy);
  if (!c) { el.style.opacity = 0; canvas.style.cursor = ''; return; }
  el.textContent = cockpit.userData.desc(c, deckCtx()); el.style.left = (cx + 16) + 'px'; el.style.top = (cy + 18) + 'px'; el.style.opacity = 1; canvas.style.cursor = 'pointer';
}
// [Flight systems] FCU targets: one getter/setter pair for every input surface (strip wheel,
// strip drag, type-in, keyboard, 3D knobs) so the steps, clamps and wraps can never disagree.
const FCU_STEP = { spd: 1, hdg: 1, alt: 100, vs: 100 };
function fcuGet(k) { const ap = fdm.ap; if (k === 'spd') return ap.spd || Math.round(fdm.ias); if (k === 'hdg') return ap.hdg; if (k === 'alt') return ap.alt; return ap.vert === 'V/S' ? ap.vs : 0; }
function fcuSet(k, v) { const ap = fdm.ap; if (k === 'spd') ap.spd = THREE.MathUtils.clamp(Math.round(v), 100, 340); if (k === 'hdg') { ap.hdg = ((Math.round(v) % 360) + 360) % 360; if (ap.on && ap.lat !== 'LOC') ap.lat = 'HDG'; } if (k === 'alt') ap.alt = THREE.MathUtils.clamp(Math.round(v / 100) * 100, 0, 39000); if (k === 'vs') { ap.vs = THREE.MathUtils.clamp(Math.round(v / 100) * 100, -6000, 6000); ap.vert = 'V/S'; } }
function fcuAdj(k, d, mult = 1) { fcuSet(k, fcuGet(k) + d * FCU_STEP[k] * mult); }
const deckActions = {
  gear: () => { fdm.setGear(!fdm.gearDown); if (fdm.onGround && !fdm.gearDown) { fdm.setGear(true); toast('Gear cannot retract on the ground'); } },
  park: () => { fdm.parkBrake = !fdm.parkBrake; toast('Parking brake ' + (fdm.parkBrake ? 'set' : 'released')); },
  signs: (b, sm) => setSigns(b, sm), ap: () => toggleAP(), athr: () => { const ap = fdm.ap; ap.athr = !ap.athr; if (ap.athr && !ap.spd) ap.spd = Math.round(fdm.ias); toast('A/THR ' + (ap.athr ? 'on' : 'off')); }, appr: () => armAppr(),
  autobrake: lv => { fdm.autobrake = fdm.autobrake === lv ? 0 : lv; toast('Autobrake ' + (fdm.autobrake ? ['', 'LO', 'MED', 'MAX'][lv] : 'off')); },
  callCabin: () => { audio.start(); audio.callDing && audio.callDing(); toast('Cabin crew: “Yes, captain?”', 3000); }, toast: m => toast(m), silence: () => fails.silence(),
  firePb: id => { if (id === 'fireApu') return toast('APU fire pushbutton: no APU fire.'); const i = id === 'fire2' ? 1 : 0; if (sys.fire[i].on || fails.has('fire' + (i + 1))) { fails.firePb(i); toast(`ENG ${i + 1} FIRE pushbutton pushed: engine ${i + 1} shut down, agents armed`, 4000); } else toast('Fire pushbuttons are guarded. No fire.'); },
  swapFreq: () => { }, ndRange: r => { W.ndRange = r; },
  fcuPush: (id, dir) => { const ap = fdm.ap; if (id === 'fcuSpd') { ap.spd = Math.round(fdm.ias); } else if (id === 'fcuHdg') { ap.hdg = Math.round(fdm.euler().hdg); ap.lat = 'HDG'; } else if (id === 'fcuAlt') { ap.vert = 'ALT*'; } else if (id === 'fcuVs') { ap.vert = 'ALT*'; } },
  fcuTurn: (id, d) => fcuAdj({ fcuSpd: 'spd', fcuHdg: 'hdg', fcuAlt: 'alt', fcuVs: 'vs' }[id], d),
  sound: k => { audio.start(); audio.click && audio.click(k); },
};
function footInput(dt) {
  const f = { fwd: 0, side: 0, run: keys.ShiftLeft || keys.ShiftRight, dyaw: footLook.dx * 0.0024 * settings.mouseSens, dpitch: footLook.dy * 0.0024 * settings.mouseSens };
  footLook.dx = footLook.dy = 0;
  if (keys.KeyW || keys.ArrowUp) f.fwd += 1; if (keys.KeyS || keys.ArrowDown) f.fwd -= 1; if (keys.KeyD) f.side += 1; if (keys.KeyA) f.side -= 1;
  if (keys.ArrowLeft) f.dyaw -= 1.8 * dt; if (keys.ArrowRight) f.dyaw += 1.8 * dt; if (keys.KeyQ) f.dyaw -= 1.8 * dt; if (keys.KeyE && false) f.dyaw += 1.8 * dt;
  if (pad.gp) { const a = pad.axes; f.fwd = THREE.MathUtils.clamp(f.fwd - a[1], -1, 1); f.side = THREE.MathUtils.clamp(f.side + a[0], -1, 1); f.dyaw += a[2] * 2.4 * dt; f.dpitch += a[3] * 1.7 * dt; f.run = f.run || pad.val[BTN.RT] > 0.4 || pad.held(BTN.LS); }
  return f;
}
function footInteract() {
  if (foot.interactFlow && foot.interactFlow()) return; // terminal flow (check-in / security) uses E first
  if (Stories.tryMeet(foot)) return; // [Stories era] saying hello to the story passenger uses E next
  if (Charter.tryMeet(foot)) { StairsBus.meetLead(); return; } // [Private charter] meeting your client uses E next (never armed on the same flight as a story) — [Charter apron] a hello at the stairs also releases the lead client to climb (a no-op on the retired lounge path)
  if (Walkaround.tryInspect(foot)) { CrewTalk.closeTalk(); return; } // [Walk-around preflight] a checkpoint in range outranks a chat — the headset operator stands AT the nose gear, and the gated inspection must always be reachable; a used press also dismisses any open talk card so the two cards never stack
  if (CrewTalk.tryTalk(foot)) return; // [Crew conversations] talking to a ground crew member uses E next
  if (CityWalk.tryRide(foot)) return; // [Walkable cities] the city shuttle ride uses E at a stop (hall landside / downtown corner)
  if (W.footMode === 'dep' && foot.pos.distanceTo(foot.seat) < 1.3) takeSeat();
  else if (W.footMode === 'arr' && foot.pos.distanceTo(foot.exitPos) < 6.5) finishTrip();
}
function footSkip() {
  // [Nothing starts until sign-in] the J crew path is exempt from the terminal flow by design — skipping ahead IS taking command, so it releases the gate before boarding is called.
  if (W.footMode === 'dep') { foot.pos.copy(foot.routeToCockpit[foot.routeToCockpit.length - 1]); foot.floorY = foot.pos.y; foot.boarding = true; captainSignedIn(); Walkaround.release(); if (!beginBoarding() && W.boarding && W.boarding.phase === 'pending' && !cleanDone()) toast(cleanWaitMsg(), 5000); } // [Walk-around preflight] the skip IS the captain taking command — it releases the preflight gate too, so no path can strand the flight — [Real turnaround] but it does not skip the cleaning: the session stays pending and opens itself when the cabin is clean
  else { foot.pos.copy(foot.exitPos).add(V3(0, 0, 0)); foot.floorY = foot.pos.y; foot.pos.addScaledVector(foot.parts.n, 3); }
}
function updateParkPrompt() {
  const el = $('#parkPrompt'); let txt = '';
  const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT;
  if (W.parkedAt && !W.onFoot) txt = 'Enter  Stand up and walk out with the passengers';
  else if (fdm.onGround && gs < 4 && !W.push && W.mode !== 'challenge' && fdm.td && (!W.damage || W.damage.tier === 1)) { const st = nearestFreeStand(120); if (st) txt = st.remote ? 'Enter  Park on the apron and shut down' : 'Enter  Park at gate ' + (st.gateName || '') + ' and shut down'; } // [Charter apron] the remote stand is not a gate · [Hard landings] a WRECKED jet is never offered a gate · [Leeway Nov 29] a tier 1 bent-gear jet is — the gate is where her trip ends
  if (el.textContent !== txt) el.textContent = txt; el.hidden = !txt;
}
function parkPromptAction() {
  if (keys.ShiftLeft || keys.ShiftRight) { if (W.taxiR && W.taxiR.pts && fdm.onGround) { W.autoTaxi = { pts: W.taxiR.pts.slice(1), i: 0, speed: 9 }; if (taxiLine) taxiLine.visible = true; toast('Auto-taxi engaged'); } return; }
  if (W.parkedAt && !W.onFoot) { enterFoot('arr'); return; }
  const gs = Math.hypot(fdm.vel.x, fdm.vel.z) / KT; if (fdm.onGround && gs < 4 && fdm.td && (!W.damage || W.damage.tier === 1)) { const st = nearestFreeStand(120); if (st) parkAtGate(st); }
}

// ---------------------------------------------------------------- UI
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.style.opacity = 1; clearTimeout(t._h); t._h = setTimeout(() => t.style.opacity = 0, ms); }
function callout(msg) { const c = $('#callout'); c.textContent = msg; c.style.opacity = 1; clearTimeout(c._h); c._h = setTimeout(() => c.style.opacity = 0, 900); }
function showLoad(on, msg) { const l = $('#loader'); if (on) { l.hidden = false; l.style.opacity = 1; $('#loadmsg').textContent = msg || ''; } else { l.style.opacity = 0; setTimeout(() => { if (l.style.opacity === '0') l.hidden = true; }, 600); } }
function showNote(A) {
  const n = $('#note'); const feat = A.featured;
  n.innerHTML = `<b>${A.icao}</b> · runways, thresholds and ILS geometry from OurAirports data. ${feat ? 'Coastline, hills, city and terminal layout are <b>approximate</b> hand-made surroundings.' : 'Terrain, town and terminal layout are <b>generic and approximate</b>.'}`;
  n.style.opacity = 1; clearTimeout(n._h); n._h = setTimeout(() => n.style.opacity = 0.45, 12000);
}
let uiT = 0;
function updateUI() {
  uiT += 1; if (uiT % 6) return; if (uiT % 30 === 0) updateMood(); updateColdList();
  const f = fdm, ap = f.ap, e = f.euler(), sp = f.speeds(), m = settings.units === 'metric';
  const sv = (id, txt) => { const n = $(id); if (n && !n._edit) n.textContent = txt; }; // [Flight systems] never stomp an open type-in editor
  sv('#fSpd', ap.athr ? String(Math.round(ap.spd)).padStart(3, '0') : (ap.spd ? String(Math.round(ap.spd)) : '---'));
  sv('#fHdg', String(Math.round(ap.hdg) % 360).padStart(3, '0'));
  sv('#fAlt', String(Math.round(ap.alt)).padStart(5, '0'));
  sv('#fVs', ap.vert === 'V/S' ? (ap.vs > 0 ? '+' : '') + String(ap.vs).padStart(4, '0') : '-----');
  const btn = (b, on) => { const el = $(`.fcub[data-b=${b}]`); if (el.getAttribute('aria-pressed') !== String(on)) el.setAttribute('aria-pressed', on); };
  btn('ap', ap.on); btn('athr', ap.athr); btn('hdgm', ap.on && ap.lat === 'HDG'); btn('nav', ap.on && ap.lat === 'NAV'); btn('loc', ap.lat === 'LOC' || ap.locArmed); btn('appr', !!(ap.appr && (ap.gsArmed || ap.vert === 'G/S' || ap.vert === 'FLARE')));
  $('#sThr').style.height = Math.round(f.tl * 100) + '%'; $('#sN1').textContent = f.n1[0].toFixed(0) + (f.reverser > 0.5 ? ' R' : '');
  $('#sFlap').textContent = FLAPS[f.flapIdx].name; $('#sGear').textContent = f.gearDamage >= 2 ? 'GONE' : f.gearPos > 0.99 ? 'DOWN' : f.gearPos < 0.01 ? 'UP' : 'TRANS'; // [Gear-off slide] torn gear reads GONE
  $('#sGear').style.color = f.gearDamage >= 2 ? 'var(--red)' : f.gearPos > 0.99 ? 'var(--green)' : f.gearPos < 0.01 ? 'var(--ink)' : 'var(--amber)';
  $('#sBrk').textContent = f.parkBrake ? 'PARK' : f.autobrake ? 'AUTO' : f.brake > 0.05 ? Math.round(f.brake * 100) + '%' : 'OFF'; $('#sBrk').style.color = f.parkBrake ? 'var(--amber)' : 'var(--ink)';
  $('#sTrim').textContent = (f.law === 'direct' ? f.trim : (f.trimDisp || 0)).toFixed(1);
  const A = W.primary?.apt || W.apt; const ll = W.geo.toLatLon(f.pos.x, f.pos.z);
  const idv = W.ils && !f.onGround ? ilsDeviation(W.ils, f.pos) : null; const dist = idv && idv.thrDist > 0 && idv.valid ? (idv.thrDist / NM).toFixed(1) + ' nm to ' + W.ils.ident : '';
  $('#info').innerHTML = `<span class="apt">${A ? A.icao + ' · ' + (A.iata || '') : ''}</span><span>${A ? A.name : ''}</span>
    <span><span class="k">Wind</span> ${String(Math.round(W.windFrom)).padStart(3, '0')}° / ${Math.round(W.windKt)} kt${W.gust ? ' gusting' : ''}</span>
    <span><span class="k">Local</span> ${fmtTime(W.tod)} · ${W.wx}${W.timeAccel > 1 ? ' · <b style="color:var(--fox)">×' + W.timeAccel + '</b>' : ''}</span>
    <span><span class="k">${m ? 'IAS' : 'IAS'}</span> ${m ? Math.round(f.ias * 1.852) + ' km/h' : Math.round(f.ias) + ' kt'} · <span class="k">VREF</span> ${Math.round(sp.vref)}</span>
    ${W.boarding && W.boarding.phase === 'boarding' && cabinObj() ? `<span><span class="k">Boarding</span> ${cabinObj().boardingInfo().seated} / ${cabinObj().boardingInfo().total}${W.boarding.group ? ' · group ' + W.boarding.group : ''}</span>` : ''}${W.mode !== 'challenge' ? `<span><span class="k">Cabin</span> ${moodOf(CC.v)} ${Math.round(CC.v)}%${W.signs.belt ? ' · <b style="color:#fff4d8">belts</b>' : ''}</span>` : ''}${dist ? `<span><span class="k">ILS</span> ${dist}</span>` : ''}<span class="k">${fps} fps · ${Math.round(renderScale * 100)}% res</span>`;
}
const COLD_STEPS = [
  ['BAT 1 and BAT 2 on', 'overhead ELEC', () => sys.sw.bat1 && sys.sw.bat2],
  ['EXT PWR on (ground power) or APU', 'overhead ELEC', () => sys.sw.extPwr || sys.apuAvail],
  ['APU MASTER SW, then START (wait for AVAIL)', 'overhead APU', () => sys.apuAvail],
  ['APU BLEED on', 'overhead AIR COND', () => sys.sw.apuBleed],
  ['BEACON and NAV & LOGO on', 'overhead EXT LT', () => sys.sw.beacon && sys.sw.nav],
  ['SEAT BELTS on', 'overhead SIGNS', () => sys.sw.belts],
  ['ENG MODE to IGN', 'pedestal', () => sys.sw.engMode === 'IGN' || (fdm.engRun[0] && fdm.engRun[1])],
  ['ENG 2 MASTER on, wait for N2 58 %', 'pedestal', () => fdm.engRun[1]],
  ['ENG 1 MASTER on', 'pedestal', () => fdm.engRun[0]],
  ['ENG MODE back to NORM, APU BLEED off', 'pedestal + overhead', () => fdm.engRun[0] && fdm.engRun[1] && sys.sw.engMode === 'NORM' && !sys.sw.apuBleed],
];
// automatic engine start (button on the ground, pad A): runs the real sequence through the systems model
const AUTOSTART = [
  ['Batteries on', () => { sys.sw.bat1 = sys.sw.bat2 = true; return true; }],
  ['Ground power on', () => { if (sys.extAvail && !sys.apuAvail) sys.sw.extPwr = true; return true; }],
  ['Starting the APU', () => { if (sys.apuAvail) return true; sys.sw.apuMaster = true; if (sys.apuFlap >= 1) sys.sw.apuStart = true; return false; }],
  ['APU bleed on', () => { sys.sw.apuBleed = true; return true; }],
  ['Beacon on', () => { sys.sw.beacon = true; sys.sw.nav = true; return true; }],
  ['Engine mode IGN / START', () => { sys.sw.engMode = 'IGN'; return true; }],
  ['Starting engine 2', () => { sys.sw.master2 = true; return fdm.engRun[1] || fdm.n2[1] > 50; }], // engine 1 follows once engine 2 is past 50 % N2
  ['Starting engine 1', () => { sys.sw.master1 = true; return fdm.engRun[0]; }],
  ['Engine mode NORM, APU bleed off', () => { sys.sw.engMode = 'NORM'; sys.sw.apuBleed = false; sys.sw.extPwr = false; return true; }],
];
function startEngines() { if (W.autoStart || (fdm.engRun[0] && fdm.engRun[1]) || !fdm.onGround) return; audio.start(); W.autoStart = { i: 0, t: 0, shown: -1 }; }
function autoStartStep(dt) {
  const A = W.autoStart; if (!A) return; A.t -= dt; if (A.t > 0) return;
  const step = AUTOSTART[A.i]; if (!step) { W.autoStart = null; W.coldDone = true; toast('Both engines running. Ready to taxi.', 3500); return; }
  if (A.shown !== A.i) { A.shown = A.i; audio.click && audio.click('switch'); foGesture(/engine|thrust|master/i.test(step[0]) ? 'pedestal' : 'overhead'); }
  if (step[1]()) { A.i++; A.t = 0.7; }
}
let engStartShown = null;
function updateEngStart() {
  const el = $('#engStart'); if (!el) return; const show = W.started && !W.menuMode && !W.onFoot && !W.paused && fdm.onGround && !(fdm.engRun[0] && fdm.engRun[1]) && !fdm.belly && !W.evac && !sys.engFault[0] && !sys.engFault[1];
  if (show !== engStartShown) { el.hidden = !show; engStartShown = show; } if (!show) return;
  const b = $('#engStartBtn'), A = W.autoStart; const i = A ? Math.min(A.i, AUTOSTART.length - 1) : -1;
  const t = A ? AUTOSTART[i][0] + (i >= 6 && i <= 7 ? ` · N2 ${Math.round(fdm.n2[i === 6 ? 1 : 0])}%` : i === 2 ? ` · ${Math.round(sys.apuN)}%` : '') : 'Start engines';
  if (b.textContent !== t) b.textContent = t; b.disabled = !!A;
}
function updateColdList() {
  const el = $('#coldList'); if (!el) return; const show = sys.cold && !W.coldDone && !W.onFoot && !W.menuMode;
  if (!show) { if (!el.hidden) el.hidden = true; return; }
  let next = -1; const rows = COLD_STEPS.map(([t, where, ok], i) => { const d = !!ok(); if (!d && next < 0) next = i; return `<li class="${d ? 'ok' : i === next ? 'now' : ''}"><b>${d ? '✓' : i + 1}</b><span>${t}<small>${where}</small></span></li>`; });
  if (next < 0) { W.coldT = (W.coldT || 0) + 0.1; if (W.coldT > 8) W.coldDone = true; }
  el.hidden = false; el.innerHTML = `<div class="rhead"><span class="rlab">COLD &amp; DARK</span><span class="rname">${next < 0 ? 'Engines running. Ready to taxi.' : 'Start the aircraft'}</span></div><ol>${rows.join('')}</ol><div class="rfoot"><span>9 overhead · 8 pedestal · hover to read, click to operate</span></div>`;
}
// [Flight systems] type-a-number editor for an FCU strip value: click the value, type, Enter.
function fcuEdit(el, k) {
  if (el._edit) return; el._edit = true; el.classList.add('editing');
  const span = el.querySelector('.v'); span._edit = true; // updateUI must not overwrite the editor
  const inp = document.createElement('input'); inp.className = 'fcuedit'; inp.setAttribute('aria-label', (el.title || k) + ' — type a value, Enter to set');
  inp.value = k === 'hdg' ? String(fcuGet(k)).padStart(3, '0') : String(fcuGet(k));
  span.style.visibility = 'hidden'; el.appendChild(inp); inp.focus(); inp.select();
  let done = false;
  const close = commit => { if (done) return; done = true; if (commit) { const v = parseFloat(inp.value); if (isFinite(v)) fcuSet(k, v); } inp.remove(); span.style.visibility = ''; span._edit = false; el._edit = false; el.classList.remove('editing'); canvas.focus(); };
  inp.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') close(true); else if (ev.key === 'Escape') close(false); });
  inp.addEventListener('pointerdown', ev => ev.stopPropagation());
  inp.addEventListener('blur', () => close(true));
}
function bindFCU() {
  $$('.fcuw').forEach(el => { const k = el.dataset.k;
    el.addEventListener('wheel', ev => { ev.preventDefault(); fcuAdj(k, ev.deltaY < 0 ? 1 : -1, ev.shiftKey ? 5 : 1); }, { passive: false });
    // click-drag up/down turns the knob (3 px per step); a plain click opens the type-in editor
    let drag = null;
    el.addEventListener('pointerdown', ev => { if (ev.button !== 0 || el._edit) return; drag = { y: ev.clientY, v: fcuGet(k), moved: false }; try { el.setPointerCapture(ev.pointerId); } catch (e) { } });
    el.addEventListener('pointermove', ev => { if (!drag) return; const dy = drag.y - ev.clientY; if (Math.abs(dy) > 3) drag.moved = true; if (drag.moved) { el.classList.add('editing'); fcuSet(k, drag.v + Math.round(dy / 3) * FCU_STEP[k]); } });
    el.addEventListener('pointerup', () => { if (!drag) return; const wasDrag = drag.moved; drag = null; el.classList.remove('editing'); if (!wasDrag) fcuEdit(el, k); });
    el.addEventListener('pointercancel', () => { drag = null; el.classList.remove('editing'); }); });
  $$('.fcub').forEach(el => el.addEventListener('click', () => { const ap = fdm.ap; switch (el.dataset.b) {
    case 'ap': toggleAP(); break; case 'athr': ap.athr = !ap.athr; if (ap.athr && !ap.spd) ap.spd = Math.round(fdm.ias); break;
    case 'hdgm': ap.lat = 'HDG'; ap.locArmed = false; break; case 'nav': if (W.route) { ap.lat = 'NAV'; } else toast('No route loaded'); break;
    case 'loc': if (!W.ils) armAppr(); ap.locArmed = true; break; case 'appr': armAppr(); break; } canvas.focus(); }));
}
// [Free Flight: sandbox + living world] the pause menu carries the sandbox controls — instant time of
// day, instant weather, and a jump to a fresh start of the same flight — in Free Flight ONLY. Other
// modes never see the panel, and their pause menu is byte-for-byte as before. The controls call the
// same setTimeOfDay/setWeather the setup panel uses, so nothing about the world model changes.
function ffSync() { const ff = $('#ffPanel'); if (!ff) return; const show = W.mode === 'free' && !W.menuMode; ff.hidden = !show; if (!show) return;
  const t = $('#ffTod'); if (t) { t.value = Math.round(W.tod / 5) * 5; $('#ffTodv').textContent = fmtTime(W.tod); }
  $$('#ffWx button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === W.wx))); }
function togglePause() { if (!W.started || W.menuMode) return; const p = $('#pause'); p.hidden = !p.hidden; W.paused = !p.hidden; if (!p.hidden) { ffSync(); const qp = $('#quietPanel'); if (qp && qp._sync) qp._sync(); } }
function toMenu() { foot.dispose(); disposeFlightCabin(); if (paOpen) togglePA(false); svcPanel.toggle(false); stand7.disarm(); sig.disarm(); W.onFoot = false; $('#foot').hidden = true; $('#radio').hidden = true; radioOpen = false; showTaxi(null); W.push = null; W.autoTaxi = null; crew.clear(); try { document.exitPointerLock && document.exitPointerLock(); } catch (e) { } $('#pause').hidden = true; W.paused = false; $('#flight').hidden = true; $('#menu').hidden = false; W.menuMode = true; startMenuScene(); applyPositionToMenu(); }

// ---- menu
// [Era Four 1d — Where You Left Her] position persistence. The save stays tiny:
// store 'pos' = { icao, at (real epoch ms), tod }. The positioning courtesy is
// the ONE named exception to the no-teleport law: between sessions/flights it
// repositions the jet free and unscored, and records exactly ONE binary line in
// store 'poslog'. Nothing here ever moves a parked in-session aeroplane.
const POS_WX = ['clear', 'scattered', 'overcast', 'rain', 'snow', 'fog'];
let _wxDriftTouched = false; // the player picked a weather explicitly — drift never overrides that
let _wxDriftDays = 0; // days of drift already folded into the weather default (idempotent re-entry)
function getPos() { const p = store.get('pos', null); if (!p || !p.icao) return null; const A = World.byIcao.get(p.icao); return A ? { icao: A.icao, at: p.at || 0, tod: p.tod || null, apt: A } : null; }
function posDays(p) { if (!p || !p.at) return 0; return Math.min(7, Math.max(0, Math.floor((Date.now() - p.at) / 86400000))); } // [Forgiveness law] drift is capped at seven in-world days
function writePos(icao) { store.set('pos', { icao, at: Date.now(), tod: W.tod != null ? fmtTime(W.tod) : null }); }
function recordPositioning(fromIcao, toIcao) { if (!fromIcao || !toIcao || fromIcao === toIcao) return false; const pl = store.get('poslog', []); pl.unshift({ date: new Date().toISOString().slice(0, 10), from: fromIcao, to: toIcao }); store.set('poslog', pl.slice(0, 50)); store.set('pos', { icao: toIcao, at: Date.now(), tod: null }); return true; }
function updatePosBtn() { const bar = $('#flybar'); if (!bar) return; let b = $('#posBtn'); const P = getPos(); const show = !!(P && sel.apt && P.icao !== sel.apt.icao);
  if (!show) { if (b) b.hidden = true; return; }
  if (!b) { b = document.createElement('button'); b.id = 'posBtn'; b.className = 'go ghost'; b.onclick = () => { const P2 = getPos(); if (P2 && sel.apt && recordPositioning(P2.icao, sel.apt.icao)) { flySum(); toast('Positioned: the jet is now at ' + sel.apt.icao + ' — free, as always.', 4000); } }; const fb = $('#fly'); if (fb && fb.parentNode === bar) bar.insertBefore(b, fb); else bar.appendChild(b); }
  b.hidden = false; b.textContent = `Position the jet: ${P.icao} → ${sel.apt.icao} (free)`; }
function applyPositionToMenu() { const P = getPos(); if (!P) return; selectAirport(P.apt, true);
  // [Drift] the departure weather DEFAULT rotates deterministically by whole
  // days sat (capped at 7) — defaults only: an explicit pick is never touched,
  // time-of-day never changes, and there is no mechanical effect anywhere.
  if (!_wxDriftTouched) { const d = posDays(P), delta = d - _wxDriftDays; if (delta !== 0) { const i = POS_WX.indexOf(sel.wx || 'clear'); if (i >= 0) { sel.wx = POS_WX[(((i + delta) % POS_WX.length) + POS_WX.length) % POS_WX.length]; $$('#wxSeg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === sel.wx))); } _wxDriftDays = d; } }
  flySum(); }
const featured = () => World.featured.map(i => World.byIcao.get(i)).filter(Boolean);
function drawDiagram(cv, apt, selIdent, opts = {}) {
  const c = cv.getContext('2d'); const w = cv.width, h = cv.height; c.clearRect(0, 0, w, h);
  const g = airportGeometry(apt); let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
  for (const e of g.ends) { minx = Math.min(minx, e.x); maxx = Math.max(maxx, e.x); minz = Math.min(minz, e.z); maxz = Math.max(maxz, e.z); }
  const pad = opts.pad ?? 26; const s = Math.min((w - pad * 2) / Math.max(maxx - minx, 400), (h - pad * 2) / Math.max(maxz - minz, 400));
  const ox = w / 2 - (minx + maxx) / 2 * s, oz = h / 2 - (minz + maxz) / 2 * s; const P = (x, z) => [ox + x * s, oz + z * s];
  c.lineCap = 'butt';
  for (const r of g.runways) { const [x0, y0] = P(r.a.x, r.a.z), [x1, y1] = P(r.b.x, r.b.z); c.strokeStyle = 'rgba(210,222,240,0.9)'; c.lineWidth = Math.max(opts.small ? 3 : 4, r.W * s * 2.2); c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    if (!opts.small) { c.strokeStyle = 'rgba(20,30,50,.8)'; c.setLineDash([6, 6]); c.lineWidth = 1; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); c.setLineDash([]); } }
  c.font = `${opts.small ? 10 : 15}px "B612 Mono", monospace`; c.textAlign = 'center'; c.textBaseline = 'middle';
  for (const e of g.ends) { const [x, y] = P(e.x - e.dir.x * (opts.small ? 90 : 120) / s * (opts.small ? 0.05 : 0.09) * s / s * 1, e.z - e.dir.z * 0); const off = (opts.small ? 11 : 18); const tx = P(e.x, e.z)[0] - e.dir.x * off, ty = P(e.x, e.z)[1] - e.dir.z * off;
    const sel = e.ident === selIdent; c.fillStyle = sel ? '#f29a4c' : (opts.small ? 'rgba(160,180,210,.85)' : '#cfd8e6'); c.fillText(e.ident, tx, ty);
    if (sel) { const [ax, ay] = P(e.thrX - e.dir.x * 1400, e.thrZ - e.dir.z * 1400); const [bx, by] = P(e.thrX, e.thrZ); c.strokeStyle = '#f29a4c'; c.lineWidth = 2; c.setLineDash([5, 5]); c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke(); c.setLineDash([]); c.fillStyle = '#f29a4c'; c.beginPath(); c.arc(bx, by, 4, 0, 7); c.fill(); } }
  if (!opts.small) { c.fillStyle = 'rgba(200,210,230,.7)'; c.font = '12px "B612 Mono", monospace'; c.textAlign = 'left'; const km = 1000 * s; c.fillRect(16, h - 22, km, 2); c.fillText('1 km', 20 + km, h - 21); c.textAlign = 'center'; c.fillText('N', w - 24, 22); c.beginPath(); c.moveTo(w - 24, 30); c.lineTo(w - 29, 44); c.lineTo(w - 19, 44); c.closePath(); c.fill(); }
}
let sel = { apt: null, end: null, start: 'runway' };
// player livery: repaint the jet in place and persist the choice (fox.livery)
function setPlayerLivery(id) {
  if (!LIVERIES.some(l => l.id === id)) return savedLivery();
  const P = aircraft.userData.parts; if (P && P.repaint) P.repaint(id);
  saveLivery(id);
  $$('#livSeg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === id)));
  const L = LIVERIES.find(l => l.id === id); const d = $('#livDesc'); if (d && L) d.textContent = L.name + ' — ' + L.desc + ' Saved on this device.';
  return id;
}
// [Aircraft types] type choice is a build-time choice like graphics quality: persist + reload.
function setPlayerType(id) {
  if (!TYPES.some(t => t.id === id)) return TYPE.id;
  saveType(id);
  $$('#typeSeg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === id)));
  const T = TYPES.find(t => t.id === id); const d = $('#typeDesc'); if (d && T) d.textContent = T.name + ' — ' + T.desc;
  if (id !== TYPE.id) { toast('Aircraft: ' + T.name + ' — applies on reload'); setTimeout(() => location.reload(), 600); }
  return id;
}
// [Menu redesign] re-group the Free Flight setup's two columns into the numbered
// dispatch-manifest blocks of the new design, and dock the Fly button in a sticky
// footer bar carrying a live summary line (#flysum, fed by flySum()). Pure DOM
// moves: every node keeps its identity and listeners; anything the blocks don't
// claim is parked in a trailing block rather than dropped.
function menuManifest() {
  const setup = $('#setup'); if (!setup || setup.dataset.manifest) return; setup.dataset.manifest = '1';
  const [left, right] = setup.children; if (!left || !right) return;
  const fieldOf = id => { const n = document.getElementById(id); return n ? n.closest('.field') : null; };
  const rowOf = id => { const n = document.getElementById(id); return n ? n.closest('.row2') : null; };
  const togOf = id => { const n = document.getElementById(id); return n ? n.closest('.toggle') : null; };
  const blocks = [
    ['01', 'Runway', [left.children[0], $('#aptkv'), $('#aptnote'), fieldOf('rwlist')]],
    ['02', 'Start', [fieldOf('startSeg')]],
    ['03', 'Aircraft', [fieldOf('typeSeg')]],
    ['04', 'Destination', [fieldOf('destQ')]],
    ['05', 'Time & Weather', [fieldOf('tod'), fieldOf('wxSeg'), rowOf('wdir'), togOf('gusts')]],
  ];
  const frag = document.createDocumentFragment();
  for (const [no, title, nodes] of blocks) {
    const d = document.createElement('div'); d.className = 'mblock';
    d.innerHTML = `<div class="mhead"><span class="mno">${no}</span><span class="mtitle">${title}</span></div>`;
    for (const n of nodes) if (n) d.appendChild(n);
    frag.appendChild(d);
  }
  const leftovers = [...left.children, ...right.children].filter(n => n.id !== 'fly');
  if (leftovers.length) { const d = document.createElement('div'); d.className = 'mblock'; for (const n of leftovers) d.appendChild(n); frag.appendChild(d); }
  const flyBtn = document.getElementById('fly');
  setup.replaceChildren(frag);
  const bar = document.createElement('div'); bar.id = 'flybar';
  const sum = document.createElement('div'); sum.id = 'flysum'; bar.appendChild(sum);
  if (flyBtn) bar.appendChild(flyBtn);
  const wrap = $('#setupWrap'); if (wrap) wrap.appendChild(bar);
}
function buildMenu() {
  menuManifest();
  $('#stA').textContent = World.stats.airports.toLocaleString(); $('#stR').textContent = World.stats.runways.toLocaleString(); $('#stN').textContent = World.stats.navaids.toLocaleString();
  { const ts = $('#topStats'); if (ts) ts.innerHTML = `<b>${World.stats.airports.toLocaleString()}</b> airports · Tampa, Florida · Golden hour`; }
  const cards = $('#cards'); cards.innerHTML = '';
  for (const A of featured()) {
    const g = airportGeometry(A); const b = document.createElement('button'); b.className = 'card'; b.setAttribute('aria-pressed', 'false'); const idnC = identityFor(A); b.style.setProperty('--acc', idnC.stripe2 || (idnC.hall && idnC.hall.signFg) || '#f29a4c');
    b.innerHTML = `<canvas width="420" height="236"></canvas><span class="pill">${A.icao === 'MPTO' ? 'Panamá' : 'Featured'}</span><div class="meta"><div class="code"><b>${A.iata}</b><span>${A.icao}</span></div><div class="nm">${A.name}</div><div class="sub">${A.city}, ${A.country} · ${g.runways.length} rwy · ${Math.round(g.elevFt)} ft</div></div>`;
    drawDiagram(b.querySelector('canvas'), A, null, { small: true, pad: 30 }); b.onclick = () => selectAirport(A); cards.appendChild(b);
  }
  const q = $('#q'); q.addEventListener('input', () => { const r = search(q.value); const box = $('#results'); box.hidden = !q.value.trim(); box.innerHTML = r.length ? '' : '<div class="empty">No airport matches. Try an ICAO (KTPA), IATA (TPA) or a city name.</div>';
    for (const A of r) { const el = document.createElement('button'); el.innerHTML = `<span class="ic">${A.icao}</span><span class="ia">${A.iata || '—'}</span><span class="nm">${A.name}<small>${A.city ? A.city + ', ' : ''}${A.country}</small></span><span class="rw">${A.runways.length} RWY</span>`; el.onclick = () => { selectAirport(A); }; box.appendChild(el); } });
  $$('#nav button').forEach(b => b.onclick = () => { $$('#nav button').forEach(x => x.setAttribute('aria-current', x === b)); $$('#sheet .sec').forEach(s => s.hidden = s.dataset.sec !== b.dataset.sec); if (b.dataset.sec === 'logbook') renderLog(); if (b.dataset.sec === 'charter') renderContracts(); });
  const seg = (id, fn) => $$(`#${id} button`).forEach(b => b.onclick = () => { $$(`#${id} button`).forEach(x => x.setAttribute('aria-pressed', x === b)); fn(b.dataset.v); });
  seg('startSeg', v => sel.start = v); seg('wxSeg', v => { sel.wx = v; _wxDriftTouched = true; if (RealWeather.isOn()) applyRealWeather(false); }); // [Real Weather] picking a sky is the player choosing manual weather // [Era Four 1d] an explicit weather pick retires the drift default for the session
  { const dq = $('#destQ'), dr = $('#destRes'); // destination picker (empty = automatic)
    dq.oninput = () => { const q = dq.value.trim(); if (!q) { sel.dest = null; destInfo(); } const r = q ? search(q, 8).map(x => World.byIcao.get(x.icao) || x).filter(D => D !== sel.apt) : []; dr.replaceChildren(); dr.hidden = !r.length;
      for (const D of r) { const b = document.createElement('button'), t = document.createElement('b'), m = document.createElement('small'); t.textContent = D.icao; m.textContent = [D.iata, D.city || D.name].filter(Boolean).join(' · '); b.append(t, m); b.onclick = () => { sel.dest = D; dq.value = D.icao + ' · ' + D.name; dr.hidden = true; destInfo(); }; dr.appendChild(b); } }; }
  const tod = $('#tod'), wd = $('#wdir'), ws = $('#wspd'); const upd = () => { $('#todv').textContent = fmtTime(+tod.value); $('#wdirv').textContent = String(wd.value).padStart(3, '0') + '°'; $('#wspdv').textContent = ws.value + ' kt'; };
  tod.oninput = upd; wd.oninput = upd; ws.oninput = upd; upd();
  $('#fly').onclick = () => { audio.start(); const g = airportGeometry(sel.apt); go({ apt: sel.apt, end: sel.end, start: sel.start, dest: sel.dest && sel.dest !== sel.apt ? sel.dest.icao : undefined, tod: RealTime.isOn() ? undefined : +tod.value, wx: RealWeather.isOn() ? undefined : (sel.wx || 'clear'), windFrom: +wd.value, windKt: +ws.value, gusts: $('#gusts').checked, mode: 'free', cold: $('#coldDark').checked }); };
  // start anywhere: world map (procedural land, airport dots), position, altitude, heading, speed; starts airborne on autopilot
  // [Era Four 1b] gated on START_ANYWHERE (permanently false), NOT on the streaming switch: the menu spawn stays dark even though the stream is on
  $('#nav button[data-sec=anywhere]').hidden = !START_ANYWHERE;
  if (START_ANYWHERE) { const cv = $('#wmap'), any = { lat: 45.5, lon: -35 }, num = id => $('#' + id); let wx = 'clear';
    const redraw = () => { try { drawWorldMap(cv, { mark: any, hdg: +num('anyHdg').value }); } catch (e) { return; } const A = nearestAnywhere(any.lat, any.lon), s = terrain.planet ? terrain.planet.sample(any.lat, any.lon) : null;
      $('#wmapInfo').textContent = `${fmtLL(any.lat, any.lon)} · ${s ? (s[0] > 0.5 ? 'open sea' : s[2] > 0.25 ? 'mountains' : 'land') : ''} · nearest airport ${A ? A.icao + ' · ' + Math.round(haversine(any.lat, any.lon, A.lat, A.lon) / NM) + ' nm' : '—'}`; };
    const setLL = (la, lo) => { any.lat = Math.max(-80, Math.min(80, la)); any.lon = ((lo + 540) % 360) - 180; num('anyLat').value = any.lat.toFixed(2); num('anyLon').value = any.lon.toFixed(2); redraw(); };
    cv.onclick = e => { const r = cv.getBoundingClientRect(); setLL(90 - (e.clientY - r.top) / r.height * 180, (e.clientX - r.left) / r.width * 360 - 180); };
    num('anyLat').onchange = num('anyLon').onchange = () => setLL(+num('anyLat').value || 0, +num('anyLon').value || 0);
    const upd = () => { $('#anyAltv').textContent = (+num('anyAlt').value).toLocaleString() + ' ft'; $('#anyHdgv').textContent = String(num('anyHdg').value).padStart(3, '0') + '°'; $('#anySpdv').textContent = num('anySpd').value + ' kt'; $('#anyTodv').textContent = fmtTime(+num('anyTod').value); };
    for (const id of ['anyAlt', 'anyHdg', 'anySpd', 'anyTod']) num(id).oninput = () => { upd(); if (id === 'anyHdg') redraw(); };
    seg('anyWx', v => wx = v);
    $$('#anyPicks button').forEach(b => b.onclick = () => { const [la, lo, alt, h] = b.dataset.p.split(',').map(Number); num('anyAlt').value = alt; num('anyHdg').value = h; upd(); setLL(la, lo); });
    $('#anyFly').onclick = () => { audio.start(); go({ apt: nearestAnywhere(any.lat, any.lon), start: 'anywhere', lat: any.lat, lon: any.lon, altFt: +num('anyAlt').value, hdg: +num('anyHdg').value, kt: +num('anySpd').value, tod: RealTime.isOn() ? undefined : +num('anyTod').value, wx: RealWeather.isOn() ? undefined : wx, windFrom: 270, windKt: 12, mode: 'free' }); };
    upd(); redraw(); }
  // [Private charter] the contract board: named clients who booked the captain and the
  // PJ-1. Picking a contract flies it — if another type is installed, the jet is applied
  // first (the fleet's persist + reload idiom) and the booking is stashed for the boot to
  // pick up, so the click still lands in the same flight. Flown contracts stay on the
  // board, marked, until the whole roster has flown and the cycle restarts.
  let chtrStart = 'terminal';
  seg('chtrStartSeg', v => chtrStart = v);
  function renderContracts() {
    const list = $('#chtrList'); if (!list) return; const used = Charter.usedIds(); list.innerHTML = '';
    // [Era Four 1d] the board meets you where the jet is: contracts departing
    // the jet's position sort first (stable otherwise) under a plain note.
    // Nothing is locked or gated — sorting and the note only.
    const P = getPos(); const cs = [...Charter.CONTRACTS].sort((a, b) => ((b.from === (P && P.icao)) ? 1 : 0) - ((a.from === (P && P.icao)) ? 1 : 0));
    if (P && cs.some(C => C.from === P.icao)) { const h = document.createElement('div'); h.className = 'empty'; h.id = 'chtrPosNote'; h.textContent = `Waiting for you in ${P.apt.city || P.apt.name} — contracts departing ${P.icao} are listed first.`; list.appendChild(h); }
    for (const C of cs) { const A = World.byIcao.get(C.from), B = World.byIcao.get(C.to); if (!A || !B) continue; const done = used.includes(C.id); const el = document.createElement('button'); el.className = 'item'; el.dataset.contract = C.id;
      el.innerHTML = `<div><h3>${C.title}</h3><p>${A.iata} → ${B.iata} · ${C.party} guests · ${C.occasion}</p></div><div class="best">${done ? 'Flown' : 'Guests'}<b>${done ? '✓' : C.party}</b></div>`;
      el.onclick = () => flyCharter(C); list.appendChild(el); }
  }
  function flyCharter(C) {
    audio.start(); const A = World.byIcao.get(C.from); if (!A) return;
    if (TYPE.id !== 'pjet') { try { localStorage.setItem('fox.charterStart', JSON.stringify({ id: C.id, start: chtrStart })); } catch (e) { } setPlayerType('pjet'); return; }
    go({ apt: A, start: chtrStart, dest: C.to, tod: C.tod, wx: C.wx, windFrom: 240, windKt: 7, mode: 'charter', contract: C.id });
  }
  renderContracts();
  // challenges
  const chl = $('#chList'); const best = store.get('best', {});
  for (const ch of CHALLENGES) { const A = World.byIcao.get(ch.icao); if (!A) continue; const el = document.createElement('button'); el.className = 'item';
    el.innerHTML = `<div><h3>${ch.title}</h3><p>${ch.fail === 'v1' ? 'An engine fails at V1: keep it straight, fly the ECAM, declare MAYDAY and come back. ' : ch.fail === 'gear' ? 'The gear will not extend: try the gravity extension, brace, belly landing. ' : ''}${A.name} · Runway ${ch.end} · ${fmtTime(ch.tod)} · ${ch.wx} · wind ${String(ch.windFrom).padStart(3, '0')}°/${ch.windKt} kt${ch.gusts ? ' gusting' : ''}</p></div><div class="best">Best<b>${best[ch.id] ?? '—'}</b></div>`;
    el.onclick = () => { audio.start(); go({ apt: A, end: ch.end, start: ch.start || 'final', fail: ch.fail, finalNm: ch.finalNm, tod: ch.tod, wx: ch.wx, windFrom: ch.windFrom, windKt: ch.windKt, gusts: ch.gusts, mode: 'challenge', chId: ch.id, title: ch.title }); }; chl.appendChild(el); }
  const rl = $('#rtList'); const routeEls = [];
  for (const r of ROUTES) { const A = World.byIcao.get(r.from), B = World.byIcao.get(r.to); if (!A || !B) continue; r.toApt = B; const d = haversine(A.lat, A.lon, B.lat, B.lon) / NM; const el = document.createElement('button'); el.className = 'item';
    el.innerHTML = `<div><h3>${r.title}</h3><p>${A.iata} → ${B.iata} · ${Math.round(d)} nm direct · cruise ${r.alt.toLocaleString()} ft · ${r.desc}</p></div><div class="best">Arrive<b>${r.end}</b></div>`;
    el.onclick = () => { audio.start(); go({ apt: A, end: r.end, start: 'route', route: r, tod: r.tod, wx: r.wx, windFrom: 60, windKt: 8, mode: 'route', toApt: B }); }; routeEls.push({ el, from: r.from }); }
  { const P = getPos(); if (P) routeEls.sort((a, b) => ((b.from === P.icao) ? 1 : 0) - ((a.from === P.icao) ? 1 : 0)); } // [Era Four 1d] routes departing the jet's position list first (stable otherwise)
  for (const x of routeEls) rl.appendChild(x.el);
  // settings
  const setSeg = (id, key) => { $$(`#${id} button`).forEach(b => { b.setAttribute('aria-pressed', String(settings[key]) === b.dataset.v); b.onclick = () => { $$(`#${id} button`).forEach(x => x.setAttribute('aria-pressed', x === b)); settings[key] = b.dataset.v; store.set('settings', settings); applySettings(key); }; }); };
  setSeg('failRandSeg', 'failRand'); { const fp = $('#failPick'); fp.innerHTML = FAILS.map(f => `<option value="${f.id}">${f.label}</option>`).join(''); $('#failNow').onclick = () => { if (!W.started || W.menuMode) return toast('Start a flight first.'); const ok = fails.trigger(fp.value); toast(ok ? 'Failure triggered: ' + FAILS.find(f => f.id === fp.value).label : 'That failure is already active.'); if (W.paused && $('#pause') && !$('#pause').hidden) togglePause(); }; }
  setSeg('qSeg', 'quality'); setSeg('resSeg', 'res'); setSeg('unitSeg', 'units'); setSeg('lawSeg', 'law'); setSeg('invSeg', 'invert'); setSeg('padAssistSeg', 'padAssist'); setSeg('padInvSeg', 'padInvert');
  { const seg = $('#livSeg'); if (seg) { seg.innerHTML = ''; const cur = savedLivery();
      for (const L of LIVERIES) { const b = document.createElement('button'); b.dataset.v = L.id; b.setAttribute('aria-pressed', String(L.id === cur));
        b.innerHTML = `<span style="display:inline-block;width:22px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px;background:linear-gradient(90deg,${L.sw[0]},${L.sw[1]},${L.sw[2]})"></span>${L.name}`;
        b.onclick = () => { setPlayerLivery(L.id); toast('Livery: ' + L.name); }; seg.appendChild(b); }
      const d = $('#livDesc'), CL = LIVERIES.find(l => l.id === cur); if (d && CL) d.textContent = CL.name + ' — ' + CL.desc + ' Saved on this device.'; } }
  { const seg = $('#typeSeg'); if (seg) { seg.innerHTML = ''; const cur = TYPE.id;
      for (const T of TYPES) { const b = document.createElement('button'); b.dataset.v = T.id; b.setAttribute('aria-pressed', String(T.id === cur));
        b.textContent = T.name; b.onclick = () => setPlayerType(T.id); seg.appendChild(b); }
      const d = $('#typeDesc'); if (d) d.textContent = TYPE.name + ' — ' + TYPE.desc; } }
  renderPadMap(); { const pr = $('#padRumble'); if (pr) { pr.checked = settings.padRumble !== false; pr.onchange = () => { settings.padRumble = pr.checked; pad.cfg.rumble = settings.padRumble; store.set('settings', settings); if (pad.cfg.rumble) pad.rumble(0.4, 0.4, 200); }; } }
  for (const [id, key] of [['mouseSens', 'mouseSens'], ['vol', 'vol'], ['musicVol', 'musicVol'], ['padSens', 'padSens'], ['padDz', 'padDz']]) { const el = $('#' + id); if (!el) continue; el.value = settings[key]; el.oninput = () => { settings[key] = +el.value; store.set('settings', settings); applySettings(key); }; }
  for (const [id, key] of [['voice', 'voice'], ['hudOn', 'hud'], ['music', 'music'], ['termMusic', 'termMusic']]) { const el = $('#' + id); if (!el) continue; el.checked = settings[key]; el.onchange = () => { settings[key] = el.checked; store.set('settings', settings); applySettings(key); }; }
  const fillVoices = () => { const vs = (atc.allVoices || []).filter(v => /^(en|es|ko)/i.test(v.lang)); for (const [id, key] of [['vCtl', 'controller'], ['vPilot', 'pilot']]) { const el = $('#' + id); const cur = settings['voice_' + key] || 'auto'; el.innerHTML = `<option value="auto">Auto (most natural available)</option>` + vs.map(v => `<option value="${v.name.replace(/"/g, '&quot;')}">${v.name} · ${v.lang}</option>`).join(''); el.value = vs.some(v => v.name === cur) ? cur : 'auto'; atc.voicePref[key] = el.value; el.onchange = () => { settings['voice_' + key] = el.value; atc.voicePref[key] = el.value; store.set('settings', settings); }; } };
  fillVoices(); atc.on((a, why) => { if (why === 'voices') fillVoices(); });
  $('#vCtlTest').onclick = () => { audio.start(); atc.o = atc.o || { ctx: atcCtx, dep: World.byIcao.get('KTPA'), arr: World.byIcao.get('KMIA'), depEnd: airportGeometry(World.byIcao.get('KTPA')).ends[0] }; atc.say('TWR', { d: 'Foxheart 412, Tampa Tower, wind 210 at 8, runway 19 right, cleared for takeoff.', s: 'Foxheart four one two, Tampa Tower, wind two one zero at eight, runway one niner right, cleared for takeoff.' }); };
  $('#vPilotTest').onclick = () => { audio.start(); atc.o = atc.o || { ctx: atcCtx, dep: World.byIcao.get('KTPA'), arr: World.byIcao.get('KMIA'), depEnd: airportGeometry(World.byIcao.get('KTPA')).ends[0] }; atc.say('ME', atc.pilotTestLine(atc.dep || atc.o.dep)); };
  { const co = $('#chatterOn'); if (co) { co.checked = settings.chatter !== false; co.onchange = () => { settings.chatter = co.checked; atc.chatterOn = settings.chatter; store.set('settings', settings); }; } atc.chatterOn = settings.chatter !== false; }
  { const cv = $('#crewVoice'), cvv = $('#crewVoiceVol'); // [RAMP LIFE Phase 3] spoken-ramp toggle + volume (persisted by crewvoice.js)
    if (cv) { cv.checked = CrewVoice.config().on; cv.onchange = () => CrewVoice.setOn(cv.checked); }
    if (cvv) { cvv.value = CrewVoice.config().vol; cvv.oninput = () => CrewVoice.setVol(+cvv.value); } }
  { const rt = $('#realTime'); // [Real Time] toggle: on = player's clock, off = pick your hour
    if (rt) { rt.checked = RealTime.isOn(); rt.onchange = () => applyRealTime(rt.checked); }
    syncRealTimeUI(); }
  { const rw = $('#realWeather'); // [Real Weather] toggle: on = airport's actual sky, off = pick your sky
    if (rw) { rw.checked = RealWeather.isOn(); rw.onchange = () => applyRealWeather(rw.checked); }
    syncRealWeatherUI(); }
  $('#clearLog').onclick = () => { if ($('#clearLog').dataset.armed) { store.set('log', []); store.set('best', {}); renderLog(); $('#clearLog').textContent = 'Clear logbook'; delete $('#clearLog').dataset.armed; } else { $('#clearLog').dataset.armed = 1; $('#clearLog').textContent = 'Click again to clear'; } };
  const keysHtml = KEYS.map(([k, d]) => `<div><span>${d}</span><span>${k.split(' ').map(x => `<kbd>${x}</kbd>`).join(' ')}</span></div>`).join('');
  $('#keysA').innerHTML = keysHtml; $('#keysB').innerHTML = keysHtml;
  $('#resume').onclick = togglePause; $('#restart').onclick = () => { $('#pause').hidden = true; W.paused = false; startFlight(W.cfg); }; $('#toMenu').onclick = toMenu;
  // [Free Flight upgrade] sandbox controls in the pause menu (panel itself is Free-Flight-only, see ffSync)
  { const t = $('#ffTod'); if (t) t.oninput = () => { if (W.realTime || RealTime.isOn()) applyRealTime(false); setTimeOfDay(+t.value); $('#ffTodv').textContent = fmtTime(+t.value); }; } // [Real Time] picking an hour in the sandbox is the player choosing manual time
  $$('#ffWx button').forEach(b => b.onclick = () => { if (W.realWx || RealWeather.isOn()) applyRealWeather(false); setWeather(b.dataset.v, W.windFrom, W.windKt, W.gust > 0); $$('#ffWx button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); canvas.focus(); });
  $$('#ffJump button').forEach(b => b.onclick = () => { $('#pause').hidden = true; W.paused = false; startFlight({ ...W.cfg, start: b.dataset.v, tod: W.realTime ? undefined : W.tod, wx: W.wx, windFrom: W.windFrom, windKt: W.windKt }); });
  // [Era Four 1e · the Quiet Rule] the per-flight radio-quiet toggle, created from
  // JS like 1d's fly-bar button so index.html stays untouched. When set, NO offer
  // fires this flight and nothing is recorded anywhere — peace is a setting the
  // captain owns. It resets with every flight (startFlight clears W.offersQuiet).
  { const qp = document.createElement('div'); qp.id = 'quietPanel'; qp.innerHTML = '<span class="eyebrow">Radio · the Quiet Rule</span><div class="field"><span class="lab">Sky offers this flight — at most one, in cruise only</span><div class="seg" id="quietSeg"><button data-v="on">Offers on</button><button data-v="off">Radio quiet</button></div></div>';
    const dlg = document.querySelector('#pause .dialog'), ffEl = $('#ffPanel'); if (dlg) { if (ffEl) dlg.insertBefore(qp, ffEl); else dlg.appendChild(qp); }
    const syncQ = () => $$('#quietSeg button').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.v === 'off') === !!W.offersQuiet))); qp._sync = syncQ; syncQ();
    $$('#quietSeg button').forEach(b => b.onclick = () => { W.offersQuiet = b.dataset.v === 'off'; syncQ(); toast(W.offersQuiet ? 'Radio quiet — the sky will hold its peace this flight.' : 'Offers on — the sky may speak once, in cruise.'); canvas.focus(); }); }
  $('#pHelp').onclick = () => { $('#help').hidden = false; }; $('#helpClose').onclick = () => { $('#help').hidden = true; };
  $('#pSet').onclick = () => { $('#pause').hidden = true; W.paused = false; toMenu(); $('#nav button[data-sec=settings]').click(); };
  bindFCU();
  $('#engStartBtn').onclick = () => { startEngines(); canvas.focus(); };
  $('#radioBtn').onclick = () => { toggleRadio(); canvas.focus(); }; $('#svcBtn').onclick = () => { toggleSvc(); canvas.focus(); }; $('#pSvc').onclick = () => toggleSvc(true); $('#paBtn').onclick = () => { togglePA(); canvas.focus(); }; $('#rClose').onclick = () => toggleRadio(false);
  $('#divertBtn').onclick = () => { audio.start(); if (atc.divertApt) atc.choose('canceldiv'); else atc.choose('divert'); canvas.focus(); };
  { const ra = $('#rAuto'); if (ra) ra.onchange = () => { atc.auto = ra.checked; settings.atcAuto = atc.auto; store.set('settings', settings); }; const rs = $('#rSpeak'); if (rs) rs.onchange = () => { atc.speakMe = rs.checked; }; }
  $$('#pLights button').forEach(b => b.onclick = () => { settings.cabinLights = b.dataset.c; store.set('settings', settings); syncLightsUI(); toast('Cabin lights: ' + b.textContent.replace('Lights: ', '')); }); syncLightsUI();
  $('#pMusic').onclick = () => { settings.music = settings.music === false; store.set('settings', settings); applySettings('music'); toast('Boarding music ' + (settings.music ? 'on' : 'off')); };
  $('#pMusicVol').oninput = () => { settings.musicVol = +$('#pMusicVol').value; store.set('settings', settings); applySettings('musicVol'); }; syncMusicUI();
  selectAirport(World.byIcao.get('KTPA'), true);
  applyPositionToMenu(); // [Era Four 1d] …unless the jet is somewhere else: then the menu opens where she sits (KTPA stays the fallback on any problem)
}
function syncMusicUI() { const b = $('#pMusic'), r = $('#pMusicVol'); if (b) b.setAttribute('aria-pressed', String(settings.music !== false)); if (r) r.value = settings.musicVol; for (const [id, k] of [['music', 'music'], ['termMusic', 'termMusic']]) { const el = $('#' + id); if (el) el.checked = settings[k] !== false; } const mv = $('#musicVol'); if (mv) mv.value = settings.musicVol; }
function applySettings(key) {
  if (key === 'failRand') fails.random = settings.failRand || 'off';
  if (key === 'padSens') pad.cfg.sens = settings.padSens; if (key === 'padDz') pad.cfg.dz = settings.padDz;
  if (key === 'vol') audio.setVolume(settings.vol); if (key === 'voice') audio.voice = settings.voice; if (key === 'law') fdm.law = settings.law;
  if (key === 'res') applyRes();
  if (key === 'music' || key === 'musicVol' || key === 'termMusic') { music.on = settings.music !== false; music.vol = +settings.musicVol; music.term = settings.termMusic !== false; syncMusicUI(); }
  if (key === 'quality') { toast('Graphics quality applies on reload'); location.hash = ''; setTimeout(() => location.reload(), 600); }
}
function autoDest(A) { return World.byIcao.get(DEST_DEFAULT[A.icao]) || nearestAirports(A.lat, A.lon, 900000, 6).find(x => x !== A && x.large) || null; }
function destInfo() { const el = $('#destInfo'); if (!el) return; const A = sel.apt; if (!A) { el.textContent = ''; return; } const D = sel.dest && sel.dest !== A ? sel.dest : autoDest(A);
  el.textContent = D ? (sel.dest && sel.dest !== A ? 'Flight plan ' : 'Automatic ') + A.icao + ' → ' + D.icao + ' · ' + Math.round(haversine(A.lat, A.lon, D.lat, D.lon) / 1852) + ' nm' : ''; flySum(); }
// [Menu redesign] the dispatch summary over the Fly button, live from the same
// state destInfo() reads (sel.apt / sel.end / sel.dest or the automatic pick).
// The ETE is a planning estimate — 18 min of climb/descent allowance plus the
// great-circle distance at a 450 kt cruise; the in-flight ETE stays NavPlan's.
function flySum() { const el = $('#flysum'); if (!el) return; const A = sel.apt; if (!A) { el.textContent = ''; return; }
  const D = sel.dest && sel.dest !== A ? sel.dest : autoDest(A);
  const head = `FLY — <b>${A.icao}${sel.end ? ' ' + sel.end : ''}${D ? ' → ' + D.icao : ''}</b>`;
  // [Era Four 1d] the summary names where the aeroplane actually is, factually:
  // here (with how long she has sat, capped at 7 days) or at another field.
  const P = getPos(); let posTxt = '';
  if (P) { if (P.icao === A.icao) { const d = posDays(P); posTxt = ' · your aircraft is here' + (d > 0 ? ` · sat here ${d} day${d === 1 ? '' : 's'}` : ''); } else posTxt = ` · your aircraft is at ${P.icao}${P.apt.city ? ' — ' + P.apt.city : ''}`; }
  if (!D) { el.innerHTML = head + posTxt; updatePosBtn(); return; }
  const nm = Math.round(haversine(A.lat, A.lon, D.lat, D.lon) / 1852);
  el.innerHTML = `${head} · ${nm} NM · ${fmtEte(Math.round(18 + nm / 450 * 60))}${posTxt}`;
  const fb = $('#fly'); if (fb && fb.lastChild && fb.lastChild.nodeType === 3) fb.lastChild.textContent = ` FLY — ${A.icao} → ${D.icao}`;
  updatePosBtn();
}
function selectAirport(A, quiet) {
  if (!A) return; sel.apt = A; const g = airportGeometry(A); destInfo();
  $$('#cards .card').forEach(c => c.setAttribute('aria-pressed', c.querySelector('.code span').textContent === A.icao));
  $('#setupWrap').hidden = false; $('#freeTitle').textContent = (A.iata ? A.iata + ' · ' : '') + A.name;
  const ends = g.ends.filter(e => e.ident); sel.end = (ends.find(e => e.length > 2000) || ends[0])?.ident;
  const list = $('#rwlist'); list.innerHTML = '';
  for (const E of ends) { const f = ilsFreq(A, E); const b = document.createElement('button'); b.setAttribute('aria-pressed', E.ident === sel.end);
    b.innerHTML = `<b>${E.ident}</b><small>${Math.round(E.hdg)}°T · ${Math.round(E.length / FT).toLocaleString()} ft</small><small class="ils">ILS ${f.mhz.toFixed(2)}${f.real ? '' : '*'}</small>${E.derived ? '<small style="color:var(--amber)">derived position</small>' : ''}`;
    b.onclick = () => { sel.end = E.ident; $$('#rwlist button').forEach(x => x.setAttribute('aria-pressed', x === b)); drawDiagram($('#diag'), A, sel.end); flySum(); }; list.appendChild(b); }
  drawDiagram($('#diag'), A, sel.end);
  const st = sunTimes(A, TODAY);
  $('#aptkv').innerHTML = `<dt>ICAO / IATA</dt><dd>${A.icao} / ${A.iata || '—'}</dd><dt>Location</dt><dd>${A.city ? A.city + ', ' : ''}${A.country} · ${A.lat.toFixed(4)}, ${A.lon.toFixed(4)}</dd><dt>Elevation</dt><dd>${Math.round(g.elevFt)} ft (mean of runway ends)</dd>
    <dt>Frequencies</dt><dd>${['T', 'G', 'A', 'P'].filter(k => A.freq[k]).map(k => ({ T: 'TWR', G: 'GND', A: 'ATIS', P: 'APP' })[k] + ' ' + A.freq[k].toFixed(2)).join(' · ') || '—'}</dd><dt>Sun (27 Oct)</dt><dd>rise ${st.rise != null ? fmtTime(st.rise) : '—'} · set ${st.set != null ? fmtTime(st.set) : '—'} (UTC${st.tz >= 0 ? '+' : ''}${st.tz})</dd>`;
  $('#aptnote').innerHTML = (A.featured ? FEATURED_INFO[A.icao] + ' ' : '') + `Runway thresholds, headings, widths and displaced thresholds come from OurAirports. ${A.featured ? 'Coastline, hills, city and terminal positions are hand-made approximations.' : 'Terrain, town and terminal are generic approximations.'} ILS frequencies marked * are simulated.`;
  const chips = $('#sunchips'); chips.innerHTML = '';
  const add = (label, m) => { if (m == null) return; const c = document.createElement('button'); c.className = 'chip'; c.textContent = label + ' ' + fmtTime(m); c.onclick = () => { if (RealTime.isOn()) return; $('#tod').value = Math.round(m / 5) * 5; $('#tod').oninput(); }; chips.appendChild(c); };
  add('Sunrise', st.rise); add('Morning', st.rise != null ? st.rise + 150 : 540); add('Noon', 750); add('Golden hour', st.set != null ? st.set - 40 : 1080); add('Dusk', st.set != null ? st.set + 18 : 1150); add('Night', 1290);
  if (RealTime.isOn()) syncRealTimeUI(); else { $('#tod').value = Math.round(((st.set ?? 1120) - 40) / 5) * 5; $('#tod').oninput(); } // [Real Time] real clock wins over the golden-hour default
  const idnH = identityFor(A); $('#menu').style.setProperty('--acc', idnH.stripe2 || (idnH.hall && idnH.hall.signFg) || '#f29a4c');
  const hI = $('#heroIata'); if (hI) { hI.textContent = A.iata || A.icao; $('#heroName').textContent = A.name; $('#heroSub').textContent = (A.city ? A.city + ' · ' : '') + A.country + ' · ' + A.icao; $('#heroChips').innerHTML = '<span>' + g.runways.length + ' runways</span><span>' + Math.round(g.elevFt).toLocaleString() + ' ft elevation</span><span>sunset ' + (st.set != null ? fmtTime(st.set) : '—') + '</span><span>' + (FEATURED_INFO[A.icao] ? 'hand-made surroundings' : 'world-data surroundings') + '</span>'; }
  if (!quiet) { $('#results').hidden = true; $('#q').value = ''; $('#setupWrap').scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  flySum();
}
function renderLog() {
  const log = store.get('log', []); const body = $('#logBody');
  const letters = Stories.lettersHtml(); // [Stories era] the Letters section lives under the flights table
  const charterBook = Charter.charterBookHtml(); // [Private charter] and the Charter Book under that (its own storage — Clear logbook never touches it, like the Letters)
  // [Era Four 1c] the Fields record: every field ever touched down at, stamped
  // on first visit. Factual rows only; featured fields carry their ✦ and the
  // plain words "featured field" — no authored prose is invented for a field.
  const fieldsMap = store.get('fields', {}); const fieldKeys = Object.keys(fieldsMap).sort();
  const fieldsHtml = fieldKeys.length ? `<div style="margin-top:18px"><h3 style="margin:0 0 6px">Fields</h3><div style="overflow-x:auto"><table class="log"><thead><tr><th>Field</th><th>City</th><th>First visited</th><th></th></tr></thead><tbody>${fieldKeys.map(k => { const f = fieldsMap[k]; return `<tr><td>${k}</td><td>${f.city || f.name || ''}</td><td>${f.d}</td><td>${f.featured ? '✦ featured field' : ''}</td></tr>`; }).join('')}</tbody></table></div></div>` : '<div style="margin-top:18px;color:var(--mute)">Fields — land somewhere new and it will be stamped here.</div>';
  // [Era Four 1d] the positioning courtesy's single quiet lines — one per
  // repositioning, muted, factual, never scored or judged.
  const poslog = store.get('poslog', []);
  const posHtml = poslog.length ? `<div style="margin-top:14px">${poslog.map(p => `<div style="color:var(--mute)">Positioned ${p.from} → ${p.to} · ${p.date}</div>`).join('')}</div>` : '';
  if (!log.length && !letters && !charterBook && !poslog.length) { body.innerHTML = '<div class="empty">No flights logged yet. Land anywhere and your touchdown is scored and saved here.</div>' + fieldsHtml; return; }
  body.innerHTML = (!log.length ? '<div class="empty">No flights logged yet. Land anywhere and your touchdown is scored and saved here.</div>' : '') + (log.length ? `<div style="overflow-x:auto"><table class="log"><thead><tr><th>Date</th><th>Mode</th><th>Airport</th><th>Rwy</th><th>Rate</th><th>Score</th><th>Grade</th><th>Wx · time</th></tr></thead><tbody>${log.map(l => `<tr><td>${l.date}</td><td>${l.mode}</td><td>${l.apt}</td><td>${l.rwy}</td><td>${l.fpm} fpm</td><td>${l.score}</td><td class="grade" style="color:${l.score >= 82 ? 'var(--green)' : l.score >= 55 ? 'var(--amber)' : 'var(--red)'}">${l.grade}</td><td>${l.wx} · ${l.tod}</td></tr>${l.planned ? (l.unplanned ? `<tr class="amendrow"><td colspan="8" style="color:var(--mute)">Planned ${l.planned} · Flown ${l.flown} · arrived as flown</td></tr>` : `<tr class="amendrow"><td colspan="8" style="color:var(--mute)">Planned ${l.planned} · Flown ${l.flown} · amended in the air (${(l.amends || []).join(', ')})${l.trustAmend ? ' · Trust: amended in the air, arrived as amended' : ''}</td></tr>`) : ''}`).join('')}</tbody></table></div>` : '') + letters + charterBook + fieldsHtml + posHtml;
}
async function go(cfg) {
  $('#menu').hidden = true; $('#flight').hidden = false; W.menuMode = false; W.paused = false;
  if (cfg.mode === 'route') { cfg.route.toApt = cfg.toApt; }
  await startFlight(cfg); canvas.focus();
}
async function startMenuScene() {
  // [Era Four 1d] the menu scene follows the jet when it can: the position
  // airport on its longest runway end. KTPA/'19L' remains the fallback for a
  // missing position or any failure in resolving the field.
  const P = getPos(); const A = (P && P.apt) || World.byIcao.get('KTPA'); W.menuMode = true;
  let end = '19L';
  if (A.icao !== 'KTPA') { try { const E0 = airportGeometry(A).ends.filter(e => e.ident).sort((a, b) => b.length - a.length)[0]; if (E0) end = E0.ident; } catch (e) { } }
  await startFlight({ apt: A, end, start: 'runway', tod: RealTime.isOn() ? undefined : 1075, wx: RealWeather.isOn() ? undefined : 'scattered', windFrom: 200, windKt: 6, menu: true }); // [Real Time] the menu backdrop keeps the player's hour too; [Real Weather] and the airport's actual sky
  W.menuMode = true; setView('orbit'); orbit.yaw = 205; orbit.pitch = 9; orbit.dist = 58;
  $('#menu').hidden = false; $('#flight').hidden = true;
}

const CHALLENGES = [
  { id: 'v1fail', title: 'Engine failure at V1', icao: 'KTPA', end: '19R', tod: 840, wx: 'scattered', windFrom: 200, windKt: 8, start: 'runway', fail: 'v1' },
  { id: 'gearup', title: 'Gear won’t come down', icao: 'KMIA', end: '09', tod: 1000, wx: 'clear', windFrom: 100, windKt: 7, start: 'final', fail: 'gear', finalNm: 14 },
  { id: 'tpa19r', title: 'Tampa golden hour', icao: 'KTPA', end: '19R', tod: 1080, wx: 'scattered', windFrom: 210, windKt: 8 },
  { id: 'lax25l', title: 'LAX night arrival', icao: 'KLAX', end: '25L', tod: 1290, wx: 'clear', windFrom: 250, windKt: 10 },
  { id: 'icn33l', title: 'Incheon crosswind', icao: 'RKSI', end: '33L', tod: 900, wx: 'rain', windFrom: 280, windKt: 18, gusts: true },
  { id: 'mia09', title: 'Miami squall', icao: 'KMIA', end: '09', tod: 960, wx: 'rain', windFrom: 120, windKt: 14, gusts: true },
  { id: 'pty03r', title: 'Tocumen tropical', icao: 'MPTO', end: '03R', tod: 1050, wx: 'overcast', windFrom: 10, windKt: 8 },
  { id: 'jfk31l', title: 'JFK morning fog', icao: 'KJFK', end: '31L', tod: 450, wx: 'fog', windFrom: 300, windKt: 4 },
  { id: 'sfo28r', title: 'SFO over the bay', icao: 'KSFO', end: '28R', tod: 1000, wx: 'clear', windFrom: 290, windKt: 16 },
  { id: 'lhr27l', title: 'Heathrow blustery', icao: 'EGLL', end: '27L', tod: 690, wx: 'overcast', windFrom: 240, windKt: 22, gusts: true },
  { id: 'hnd34r', title: 'Haneda with Fuji', icao: 'RJTT', end: '34R', tod: 420, wx: 'clear', windFrom: 330, windKt: 7 },
  { id: 'dxb30l', title: 'Dubai at dusk', icao: 'OMDB', end: '30L', tod: 1080, wx: 'clear', windFrom: 300, windKt: 9 },
  { id: 'sin20c', title: 'Changi shower', icao: 'WSSS', end: '20C', tod: 1140, wx: 'rain', windFrom: 200, windKt: 10 },
];
const ROUTES = [
  { title: 'Gulf Coast hop', from: 'KTPA', to: 'KMIA', end: '09', alt: 9000, spd: 260, tod: 1020, wx: 'scattered', desc: 'down the Gulf coast, across the Everglades',
    start: { lat: 27.86, lon: -82.56, hdg: 190, alt: 4000 }, wps: [[27.70, -82.62, 'TBAY'], [27.33, -82.58, 'SRQ'], [26.65, -82.05, 'FMY'], [26.05, -81.30, 'EVGL'], [25.86, -80.62, 'DADE'], [25.784, -80.505, 'MIA09']] },
  { title: 'Seoul shuttle', from: 'RKSI', to: 'RKSS', end: '14R', alt: 4000, spd: 230, tod: 1050, wx: 'clear', desc: 'over the Han River estuary',
    start: { lat: 37.50, lon: 126.43, hdg: 340, alt: 3000 }, wps: [[37.60, 126.47, 'GANG'], [37.70, 126.60, 'HANR'], [37.665, 126.663, 'GMP14R']] },
  { title: 'California coast', from: 'KLAX', to: 'KSFO', end: '28R', alt: 11000, spd: 280, tod: 1000, wx: 'clear', desc: 'Malibu, Santa Barbara, Big Sur',
    start: { lat: 33.96, lon: -118.55, hdg: 280, alt: 5000 }, wps: [[34.02, -118.85, 'MALIB'], [34.38, -119.75, 'SBA'], [35.35, -120.90, 'MORRO'], [36.30, -121.90, 'BIGSUR'], [36.95, -122.05, 'SNTCZ'], [37.40, -122.05, 'SJC'], [37.563, -122.16, 'SFO28R']] },
  { title: 'Panamá skyline & canal', from: 'MPTO', to: 'MPTO', end: '03R', alt: 3500, spd: 220, tod: 1050, wx: 'scattered', desc: 'Punta Paitilla, Casco Viejo, Miraflores locks',
    start: { lat: 9.03, lon: -79.43, hdg: 250, alt: 2500 }, wps: [[8.985, -79.50, 'PAITL'], [8.952, -79.535, 'CASCO'], [8.94, -79.565, 'PUENTE'], [9.015, -79.595, 'MIRAF'], [9.07, -79.66, 'CUT'], [9.10, -79.52, 'NORTH'], [8.98, -79.47, 'BAY'], [8.93, -79.475, 'PTY03R']] },
];
const KEYS = [['W S / ↑ ↓', 'Pitch (↑ nose down)'], ['A D / ← →', 'Roll'], ['Q E', 'Rudder / nose-wheel steering'], ['Shift / PgUp / =', 'Thrust up'], ['X / PgDn / −', 'Thrust down'], ['Shift T', 'TOGA thrust'],
  ['Start engines', 'Button at the top while parked (automatic start); or do it yourself on the overhead and pedestal'],
  ['T', 'Radio (ATC): while open, 1–6 pick a call, Esc closes'], ['Y', 'Cabin PA: while open, 1–9 announce, 0 seat belt sign, Esc closes'], ['K / Enter', 'Pushback / park at gate'], ['I / GND', 'Ground services at the gate: call or dismiss fuel, catering, baggage, water, toilets, cleaning, power (also in the PA panel)'], ['J', 'Next step: checklists, ECAM actions after a failure, ATC calls (same as A on a controller)'], ['Shift Enter', 'Auto-taxi along the magenta route'],
  ['F / V', 'Flaps extend / retract'], ['G', 'Landing gear'], ['B', 'Wheel brakes (hold)'], ['Space', 'Parking brake'], ['R', 'Reversers (on ground)'], ['/', 'Speed brake'], ['[ ]', 'Pitch trim (direct law)'],
  ['Z', 'Autopilot on / off'], ['Shift Z', 'Autothrust on / off'], ['O', 'Arm ILS approach (LOC + G/S)'], ['L', 'Landing lights'], ['C / 1–7', 'Camera: deck, chase, orbit, tower, runway, fly-by, cabin'], ['8 / 9 / 0', 'Flight deck only: look at pedestal / overhead / side window (again: ahead)'], ['Mouse on the deck', 'Hover a switch for its name, click to operate, scroll on knobs'],
  ['FCU strip (top centre)', 'Scroll = adjust · drag up/down = turn the knob · click a value, type a number, Enter = set it (Esc cancels)'],
  ['Ctrl ← → / ↑ ↓', 'FCU heading −/+ · altitude +/− (hold Shift for ×10 steps)'],
  ['Alt ← → / ↑ ↓', 'FCU speed −/+ · V/S +/− (hold Shift for ×5 steps)'],
  ['U / DIVERT button', 'Divert to the nearest suitable airport: ATC clears you there and the navigation map lights the target amber (the same DIVERT option appears in the radio list). Press again to cancel the diversion and continue to your planned destination. In a declared emergency the divert to the nearest suitable field happens automatically'],
  ['Mouse drag', 'Look / orbit camera'], ['Wheel', 'Zoom'], ['M', 'Mouse yoke'], ['N', 'Navigation display overlay — route map with distance and ETA to destination (the bottom-left strip always shows the flight progress)'], ['H', 'Outside views: clean HUD ↔ full HUD + PFD'], ['. ,', 'Time acceleration'], ['P / Esc', 'Pause / menu'], ['?', 'This help'],
  ['On foot', 'WASD walk, Shift run, mouse look / orbit, wheel zoom, V third / first person, E interact, J skip ahead, Y PA'],
  ['Xbox controller', 'Left stick flies (Easy assist: let go and it levels) and steers on the ground; right stick looks, R3 recentres; RT / LT thrust (LT on the landing roll: reverse); A next step (shown on screen); B brakes (hold); X ATC menu; Y PA menu; LB / RB flaps up / down; hold LB + A gear, + X autopilot, + B spoilers, + Y lights; D-pad views; View camera, hold View for help; Menu pause'],
  ['Controller in menus', 'D-pad or left stick moves, A selects, B backs out'], ['Controller on foot', 'Left stick walks, right stick looks / orbits, RT run, A interact, Y skip ahead, X cabin PA, View or R3 third / first person']];

// ---------------------------------------------------------------- test hooks
window.__sim = {
  ready: false, errors, world: World, W, fdm, settings, nav,
  state() { const e = fdm.euler(); return { view: W.view, mode: W.mode, apt: W.apt?.icao, end: W.end?.ident, x: fdm.pos.x, y: fdm.pos.y, z: fdm.pos.z, altFt: fdm.pos.y / FT, raFt: fdm.ra / FT, ias: fdm.ias, gs: Math.hypot(fdm.vel.x, fdm.vel.z) / KT, vsFpm: fdm.vel.y / FT * 60, ...e, onGround: fdm.onGround, gearDown: fdm.gearDown, gearPos: fdm.gearPos, flaps: fdm.flapIdx, flapPos: fdm.flapPos, tl: fdm.tl, n1: fdm.n1.slice(), ap: { on: fdm.ap.on, athr: fdm.ap.athr, lat: fdm.ap.lat, vert: fdm.ap.vert, spd: fdm.ap.spd }, crashed: fdm.crashed, td: fdm.td && { vs: fdm.td.vs, ias: fdm.td.ias }, score: lastScore, simTime: W.simTime, tod: W.tod, wx: W.wx, sunElev: sky.sunElev, fps, renderScale, built: W.built.map(b => b.icao + (b.full ? '*' : '')), cityCount: city.count || 0, lightsCount: W.primary?.b.lightsCount, alpha: fdm.alpha * R2D, stall: fdm.stall, parkBrake: fdm.parkBrake }; },
  search: q => search(q).map(a => ({ icao: a.icao, iata: a.iata, name: a.name, runways: a.runways.length })),
  async start(cfg) { const A = cfg.icao ? World.byIcao.get(cfg.icao) : nearestAnywhere(cfg.lat, cfg.lon); $('#menu').hidden = true; $('#flight').hidden = false; W.menuMode = false; W.paused = false; if (cfg.route) { const r = ROUTES.find(r => r.title === cfg.route); r.toApt = World.byIcao.get(r.to); cfg = { ...cfg, route: r, toApt: r.toApt, start: 'route', mode: 'route', end: r.end }; } await startFlight({ ...cfg, apt: A }); return this.state(); },
  advance(sec, input) { testInput = input || null; const n = Math.round(sec / (1 / 60)); for (let i = 0; i < n; i++) { padTick++; padPoll(1 / 60); padUI(1 / 60); if (!W.menuMode) pollInput(1 / 60); simulate(1 / 60); } testInput = null; return this.state(); },
  set(o) { if (o.tl != null) fdm.tl = o.tl; if (o.parkBrake != null) fdm.parkBrake = o.parkBrake; if (o.flaps != null) fdm.setFlaps(o.flaps); if (o.gear != null) fdm.setGear(o.gear); if (o.ap != null) { if (o.ap !== fdm.ap.on) toggleAP(); } if (o.athr != null) fdm.ap.athr = o.athr; if (o.spd != null) fdm.ap.spd = o.spd; if (o.alt != null) fdm.ap.alt = o.alt; if (o.hdg != null) fdm.ap.hdg = o.hdg; return this.state(); },
  key(code, shift) { dispatchEvent(new KeyboardEvent('keydown', { code, key: code, shiftKey: !!shift })); dispatchEvent(new KeyboardEvent('keyup', { code, key: code })); },
  view(v) { setView(v); renderFrame(0.016); return W.view; },
  time(m) { setTimeOfDay(m); }, weather(k) { setWeather(k); },
  ff() { const p = $('#ffPanel'); return { mode: W.mode, panel: !!p && !p.hidden, pauseOpen: !$('#pause').hidden, tod: W.tod, wx: W.wx, wet: W.wet.value, signedIn: W.signedIn, stand: W.stand ? W.stand.gateName : null }; }, // [Free Flight upgrade]
  pauseToggle() { togglePause(); return !$('#pause').hidden; },
  render(n = 1) { for (let i = 0; i < n; i++) renderFrame(1 / 30); return true; },
  runwayCheck(icao, ident) { const A = World.byIcao.get(icao); const g = airportGeometry(A); const E = g.ends.find(e => e.ident === ident); return { csv: E.hdgCsv, geo: E.hdg, derived: E.derived, len: E.length / FT }; },
  menu() { toMenu(); }, pause(p) { W.paused = p; }, setRes(v) { settings.res = String(v); applyRes(); }, orbitSet(y, p, d) { orbit.yaw = y; orbit.pitch = p; orbit.dist = d; }, chaseSet(y, p, d) { chase.yaw = y; chase.pitch = p; chase.dist = d; chasePos = null; }, lookSet(y, p, f) { look.yaw = y; look.pitch = p; look.fov = f; },
  score: () => lastScore, music, audio, musicWant: () => musicWant(), displays, terrain, city, sky, atc, foot,
  livery: () => (aircraft.userData.parts && aircraft.userData.parts.livery) || savedLivery(), setLivery: (id) => setPlayerLivery(id),
  type: () => TYPE.id, types: () => TYPES.map(t => ({ id: t.id, name: t.name, seats: t.cabin.seatXs.length * t.cabin.rows, pax: t.cabin.pax })), setType: (id) => setPlayerType(id),
  stories: () => Stories.state(),
  charter: () => Charter.state(), // [Private charter] armed contract, meeting state, notes + rotation
  crewTalk: () => CrewTalk.state(), // [Crew conversations] roster positions/phases, open card, interphone beats
  walkaround: () => Walkaround.state(), // [Walk-around preflight] route, gate, open card
  stairsbus: () => StairsBus.state(), // [Stairs + bus] bus/stairs/walker state for tests
  stand7: () => stand7.state(), // [Home Field 1a] the conducted ramp sequence at KTPA Stand 7
  signature: () => sig.state(), // [Home Field 1b] the load sheet: units, needle, signature, Trust stamps, FDM binding
  amend: () => ({ amendApt: atc.amendApt?.icao || null, amendedFrom: atc.amendedFrom?.icao || null, pick: atc.amendPick ? atc.amendPick.map(x => x.apt.icao) : null, offerState: atc.offerState, offerApt: atc.offerApt?.icao || null, offerKind: atc.offerKind || null, offersQuiet: !!W.offersQuiet, ghost: nav.ghost?.icao || null, record: W.amend ? { filed: W.amend.filed.icao, list: W.amend.list.map(a => ({ ...a })) } : null }), // [Era Four 1a] amend state + offer state + the planned-vs-flown record, for the harness
  arrive: () => ({ unplanned: W.unplanned ? { ...W.unplanned } : null, arrivalApt: W.arrivalApt?.icao || null, fields: store.get('fields', {}), parkedAt: W.parkedAt ? (W.parkedAt.gateName || null) : null, synthStand: !!W._synthStand, primaryCls: W.primary?.b?.ground?.cls || null }), // [Era Four 1c] unplanned-arrival record, Fields stamps and parking state, for the harness
  persist: () => ({ pos: store.get('pos', null), poslog: store.get('poslog', []), sel: sel.apt ? sel.apt.icao : null, selEnd: sel.end, flysum: ($('#flysum') && $('#flysum').textContent) || '', posBtn: $('#posBtn') ? { hidden: $('#posBtn').hidden, text: $('#posBtn').textContent } : null, wx: sel.wx || 'clear', chtrFirst: ($('#chtrList .item') && $('#chtrList .item').dataset.contract) || null, chtrNote: ($('#chtrPosNote') && $('#chtrPosNote').textContent) || null, rtFirst: ($('#rtList .item h3') && $('#rtList .item h3').textContent) || null, stand: W.stand ? W.stand.gateName : null }), // [Era Four 1d] saved position, courtesy log, menu selection + flybar state, for the harness
  damage: () => (W.damage ? { ...W.damage, trucks: rescue.trucks.map(t => ({ parked: t.parked, d: Math.round(t.obj.position.distanceTo(fdm.pos)) })), fireSys: [sys.fire[0].on, sys.fire[1].on], evac: !!W.evac, tripDone: W.tripDone, resultHidden: $('#result').hidden, crashed: fdm.crashed, gearDamage: fdm.gearDamage } : null), // [Hard landings] damage tier, responder staging, fire state and the no-popup verdict, for the harness
  hardLand(fpm) { // [Hard landings] harness driver: arm the NEXT touchdown's sink rate is NOT faked here — this only reports the tier a given fpm would earn; the checks fly/craft real touchdowns through fdm.td
    return hardTierFor(fpm); },
  citywalk: () => CityWalk.state(), // [Walkable cities] district, shuttle stops, street life
  taxiLineVis: () => !!(taxiLine && taxiLine.visible), // [Playtest fixes Nov 14] test hook: is the magenta taxi route line rendering?
  footState() { return { onFoot: W.onFoot, tag: W.onFoot ? foot.zoneTag() : '', prompt: foot.prompt, boarding: !!foot.boarding, boarded: !!foot.boardingDone, pos: foot.pos.toArray().map(v => +v.toFixed(2)) }; },
  footWalk(which, sec = 90) { foot.autoWalk(which === 'out' ? foot.routeOut : foot.routeToCockpit); const n = Math.round(sec * 30); let i = 0; for (; i < n && foot.auto; i++) foot.update(1 / 30, { fwd: 0, side: 0, dyaw: 0, dpitch: 0 }, sky.exposure); return { steps: i, done: !foot.auto, tag: foot.zoneTag(), distSeat: +foot.pos.distanceTo(foot.seat).toFixed(2) }; },
  footStep(sec) { for (let i = 0; i < sec * 30; i++) foot.update(1 / 30, { fwd: 0, side: 0, dyaw: 0, dpitch: 0 }, sky.exposure); },
  footLookAt(yaw, pitch) { foot.yaw = yaw; foot.pitch = pitch; foot.update(0.001, { fwd: 0, side: 0, dyaw: 0, dpitch: 0 }, sky.exposure); },
  interact() { footInteract(); return this.footState(); },
  cabinRun(sec) { for (let i = 0; i < Math.round(sec * 30); i++) { simulate(1 / 30); aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(); cabinStep(1 / 30); } return this.cabCrew(); },
  cabCrew() { const c = cabinObj(); return { phase: W.cabPhase, crew: c?.crowd.crewState?.() || null }; }, mealService: () => mealService(),
  briefState() { return W.brief ? { st: W.brief.st, beat: W.brief.beat } : null; }, svcPlan: () => svcPlanFor(), cabScreen(m) { const c = cabinObj(); if (c && m) c.setScreen?.(m); return !!c?.setScreen; },
  foGesture(n) { _foT.last = -9; foGesture(n); return !!fo; }, foInfo() { return fo ? { visible: fo.object3d.visible, g: fo.person._g ? fo.person._g.name : null, mode: fo.person.mode } : null; },
  streamInfo() { const ll = W.geo.toLatLon(fdm.pos.x, fdm.pos.z), g = ground(fdm.pos.x, fdm.pos.z); return { lat: +ll.lat.toFixed(3), lon: +ll.lon.toFixed(3), altFt: Math.round(fdm.pos.y / FT), gnd: Math.round(g.h), water: !!g.water, origin: W.originLL, shifts: STREAM.shifts, loads: STREAM.loads, drops: STREAM.drops, buildMaxMs: Math.round(STREAM.ms), shiftMaxMs: Math.round(STREAM.shiftMs || 0),
    built: W.built.map(b => b.icao + (b.full ? '*' : '')), primary: W.primary?.icao || null, dest: W.dest?.icao, dct: !!W.dct, ap: fdm.ap.on ? fdm.ap.lat + '/' + fdm.ap.vert : 'off', ias: Math.round(fdm.ias), accel: W.timeAccel, city: city.count || 0, cityJob: !!city.job, ils: W.ils ? W.ils.apt.icao + ' ' + W.ils.end.ident : null, phase: atc.phase, clim: terrain.climate, desc: W.descending }; },
  directTo(icao) { return directTo(icao ? World.byIcao.get(icao) : null); }, accel(v) { W.timeAccel = v; return W.timeAccel; },
  planetAt(lat, lon) { return terrain.planet ? terrain.planet.sample(lat, lon).map(v => +v.toFixed(3)) : null; },
  hoodStats() { return { hood: hood.stats(), roads: roads.stats(), city: city.count, cityCalls: city.group.children.length }; }, hood, roads,
  footCam(m) { if (m) foot.setCamMode(m); return { mode: foot.camMode, dist: foot.camDist, boom: +foot.camE.toFixed(2), fpK: +foot.fpK.toFixed(2), avatar: foot.avRoot.visible, grid: !!foot.grid, bodyYaw: +foot.bodyYaw.toFixed(2), anim: foot.av ? foot.av.p[0].mode : null }; },
  // on-foot pose for shots: hall-local (x, z) when hall is true, else world; yaw / body relative to the hall axis (hall) or absolute
  footPose(o) { const t = foot.parts.term; if (o.x != null) { const p = o.hall ? t.world(o.x, t.F, o.z) : V3(o.x, o.y ?? foot.pos.y, o.z); foot.pos.copy(p); foot.floorY = foot.walk.floorAt(p.x, p.z, p.y)?.y ?? p.y; foot.pos.y = foot.floorY; }
    const base = o.hall ? Math.atan2(-t.zAxis.x, -t.zAxis.z) : 0; if (o.yaw != null) foot.yaw = base + o.yaw; if (o.pitch != null) foot.pitch = o.pitch; foot.bodyYaw = o.body != null ? base + o.body : foot.yaw; if (o.dist) foot.camDist = o.dist;
    foot.vel.set(0, 0, 0); foot.camE = 9; for (let i = 0; i < (o.steps ?? 12); i++) foot.update(1 / 30, { fwd: o.fwd || 0, side: 0, run: !!o.run, dyaw: 0, dpitch: 0 }, sky.exposure); return { ...this.footCam(), tag: foot.zoneTag(), cam: camera.position.toArray().map(v => +v.toFixed(2)) }; },
  radio(v) { toggleRadio(v); return atc.options().map(o => o.id); },
  reach: () => reachInfo(), setOffersQuiet: v => { W.offersQuiet = !!v; return W.offersQuiet; }, // [Era Four 1e] honest reach + the radio-quiet setting, for the harness
  fingersState() { return fingers ? fingers.snapshot() : null; }, // [FINGERS S1] harness hooks: state, the in-range list, hail + free-typed say
  fingersList() { return fingers ? fingers.inRange().map(a => ({ cs: a.cs || null, kind: a.kind, phase: a.phase, type: a.type && a.type[0], distNm: +a.distNm.toFixed(1), clock: a.clock, dAltFt: Math.round(a.dAltFt), busy: !!a.busyNearField })) : []; },
  fingersHail(i = 0) { if (!fingers) return null; const a = fingers.inRange()[i]; return a ? fingers.hail(a) : { ok: false, why: 'no-range' }; },
  fingersSay(t) { return fingers ? fingers.say(t) : null; },
  say(id) { atc.choose(id); }, fd() { const dev = W.ils ? ilsDeviation(W.ils, fdm.pos) : null; return fdGuide(fdm, W.ils, dev, fdm.euler()); }, coach() { const d = W.ils && ilsDeviation(W.ils, fdm.pos); return { text: '', cls: '', hidden: true, papi: aids.papiText(), papiState: aids.papiState.slice(), gsDots: d && +d.gsDots.toFixed(2), locDots: d && +d.locDots.toFixed(2), nm: d && +(d.thrDist / NM).toFixed(2), boxes: 0 }; }, startPushback() { startPushback(); }, pushDone() { return !!(W.push && W.push.done); }, crewState: () => atcCtx.crewState(), atcState() { return { phase: atc.phase, log: atc.log.map(l => (l.who === 'ME' ? 'ME: ' : l.fac + ': ') + l.text), opts: atc.options().map(o => o.id), errors: atc.errors, push: W.push && { done: W.push.done } }; },
  traffic, sys, speech, startEngines, padHud() { updatePadHUD(true); }, atcCtx, W, fdm, toggleRadio, fails, rescue, evacuate, fail(id, o) { return fails.trigger(id, o); }, rescueStep(sec) { aircraft.position.copy(fdm.pos); aircraft.quaternion.copy(fdm.q); aircraft.updateMatrixWorld(true); for (let i = 0; i < sec * 10; i++) rescue.update(0.1, aircraft, { scrape: 0, fire: [sys.fire[0].on, sys.fire[1].on], ground, foamOn: W.foam, smoulder: true }); return rescue.trucks.map(t => ({ parked: t.parked, d: Math.round(t.obj.position.distanceTo(fdm.pos)) })); }, warnings() { return W.S ? W.S.warnings : null; },
  air(o) { // test: put the aircraft in the air (o: { agl, kt, hdg, x, z, ap }) relative to the departure runway when x/z are omitted
    const E = W.end, b = W.primary, P = W.depIls ? W.depIls.thr : fdm.pos; const hdg = o.hdg ?? E.hdg; const x = o.x ?? P.x + E.dir.x * 2500, z = o.z ?? P.z + E.dir.z * 2500;
    fdm.reset({ x, y: ground(x, z).h + (o.agl ?? 1500) * FT, z, hdg, speed: (o.kt ?? 200) * KT, gear: !!o.gear, flaps: o.flaps ?? 1, tl: 0.6, n1: 70, onGround: false, spdSel: o.kt ?? 200, altSel: fdm.ap.alt });
    fdm.engRun = [true, true]; W.push = null; W.autoTaxi = null; if (o.ap !== false) { fdm.ap.on = true; fdm.ap.athr = true; fdm.ap.lat = 'HDG'; fdm.ap.vert = 'ALT'; fdm.ap.hdg = Math.round(hdg); fdm.ap.spd = o.kt ?? 200; } return this.state(); },
  place(o) { if (o.x != null) fdm.pos.x = o.x; if (o.z != null) fdm.pos.z = o.z; if (o.hdg != null) fdm.q.setFromEuler(new THREE.Euler(0, -o.hdg * D2R, 0, 'YXZ')); if (o.v != null) { const h = (o.hdg ?? fdm.euler().hdg) * D2R; fdm.vel.set(Math.sin(h) * o.v, 0, -Math.cos(h) * o.v); } return this.state(); },
  pixel(fx = 0.5, fy = 0.5) { renderFrame(0.016); const gl = renderer.getContext(), c = renderer.domElement, px = new Uint8Array(4); gl.readPixels(Math.floor(c.width * fx), Math.floor(c.height * (1 - fy)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return [...px]; },
  gfx() { const inst = PeopleHD.instances || []; return { composerOk, samples: composerSamples, msaa: GFX.msaa, fxaa: !!(fxaaPass && fxaaPass.enabled), probe: probeLog, peopleACut: inst.map(i => i.U.uACut.value) }; }, // [Black screen fix] boot probe verdict + live people alpha cuts; attempt 2 adds the FXAA flag (samples reads 0 on high/ultra now — that is how the owner confirms the new build is running)
  camInfo() { const d = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion); return { p: camera.position.toArray().map(v => +v.toFixed(1)), d: d.toArray().map(v => +v.toFixed(2)), near: camera.near, far: camera.far, fov: camera.fov, exp: +sky.exposure.toFixed(2), vis: { term: foot.parts?.term.group.visible, cabin: foot.parts?.cabin.group.visible } }; },
  parkNear() { const st = nearestFreeStand(1e6); if (!st) return null; fdm.vel.set(0, 0, 0); parkAtGate(st); return st.gateName; }, enterArrival() { parkPromptAction(); return this.footState(); }, nextStep() { const s = nextStep(); return s && s.label; },
  deckLook(y, p, fov) { look.yaw = y; look.pitch = p; if (fov) look.fov = fov; look.target = null; }, deckLights(o) { Object.assign(sys.sw, o); },
  deckClick(id, dir) { const c = cockpit.userData.controls && cockpit.userData.controls.find(c => c.id === id); if (c) cockpit.userData.click(c, deckCtx(), dir || 1); return c ? cockpit.userData.desc(c, deckCtx()) : null; },
  deckInfo() { const ud = cockpit.userData; let tris = 0, calls = 0; cockpit.traverse(o => { if (o.isMesh && o.visible !== false) { calls++; const gg = o.geometry; tris += (gg.index ? gg.index.count : gg.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1); } }); return { controls: ud.controls ? ud.controls.length : 0, calls, tris: Math.round(tris), visible: cockpit.visible }; },
  pick(x, y) { const c = pickControl(x, y); return c ? c.id : null; },
  rayAt(x, y) { renderFrame(0.016); ndc.set(x * 2 - 1, -(y * 2 - 1)); camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera); ray.far = 60; const hs = ray.intersectObject(scene, true).filter(h => h.object.visible !== false && h.object.material && h.object.material.visible !== false).slice(0, 3); return hs.map(h => ({ name: h.object.name || h.object.type, parent: h.object.parent?.name, local: aircraft.worldToLocal(h.point.clone()).toArray().map(v => +v.toFixed(3)), d: +h.distance.toFixed(2) })); },
  pa(id, custom) { if (!paOpen) togglePA(true); paSay(id, custom); return this.paState(); }, paOpen(v) { togglePA(v); },
  paState() { return { open: paOpen, lang: pa.lang, signs: { ...W.signs }, comfort: +CC.v.toFixed(1), why: CC.why, log: paLog.map(l => l.who + ': ' + l.text), cabin: !!cabinObj() }; },
  signs(b, sm) { setSigns(b, sm ?? W.signs.smoke); }, comfort(v) { if (v != null) CC.v = v; return CC.v; }, paLang(l) { pa.lang = l; renderPA(); }, cabLook(y, p, rear) { cabLook.yaw = y; cabLook.pitch = p; cabLook.rear = !!rear; },
  cabinLive(sec) { const c = cabinObj(); for (let i = 0; i < sec * 30; i++) c.live(1 / 30, W.simTime + i / 30, null, { belt: W.signs.belt, airborne: !fdm.onGround, comfort: CC.v, visible: false, lights: cabinLights(0) }); },
};

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    setupComposer();
    $('#loadbar').style.width = '15%'; $('#loadmsg').textContent = 'Loading OurAirports runway data…';
    await loadWorld((p, m) => { $('#loadbar').style.width = (15 + p * 50) + '%'; $('#loadmsg').textContent = m; });
    $('#loadmsg').textContent = 'Shaping the planet…'; await new Promise(r => setTimeout(r, 20));
    if (FLY_ANYWHERE) try { const P = buildPlanet(); terrain.setPlanet(P); W.planetMs = P.ms; } catch (e) { errors.push('planet: ' + e.message); console.error(e); }
    try { await Promise.race([document.fonts.load('700 40px "Saira Condensed"'), new Promise(r => setTimeout(r, 1500))]); await document.fonts.load('16px "B612 Mono"'); } catch (e) { }
    $('#loadbar').style.width = '70%'; $('#loadmsg').textContent = 'Building the flight deck…'; await new Promise(r => setTimeout(r, 20));
    try { try { await document.fonts.load('600 20px "B612"'); } catch (e) { } const deck = buildCockpit(displays, { quality: settings.quality }); aircraft.remove(cockpit); cockpit = deck; cockpit.position.z = TYPE.deckDz; cockpit.position.y = (TYPE.deckDy || 0); aircraft.add(cockpit); exteriorCasters = null; } catch (e) { errors.push('flight deck: ' + e.message); console.error(e); }
    try { fo = buildCopilot({ quality: settings.quality }); fo.object3d.visible = false; fo.object3d.position.z = TYPE.deckDz; fo.object3d.position.y = (TYPE.deckDy || 0); aircraft.add(fo.object3d); } catch (e) { fo = null; errors.push('first officer: ' + e.message); console.error(e); }
    $('#loadbar').style.width = '75%'; $('#loadmsg').textContent = 'Building Tampa International…';
    try { buildMenu(); } catch (e) { errors.push('menu: ' + (e.stack || e.message)); console.error(e); }
    requestAnimationFrame(frame);
    try { await startMenuScene(); } catch (e) { errors.push('menuscene: ' + (e.stack || e.message)); console.error(e); }
    // [Private charter] a contract picked while another type was installed stashed itself
    // before the type reload — with the PJ-1 now built, fly it straight away.
    try { const p = JSON.parse(localStorage.getItem('fox.charterStart') || 'null'); if (p) { localStorage.removeItem('fox.charterStart'); const C = Charter.byId(p.id); const A = C && World.byIcao.get(C.from);
      if (C && A && TYPE.id === 'pjet') { $('#menu').hidden = true; $('#flight').hidden = false; W.menuMode = false; W.paused = false; await startFlight({ apt: A, start: p.start === 'gate' ? 'gate' : 'terminal', dest: C.to, tod: C.tod, wx: C.wx, windFrom: 240, windKt: 7, mode: 'charter', contract: C.id }); canvas.focus(); } } } catch (e) { }
    $('#loadbar').style.width = '100%';
    showLoad(false);
    window.__sim.ready = true;
  } catch (e) { errors.push('boot: ' + (e.stack || e.message)); $('#loadmsg').textContent = 'Could not start: ' + e.message; console.error(e); }
})();
