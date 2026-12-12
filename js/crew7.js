// [RAMP LIFE Phase 2] YOUR crew at Stand 7 — memory & family.
// Stand 7's crew become persistent people: they remember the captain between
// flights (visit count, how long he has been away, his last landing grade from
// the logbook, milestones, a relationship tier stranger -> regular -> family)
// and their lines at the home stand are picked from that memory. Slot 15, the
// standby agent who never had a persona (or a position — she was invisible),
// is June Calloway: always there, first to greet on arrival.
//
// Scope law: KTPA Stand 7 ONLY. env.home is computed in main.js (gate 7 at
// KTPA); everywhere else this module is inert — June stays invisible, no
// session begins, lineFor/beatLines return null and crewtalk speaks its
// existing generic lines byte-for-byte. Text + memory only: one localStorage
// record, no assets, no per-frame cost beyond a few flag checks.
//
// Memory record (localStorage 'foxheart.crew7'):
//   { v, visits, arrivals, departures, firstVisit, lastVisit (ms epoch),
//     dayStreak, lastDay, lastLanding { grade, score, fpm, apt, at } }
// A "visit" is one stand session (departure or arrival). Sessions closer than
// 20 minutes apart are the same visit (a reload mid-turn is not a homecoming).
// Landing quality is READ from the logbook (foxheart.log, written by
// showScore in main.js) — never scored again here.

const KEY = 'foxheart.crew7';
const DAY = 86400000;

let mem = null;   // the persisted record (loaded lazily at session start)
let sess = null;  // this stand session's context, or null away from home

function load() {
  if (mem) return mem;
  try { mem = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { mem = null; }
  if (!mem || typeof mem !== 'object') mem = { v: 1, visits: 0, arrivals: 0, departures: 0, firstVisit: null, lastVisit: null, dayStreak: 0, lastDay: null, lastLanding: null, badDays: null };
  if (!mem.badDays || typeof mem.badDays !== 'object') mem.badDays = { lightning: 0, medical: 0, deice: 0, last: null }; // [RAMP LIFE Phase 4] bad days survived together at Stand 7
  return mem;
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) { } }
export function resetSession() { sess = null; mem = null; } // new flight: re-read memory (also lets the harness seed between starts)

// [RAMP LIFE Phase 4] crewops records a bad day at the home stand; June may
// mention it on a LATER visit (never the same session — that day is today).
export function recordBadDay(kind) {
  const m = load(); if (!m.badDays[kind] && m.badDays[kind] !== 0) return;
  m.badDays[kind]++; m.badDays.last = { kind, at: Date.now() }; save();
}

function tierOf(visits) { return visits >= 10 ? 'family' : visits >= 3 ? 'regular' : 'stranger'; }

// the logbook's most recent scored landing (main.js showScore writes it)
function latestLanding() {
  try {
    const log = JSON.parse(localStorage.getItem('foxheart.log') || '[]');
    for (const e of log) if (e && typeof e.score === 'number') return { grade: e.grade, score: e.score, fpm: e.fpm, apt: e.apt, date: e.date, damage: e.damage || null };
  } catch (e) { }
  return null;
}
const isButter = l => !!l && l.score >= 82;                 // A / A+ in the sim's own grade scale
const isHard = l => !!l && (l.score < 55 || l.fpm >= 600 || !!l.damage); // D / F, or a firm arrival

function todBand(tod) {
  if (tod == null) return 'day';
  if (tod < 300) return 'deepnight';   // [Real Time] midnight quiet, before 05:00
  if (tod < 420) return 'early';       // before 07:00 — sleepy crew
  if (tod < 720) return 'morning';
  if (tod < 1020) return 'afternoon';
  if (tod < 1140) return 'golden';     // 17:00–19:00
  if (tod < 1260) return 'evening';
  if (tod < 1380) return 'night';
  return 'deepnight';
}
const daypart = tod => ({ deepnight: 'Hello', early: 'Morning', morning: 'Morning', afternoon: 'Afternoon', golden: 'Evening', evening: 'Evening', night: 'Evening', day: 'Hello' })[todBand(tod)];

// ------------------------------------------------------------ session lifecycle
function beginSession(env) {
  const m = load(), now = Date.now();
  const gapDays = m.lastVisit ? (now - m.lastVisit) / DAY : null;
  const counted = gapDays === null || gapDays * DAY > 20 * 60000;
  if (counted) {
    m.visits++;
    if (!m.firstVisit) m.firstVisit = now;
    const today = new Date(now).toISOString().slice(0, 10);
    if (m.lastDay !== today) {
      const yest = new Date(now - DAY).toISOString().slice(0, 10);
      m.dayStreak = m.lastDay === yest ? (m.dayStreak || 0) + 1 : 1;
      m.lastDay = today;
    }
  }
  const landing = latestLanding();
  if (landing && (!m.lastLanding || m.lastLanding.date !== landing.date || m.lastLanding.score !== landing.score)) m.lastLanding = landing;
  m.lastVisit = now; save();
  sess = {
    kind: null, counted, visits: m.visits, tier: tierOf(m.visits),
    first: m.visits <= 1, absenceDays: counted ? gapDays : null,
    milestone: counted && [5, 10, 25].includes(m.visits) ? m.visits : 0,
    streak: m.dayStreak || 0, landing: m.lastLanding,
    badDayRef: (m.badDays.last && now - m.badDays.last.at > 12 * 3600000) ? m.badDays.last.kind : null, // [Phase 4] a past bad day June may mention
    tod: env.tod, wx: env.wx, weekday: env.weekday, realTime: !!env.realTime, realWx: env.realWx || null, told: {}, // [Real Time] crew lives in the player's hour; [Real Weather] and the airport's actual sky
  };
}

// Called every frame from crewtalk.frame. env: { crew, home, tod, wx, ... }
export function frame(env) {
  const crew = env && env.crew; if (!crew) return;
  const p15 = crew.crew && crew.crew.p[15];
  if (!env.home) { // away from Stand 7: June is not on this ramp, no session
    if (p15) p15.vis = false;
    if (crew.state === 'parked' || crew.state === 'arrive') sess = null;
    return;
  }
  if ((crew.state === 'parked' || crew.state === 'arrive') && !sess) beginSession(env);
  if (!sess) { if (p15) p15.vis = false; return; }
  sess.tod = env.tod; sess.wx = env.wx; sess.weekday = env.weekday; sess.realTime = !!env.realTime; sess.realWx = env.realWx || null;
  if (!sess.kind && crew.turn && crew.turn.mode) {
    sess.kind = crew.turn.mode === 'arr' ? 'arr' : 'dep';
    if (sess.counted) { const m = load(); if (sess.kind === 'arr') m.arrivals++; else m.departures++; save(); }
  }
  // June Calloway, slot 15: always there. Left of the nose, clear of Dana's
  // spot on the right; she steps back with everyone else for the push and
  // waves from the stand edge at release. Placed in the turnaround's stand
  // frame exactly like Dana (env-turnaround.js), so she rides the aircraft
  // transform at any parking heading.
  if (p15 && crew.opsJune) { /* [RAMP LIFE Phase 4] bad-day ops owns June right now (clearing / cover / door) — do not re-place her */ }
  else if (p15) {
    const T = crew.turn;
    const show = !!T && !!T.mode && (crew.state === 'parked' || crew.state === 'release');
    p15.vis = show;
    if (show) {
      p15.pos.set(-3.4, 0, T.GT.dim.noseZ - 3.6); T.svc.localToWorld(p15.pos);
      p15.yaw = T.svc.rotation.y - 0.35;
      p15.mode = crew.state === 'release' ? 'wave' : 'idle';
    }
  }
}

// ------------------------------------------------------------ the lines
// Every exchange: { c: [crew lines], y: captain reply?, c2: [closer] } — the
// crewtalk idiom. {status} is filled by crewtalk (Dana's live stand status).
function wxRemark() {
  const rw = sess.realWx; // [Real Weather] June names the actual sky over Tampa
  if (rw) {
    if (rw.ts) return "Real thunderstorm over the field, Captain — that's Tampa's actual sky up there. We hold when it says hold.";
    if (rw.tempC != null && rw.tempC <= 2) return "It's genuinely " + rw.tempC + " degrees out here, Captain. Tampa is not built for this and neither am I.";
    switch (rw.kind) {
      case 'rain': return "That's real Tampa rain, Captain — same rain on your window is on my cap. Mind the painted lines.";
      case 'snow': return "Actual snow. In Tampa. I checked the sky twice and it checked back.";
      case 'fog': return "Real fog on the field today. We can hear the airport better than we can see it.";
      case 'overcast': return "Grey one over the bay today — that's the real sky doing that, not us.";
      case 'clear': return rw.windKt != null && rw.windKt >= 15
        ? "Clear and blowing " + rw.windKt + " knots for real today, Captain. Hold onto your hat; mine's fox-orange and aerodynamic."
        : "Clear over Tampa for real today, Captain. Stand 7 under an honest sky.";
      case 'scattered': return "Scattered clouds over the bay — the real ones. Tampa's showing off a little.";
    }
  }
  switch (sess.wx) {
    case 'rain': return "Tampa rain doing its thing. Mind the painted lines — they're skating rinks wet.";
    case 'snow': return "Snow. In Tampa. I checked twice. The stand's ploughed and we're all pretending this is normal.";
    case 'fog': return "Fog's got the whole field wrapped up. We can hear the airport better than we can see it today.";
    case 'overcast': return "Grey one today. The bay's the same colour as the concrete.";
    default: return null;
  }
}
function todRemark() { // [Real Time] the crew feels the player's actual hour
  switch (todBand(sess.tod)) {
    case 'deepnight': return "Midnight quiet on Stand 7. Just us, the lead-in line, and the bay breathing.";
    case 'early': return "Early one. Sleepy crew, strong coffee — coffee's doing the heavy lifting for all of us.";
    case 'morning': return "Morning shift's got its rhythm already. Stand's awake, Captain.";
    case 'golden': return sess.weekday === 5
      ? "Friday evening, golden hour on Stand 7. Best light in Florida, and it's ours."
      : "Golden hour on Stand 7. Best light in Florida, and it's ours.";
    case 'evening': return sess.weekday === 5
      ? "Friday evening on the ramp. Everybody's in a good mood, even the belt loader."
      : "Evening turn. The field settles down and so do we.";
    case 'night': return "Night shift rules: slower, quieter, everything twice as careful.";
    default: return null;
  }
}
const awayWords = d => d >= 30 ? 'over a month' : d >= 14 ? 'a couple of weeks' : d >= 7 ? 'over a week' : Math.max(1, Math.round(d)) + (Math.round(d) === 1 ? ' day' : ' days');

function juneGreeting() {
  const hi = daypart(sess.tod) + ', Captain.';
  if (sess.milestone) return { c: [hi + " June Calloway — standby agent, professional first face of Stand 7.", "Do you know this is visit number " + sess.milestone + " to this stand? I keep count. Somebody on this ramp has to."], y: sess.milestone + " already? Time flies.", c2: ["It does when the company's good. Here's to the next " + sess.milestone + "."] };
  if (sess.absenceDays != null && sess.absenceDays > 7) return { c: [hi + " Well, look who remembered where home is.", "It's been " + awayWords(sess.absenceDays) + ", Captain. We kept your stand. Ray checked the lead-in line twice a day like it owed him money."], y: "I missed this place, June.", c2: ["It missed you back. Welcome home — properly home."] };
  if (sess.badDayRef && !sess.first) { const ref = {
      lightning: "No lightning today, Captain. We checked. Twice.",
      medical: "Quiet stand today, Captain. After that medical call last time, quiet feels like a gift.",
      deice: "No de-ice rig today, Captain. The wing's staying its natural colour.",
    }[sess.badDayRef];
    if (ref) return { c: [hi, ref, sess.tier === 'family' ? "Stand 7's finest, back where he belongs." : "Good to see you back on your stand."], y: "June. Always first.", c2: ["Always. Bad days included — especially bad days."] }; }
  if (sess.first) return { c: [hi + " June Calloway. I'm the standby agent — which mostly means I'm the first face you see and the last one waving.", "This is Stand 7, your stand. The crew's good people. Give it a few visits and they'll be your people."], y: "Good to meet you, June.", c2: ["Likewise, Captain. I'll be right here — I'm always right here."] };
  if (sess.tier === 'family') return { c: [hi, "Stand 7's finest captain, back where he belongs. The fox on the lead-in line missed you."], y: "June. Always first.", c2: ["Always. Somebody has to make sure you feel expected."] };
  if (sess.tier === 'regular') return { c: [hi + " Back again — good.", sess.streak >= 3 ? "That's " + sess.streak + " days in a row you've come through here. You're becoming furniture, Captain. The good kind." : "You're getting to be a regular face around here, Captain. It suits the stand."] };
  return { c: [hi + " June, standby agent.", "Second time through Stand 7, isn't it? Careful — this place grows on people."] };
}

const JUNE_POOL = {
  stranger: [
    { c: ["June. I hold the stand together with a clipboard and optimism."] },
    { c: ["If you need anything and can't find Dana, find me. I'm the spare pair of hands for the whole ramp."] },
  ],
  regular: [
    { c: ["You know, most captains don't learn our names. You did. That travels further than you think down here."] },
    { c: ["Stand 7 report: crew fed, crew happy, captain expected. All present and correct."] },
  ],
  family: [
    { c: ["Family rules on this stand, Captain: you get teased, you get fed, you never push back without a wave."] },
    { c: ["Ray pretends he doesn't check the schedule for your flights. He checks the schedule for your flights."] },
    { c: ["One day you'll taxi in and we'll have a banner. Dana vetoed it twice. Third time's the charm."] },
  ],
};

function danaLine() {
  if (sess.milestone) return { c: ["Captain. Visit " + sess.milestone + " to my stand — June told me twice, she's very proud of her counting.", "{status}"], y: "Wouldn't trust it to anyone else, Dana.", c2: ["Flattery gets you an on-time push. Keep it coming."] };
  if (sess.absenceDays != null && sess.absenceDays > 7) return { c: ["Well. The prodigal captain returns.", "It's been " + awayWords(sess.absenceDays) + ". The stand ran fine without you, which I say with love and a little bit of spite. {status}"], y: "Missed you too, Dana.", c2: ["Mm. Coffee's in the usual place. Don't make it a habit, the leaving."] };
  if (sess.first) return { c: ["Dana Whitfield — I run this stand, Captain. First time on Stand 7?", "{status}", "Treat the crew well and this becomes the easiest gate in Florida."] };
  if (sess.tier === 'family') return { c: ["Captain. {status}", "Everything else is handled. You just fly her — home crew's got the ground."], y: "What would I do without you lot?", c2: ["Push back late and lonely, probably."] };
  if (sess.tier === 'regular') return { c: ["Captain — good to see the familiar face. {status}"] };
  return null;
}

function marcusLanding() {
  const l = sess.landing; if (!l) return null;
  if (isButter(l)) return { c: ["Marcus, fuel. Captain — that landing. " + l.fpm + " feet a minute. I felt nothing and I was WATCHING for it.", "The passengers probably applauded. The gear definitely did."], y: "She likes a gentle hand, Marcus.", c2: ["Keep showing off like that and I'll start charging the other captains for lessons."] };
  if (isHard(l)) return { c: ["Marcus, fuel. So… that arrival, Captain. " + l.fpm + " a minute. The runway felt that one in its family.", "I checked the gear myself while she drinks. She's fine. We're all fine. The concrete sends its regards."], y: "It was… firm. Character-building.", c2: ["Character's built. Let's make the next one boring, eh?"] };
  return null;
}

function rayLine(phase) {
  const l = sess.landing;
  if (l && isHard(l) && !sess.told.rayLanding) { sess.told.rayLanding = true; return { c: ["Captain. Ray. Heard about the arrival — " + l.fpm + " a minute, was it?", "No judgement from the headset. But the aeroplane and I had a little talk, and she'd like a softer hello next time."], y: "Noted, Ray. Softer hello.", c2: ["That's all she asks. And maybe a coffee for the man who checked her gear."] }; }
  if (sess.absenceDays != null && sess.absenceDays > 7 && !sess.told.rayAway) { sess.told.rayAway = true; return { c: [daypart(sess.tod) + ", Captain. Been " + awayWords(sess.absenceDays) + " — June had us on a rota watching for you.", "Stand's yours, same as always. Good to have you back on the headset."] }; }
  if (sess.kind === 'dep' && sess.tier === 'family' && !sess.told.raySendoff) { sess.told.raySendoff = true; return { c: ["Everything's quiet on your ramp, Captain.", "When you're ready I'll walk her out myself. Family discount: the salute's free."] }; }
  if (sess.kind === 'dep' && sess.tier === 'regular' && !sess.told.raySendoff) { sess.told.raySendoff = true; return { c: ["Good to see you again, Captain. You're a regular on my headset now.", "Fuel and food are working. I'll call you when it's time to push."] }; }
  return null;
}

// Memory-aware exchange for a walk-up talk, or null to keep the generic lines.
export function lineFor(person) {
  if (!sess) return null;
  const id = person.id, first = !sess.told['talk:' + id];
  sess.told['talk:' + id] = true;
  if (id === 'june') {
    if (first) {
      const g = juneGreeting();
      const extra = wxRemark() || todRemark();
      if (extra) g.c = [...g.c, extra]; // [Real Time] the hour greeting lands even on a first visit
      return g;
    }
    const pool = JUNE_POOL[sess.tier] || JUNE_POOL.stranger;
    const n = (sess.told.junePool = (sess.told.junePool || 0) + 1) - 1;
    return pool[n % pool.length];
  }
  if (id === 'dana' && first) {
    const d = danaLine();
    if (d) { const extra = wxRemark() || todRemark(); if (extra) d.c = [...d.c, extra]; return d; } // [Real Time] Dana feels the hour too
    return null;
  }
  if (id === 'marcus' && !sess.told.marcusLanding) {
    const m = marcusLanding();
    if (m) { sess.told.marcusLanding = true; return m; }
    return null;
  }
  if (id === 'ray') return rayLine(person.phase);
  if (id === 'sam' && person.phase === 'sendoff' && sess.tier === 'family') {
    return { c: ["That's from all of us down here, Captain — your crew, on your stand.", "Bring her home safe. June will be first face, same as always."] };
  }
  return null;
}

// Interphone beat variants at the home stand (Ray, cockpit surface).
export function beatLines(key) {
  if (!sess) return null;
  if (key === 'welcome') {
    if (sess.milestone) return ["Welcome in, Captain. Chocks are in, GPU's connecting.", "Visit " + sess.milestone + " to Stand 7, June says. She keeps count so the rest of us don't have to.", "Shut her down when you're ready. You're home."];
    if (sess.absenceDays != null && sess.absenceDays > 7) return ["Welcome in, Captain. Chocks are in fore and aft, GPU's coming up.", "It's been " + awayWords(sess.absenceDays) + ". We kept your stand — June wouldn't let anyone else park on it.", "Shut her down and breathe. You're home."];
    if (sess.first) return ["Welcome in, Captain. Chocks are in, GPU's connecting now.", "First time on Stand 7 — I'm Ray, headset. June's the one waving like she means it. She does.", "Shut her down when ready; the team takes it from here."];
    if (sess.landing && isButter(sess.landing)) return ["Welcome in, Captain. Chocks are in, GPU's connecting.", "And that touchdown — " + sess.landing.fpm + " a minute. Marcus is still talking about it.", "Shut her down when ready. Beautifully done."];
    if (sess.landing && isHard(sess.landing)) return ["Welcome in, Captain. Chocks are in, GPU's connecting.", "Firm one today. She's fine — Marcus already checked the gear twice.", "Shut her down when ready. Home safe is what counts."];
    if (sess.tier === 'family') return ["Welcome home, Captain. Chocks are in, GPU's connecting.", "June's already out there. She heard your engines before the tower did, I swear.", "Shut her down when ready."];
    return null;
  }
  if (key === 'complete') {
    if (sess.tier === 'family') return ["Pushback complete. Set the brakes, Captain.", "…Brakes set, thank you. Towbar's off, pin's out.", "Sam's on your left for the salute, June's waving like family — because she is. Bring her home safe."];
    if (sess.tier === 'regular') return ["Pushback complete. Set the brakes, Captain.", "…Brakes set, thank you. Towbar's off, pin's out, headset's disconnected.", "Sam's on your left for the salute. See you next time, Captain — Stand 7 will be here."];
    return null;
  }
  return null;
}

export function state() {
  const m = load();
  return {
    home: !!sess, tier: sess ? sess.tier : tierOf(m.visits), visits: m.visits,
    arrivals: m.arrivals, departures: m.departures, streak: m.dayStreak || 0,
    absenceDays: sess && sess.absenceDays != null ? +sess.absenceDays.toFixed(2) : null,
    milestone: sess ? sess.milestone : 0, first: sess ? sess.first : null,
    kind: sess ? sess.kind : null,
    lastLanding: m.lastLanding ? { grade: m.lastLanding.grade, score: m.lastLanding.score, fpm: m.lastLanding.fpm, apt: m.lastLanding.apt } : null,
    badDays: { ...m.badDays, last: m.badDays.last ? { ...m.badDays.last } : null }, // [RAMP LIFE Phase 4]
  };
}
