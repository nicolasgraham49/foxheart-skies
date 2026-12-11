// [RAMP LIFE Phase 3] Spoken Ramp — the crew get voices.
// Ray's interphone beats are spoken in the cockpit dressed as a headset radio
// (push-to-talk click in/out, a breath of crackle around the words); June's
// greetings and send-offs are spoken clear when the captain talks to her on
// the ramp, a person standing next to him. Dana and Marcus ride the same path.
// Under it all, a synthesized ramp-frequency ambience: distant muffled chatter
// from other stands, an occasional drifting callout murmur, a far-off vehicle
// beep — the airport breathing. ALL synthesized: WebAudio noise and formant
// murmur, no samples, no third-party audio, ever.
//
// HONEST LIMIT: speechSynthesis output cannot be routed through WebAudio, so
// there is no true bandpass on Ray's voice. The radio feel is voice casting +
// pitch/rate + the clicks and crackle wrapped around the utterance + text
// shaping. The words themselves stay clean — which is also why they remain
// understandable on a phone speaker.
//
// Plumbing: in the sim, main.js injects the shared Speech manager (speech.js)
// and the Audio engine, so crew voices queue politely behind PA/ATC/GPWS and
// never talk over them. Standalone (the audition page) the module falls back
// to direct speechSynthesis with the same casting and dressing. Either way:
// one crew line at a time — a new line cancels the stale one, never queues
// behind it. Text cards are untouched; voice is a layer on top.
const KEY = 'foxheart.crewvoice';

// ------------------------------------------------------------ voice casting
// Name heuristics over getVoices(): en-US first, gendered name pools, local
// voices preferred (they cannot die with the network — speech.js's lesson).
const MALE = /david|daniel|christopher|eric|guy|brian|roger|ryan|andrew|james|george|arthur|fred|alex|tom|male/i;
const FEMALE = /zira|samantha|aria|jenny|michelle|ana|emma|joanna|salli|kimberly|kendra|amy|nicole|karen|moira|fiona|serena|female/i;
// per-character delivery: pitch/rate tuned so the same engine voice still
// reads as four different people. radio = headset dressing on top.
export const CAST = {
  ray:    { name: 'Ray Delgado',    gender: 'm', pitch: 0.82, rate: 0.96 },
  june:   { name: 'June Calloway',  gender: 'f', pitch: 1.08, rate: 0.98 },
  dana:   { name: 'Dana Whitfield', gender: 'f', pitch: 0.92, rate: 1.02 },
  marcus: { name: 'Marcus Webb',    gender: 'm', pitch: 0.68, rate: 0.94 },
};
let voiceCache = { m: null, f: null };
function pickVoice(gender) {
  let list = [];
  try { list = (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices()) || []; } catch (e) { }
  if (!list.length) return null;
  const en = list.filter(v => /^en([-_]|$)/i.test(v.lang || ''));
  const pool = en.length ? en : list;
  const want = gender === 'f' ? FEMALE : MALE, avoid = gender === 'f' ? MALE : FEMALE;
  const score = v => (/^en[-_]US/i.test(v.lang || '') ? 40 : 0) + (want.test(v.name) ? 60 : 0) - (avoid.test(v.name) ? 60 : 0)
    + (v.localService ? 25 : 0) + (/natural|neural/i.test(v.name) ? 18 : 0) + (/google/i.test(v.name) ? 10 : 0)
    + (v.default ? 4 : 0) - (/compact|espeak/i.test(v.name) ? 60 : 0);
  const best = [...pool].sort((a, b) => score(b) - score(a))[0] || null;
  voiceCache[gender] = best;
  return best;
}
function refreshVoices() { pickVoice('m'); pickVoice('f'); }
try {
  if (typeof speechSynthesis !== 'undefined') {
    refreshVoices();
    if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    else speechSynthesis.onvoiceschanged = refreshVoices;
  }
} catch (e) { }

// ------------------------------------------------------------ config
let cfg = { on: true, vol: 0.9 };
try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && typeof s === 'object') cfg = { on: s.on !== false, vol: Math.min(1, Math.max(0, +s.vol >= 0 ? +s.vol : 0.9)) }; } catch (e) { }
function saveCfg() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } }
export function config() { return { ...cfg }; }
export function setOn(on) { cfg.on = !!on; saveCfg(); if (!cfg.on) { stopSpeaking(); ambience(false); } }
export function setVol(v) { cfg.vol = Math.min(1, Math.max(0, +v || 0)); saveCfg(); if (amb.gain) amb.gain.gain.setTargetAtTime(ambLevel(), actx().currentTime, 0.2); }

// ------------------------------------------------------------ injected bus (sim) / standalone fallback
let bus = null; // { speech, audio, muted: () => bool }
export function init(b) { bus = b || null; refreshVoices(); }

// ------------------------------------------------------------ WebAudio dressing + ambience
// Uses the sim's AudioContext/master when injected, else its own context.
// Everything here is synthesized noise — clicks, crackle, murmur, beeps.
let ownCtx = null, noiseBuf = null;
function actx() {
  if (bus && bus.audio && bus.audio.ctx) return bus.audio.ctx;
  if (!ownCtx) { try { ownCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  return ownCtx;
}
function dest() { const c = actx(); if (!c) return null; return (bus && bus.audio && bus.audio.master) || c.destination; }
function noise(c) {
  if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
  noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const d = noiseBuf.getChannelData(0); let last = 0;
  for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = (last * 3.2 + w * 0.35) * 0.6; } // pinkish
  return noiseBuf;
}
function burst(dur, freq, q, gain, type = 'bandpass') {
  const c = actx(), out = dest(); if (!c || !out) return;
  try {
    if (c.state === 'suspended') c.resume();
    const s = c.createBufferSource(); s.buffer = noise(c); s.loop = true;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(), t = c.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain * cfg.vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + dur + 0.05);
  } catch (e) { }
}
const clickIn = () => { burst(0.07, 1900, 1.2, 0.10); burst(0.16, 1200, 0.7, 0.045); };   // PTT key-up + squelch breath
const clickOut = () => { burst(0.05, 1500, 1.4, 0.08); burst(0.28, 700, 0.6, 0.05); };    // key-down + squelch tail
let crackleT = null;
function crackle(on) {
  if (crackleT) { clearInterval(crackleT); crackleT = null; }
  if (!on) return;
  crackleT = setInterval(() => { if (Math.random() < 0.55) burst(0.03 + Math.random() * 0.05, 900 + Math.random() * 1600, 2.5, 0.012 + Math.random() * 0.02); }, 420);
}

// ramp ambience: a low airport bed + wandering formant murmur (distant voices
// with the words worn off) + rare far beeps. Started/stopped by frame() in the
// sim (at the stand only) or directly by the audition page.
const amb = { on: false, nodes: null, gain: null, timers: [], level: 1 };
const ambLevel = () => 0.5 * cfg.vol * amb.level;
export function ambience(on, level = 1) {
  amb.level = level;
  if (!on || !cfg.on) {
    if (amb.on) {
      amb.on = false; amb.timers.forEach(clearInterval); amb.timers = [];
      const c = actx(), g = amb.gain, nodes = amb.nodes; amb.gain = null; amb.nodes = null;
      if (c && g) { try { g.gain.setTargetAtTime(0, c.currentTime, 0.4); setTimeout(() => { try { nodes.forEach(n => n.stop && n.stop()); g.disconnect(); } catch (e) { } }, 1600); } catch (e) { } }
    }
    return;
  }
  if (amb.on) { if (amb.gain) amb.gain.gain.setTargetAtTime(ambLevel(), actx().currentTime, 0.5); return; }
  const c = actx(), out = dest(); if (!c || !out) return;
  try {
    if (c.state === 'suspended') c.resume();
    const g = c.createGain(); g.gain.value = 0; g.connect(out);
    g.gain.setTargetAtTime(ambLevel(), c.currentTime, 1.2);
    const nodes = [];
    // airport bed: low pink wash, slow swell
    const bed = c.createBufferSource(); bed.buffer = noise(c); bed.loop = true;
    const bedF = c.createBiquadFilter(); bedF.type = 'lowpass'; bedF.frequency.value = 320;
    const bedG = c.createGain(); bedG.gain.value = 0.05;
    bed.connect(bedF); bedF.connect(bedG); bedG.connect(g); bed.start(); nodes.push(bed);
    // distant chatter: two murmur voices, bandpass formant wandering in the
    // speech band, syllable-gated — voices from other stands, words worn off
    for (let i = 0; i < 2; i++) {
      const src = c.createBufferSource(); src.buffer = noise(c); src.loop = true; src.playbackRate.value = 0.9 + i * 0.23;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3.2; f.frequency.value = 650 + i * 350;
      const mg = c.createGain(); mg.gain.value = 0;
      src.connect(f); f.connect(mg); mg.connect(g); src.start(); nodes.push(src);
      const talk = () => {
        if (!amb.on) return;
        const t = c.currentTime, dur = 0.8 + Math.random() * 2.4;
        f.frequency.setTargetAtTime(420 + Math.random() * 900, t, 0.18);
        // syllable gating: a few bumps across the phrase
        let tt = t; mg.gain.cancelScheduledValues(t); mg.gain.setValueAtTime(mg.gain.value, t);
        while (tt < t + dur) { const seg = 0.09 + Math.random() * 0.16; mg.gain.linearRampToValueAtTime(0.008 + Math.random() * 0.02, tt + seg * 0.5); mg.gain.linearRampToValueAtTime(0.001, tt + seg); tt += seg; }
        mg.gain.setTargetAtTime(0, tt, 0.1);
      };
      amb.timers.push(setInterval(() => { if (Math.random() < 0.5) talk(); }, 2600 + i * 1700));
    }
    // rare far-off vehicle beep, double chirp, very quiet
    amb.timers.push(setInterval(() => {
      if (!amb.on || Math.random() < 0.55) return;
      for (const dt of [0, 0.42]) {
        const o = c.createOscillator(), og = c.createGain(), t = c.currentTime + dt;
        o.type = 'sine'; o.frequency.value = 1150; og.gain.setValueAtTime(0, t);
        og.gain.linearRampToValueAtTime(0.006, t + 0.02); og.gain.setValueAtTime(0.006, t + 0.16);
        og.gain.linearRampToValueAtTime(0, t + 0.2);
        o.connect(og); og.connect(g); o.start(t); o.stop(t + 0.25);
      }
    }, 9000));
    amb.on = true; amb.gain = g; amb.nodes = nodes;
  } catch (e) { amb.on = false; }
}

// ------------------------------------------------------------ speaking
let speaking = null;   // { who, text, radio, at }
const spokenLog = [];  // last lines handed to the voice (harness + gate readout)
const shape = lines => (Array.isArray(lines) ? lines : [lines]).join(' ')
  .replace(/([.!?])\s*…\s*/g, '$1 ').replace(/…/g, ', ').replace(/\s+/g, ' ').trim();

export function speak(who, lines, opts = {}) {
  const cast = CAST[who]; if (!cast) return false;
  const text = shape(lines); if (!text) return false;
  if (!cfg.on || (bus && bus.muted && bus.muted())) return false;
  stopSpeaking(); // never queue behind a stale crew line — the newest word wins
  const radio = !!opts.radio;
  const rec = { who, text, radio, at: Date.now() };
  speaking = rec; spokenLog.push(rec); if (spokenLog.length > 16) spokenLog.shift();
  const voice = () => pickVoice(cast.gender);
  const begin = () => { if (radio) { clickIn(); crackle(true); } };
  const done = aborted => { if (speaking === rec) speaking = null; crackle(false); if (radio && !aborted) clickOut(); };
  try {
    if (bus && bus.speech) {
      bus.speech.say({
        channel: 'ramp', prio: 3.4, text, display: text, who: cast.name.toUpperCase(),
        voice, lang: 'en-US', rate: cast.rate, pitch: cast.pitch,
        volume: Math.min(1, cfg.vol * (radio ? 0.95 : 1)), maxWait: 25,
        onstart: begin, onend: done,
      });
    } else if (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
      const u = new SpeechSynthesisUtterance(text);
      const v = voice(); if (v) { try { u.voice = v; } catch (e) { } }
      u.lang = 'en-US'; u.rate = cast.rate; u.pitch = cast.pitch; u.volume = Math.min(1, cfg.vol);
      u.onstart = begin; u.onend = () => done(false); u.onerror = () => done(true);
      speechSynthesis.speak(u);
    } else { speaking = null; return false; }
  } catch (e) { speaking = null; crackle(false); return false; }
  return true;
}
export function stopSpeaking() {
  crackle(false);
  try { if (bus && bus.speech) bus.speech.cancel('ramp'); } catch (e) { }
  try { if (!bus && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch (e) { }
  speaking = null;
}

// per-frame from crewtalk.frame: ambience lives at the stand, quieter from
// the cockpit, gone in the air / away from the crew. env: { crew, onFoot }
export function frame(dt, env) {
  const gs = env && env.crew && env.crew.state;
  const atStand = gs && gs !== 'off';
  ambience(!!atStand, env && env.onFoot ? 1 : 0.4);
}

export function state() {
  if (!voiceCache.m || !voiceCache.f) refreshVoices(); // voices can arrive after load (async getVoices)
  return {
    on: cfg.on, vol: cfg.vol, ambience: amb.on,
    speaking: speaking ? { who: speaking.who, radio: speaking.radio, text: speaking.text.slice(0, 80) } : null,
    voices: { m: voiceCache.m ? voiceCache.m.name : null, f: voiceCache.f ? voiceCache.f.name : null },
    log: spokenLog.map(r => ({ who: r.who, radio: r.radio, text: r.text.slice(0, 240) })),
  };
}
