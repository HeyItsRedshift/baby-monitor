// The phone side: calls the iPad, shows the picture, and is loud about it when the link breaks.
// A frozen picture must never look like a sleeping baby.

import { openLink, randomId } from './link.js';
import { stayAwake } from './awake.js';
import { $, store, show, clock, span } from './util.js';

const KEEP = 360;

let link = null;
let call = null; // { session, pc, dc, mic, at, heard, frames, framesAt, early }
let phase = 'calling'; // calling, live, lost, stopped
let since = Date.now(); // when this phase began
let fails = 0; // times the iPad answered but no home route was found
let everLive = false;
let soundOn = false;
let talkTrack = null;
let talkTimer = 0;
let quietUntil = 0; // ignore the level right after talking: that was us
let cam = { video: true, audio: true, hidden: false, light: false, facing: '' };

let marks = [];
let step = 5000;
let markAt = 0;
let peak = 0;
let level = 0;
let loudFor = 0;
let lastLoud = 0;
let alertAt = 0;
let tones = null;
let hushed = false;
let lastBeep = 0;

let limit = Number(store.get('limit')) || 45;
let alerts = store.get('alerts') !== 'off';
let bright = store.get('bright') === 'yes';

export async function openViewer(code) {
  store.set('role', 'viewer');
  store.set('viewerCode', code);
  // The code stays in the address, so a bookmark or a Home Screen icon opens the right camera.
  if (location.hash.slice(1) !== code) history.replaceState(null, '', '#' + code);
  show('viewer');
  $('limit').value = limit;
  $('alerts').checked = alerts;
  $('bright').checked = bright;
  $('live').classList.toggle('bright', bright);
  $('pip-row').hidden = !(document.pictureInPictureEnabled || $('live').webkitSetPresentationMode);
  stayAwake();
  try {
    link = await openLink(code, 'viewer', onNote, () => { if (link) words(); });
  } catch (e) {
    phase = 'stopped';
    veil('The secure link could not start', 'Open this page in Safari, with an address that starts with https.', '');
    return;
  }
  since = Date.now();
  dial();
  words();
  setInterval(tick, 500);
  requestAnimationFrame(drawRibbon);
}

// ---- calling the iPad ----

function dial() {
  hangUp();
  call = { session: randomId(), at: Date.now(), asked: 0, heard: 0, frames: -1, framesAt: Date.now(), early: [] };
  ask();
}

function ask() {
  call.asked = Date.now();
  link.send('hello', '', { session: call.session });
}

function hangUp() {
  if (talkTrack) talk(false);
  if (!call) return;
  tell({ t: 'bye' });
  const pc = call.pc;
  call = null;
  if (pc) {
    pc.onconnectionstatechange = pc.onicecandidate = pc.ontrack = pc.ondatachannel = null;
    pc.close();
  }
}

function tell(msg) {
  if (call && call.dc && call.dc.readyState === 'open') { try { call.dc.send(JSON.stringify(msg)); } catch (e) { /* closing */ } }
}

async function onNote(note) {
  const c = call;
  if (!c || !note.data || note.data.session !== c.session) return;
  if (note.type === 'full') {
    phase = 'stopped';
    hangUp();
    veil('Four phones are already watching', 'Close the monitor on one of them, then try again.', 'Try again');
    return;
  }
  if (note.type === 'offer' && !c.pc) {
    c.from = note.from;
    c.offered = Date.now();
    const pc = new RTCPeerConnection({ iceServers: [] }); // same Wi-Fi only, so no outside helpers
    c.pc = pc;
    const media = new MediaStream();
    pc.ontrack = e => {
      media.addTrack(e.track);
      $('live').srcObject = media;
      play();
    };
    pc.ondatachannel = e => { c.dc = e.channel; c.dc.onmessage = m => { if (call === c) onData(JSON.parse(m.data)); }; };
    pc.onicecandidate = e => { if (e.candidate) link.send('path', c.from, { session: c.session, path: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (call !== c) return;
      if (pc.connectionState === 'failed') { if (!c.live) fails++; broken(); dial(); }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: note.data.sdp });
    // Leave the way open for this phone's microphone, so Talk needs no new call.
    const sound = pc.getTransceivers().filter(t => t.receiver.track.kind === 'audio')[0];
    if (sound) { sound.direction = 'sendrecv'; c.mic = sound.sender; }
    await pc.setLocalDescription(await pc.createAnswer());
    if (call !== c) return;
    link.send('answer', c.from, { session: c.session, sdp: pc.localDescription.sdp });
    c.early.splice(0).forEach(p => pc.addIceCandidate(p).catch(() => {}));
  } else if (note.type === 'path') {
    if (c.pc && c.pc.remoteDescription) c.pc.addIceCandidate(note.data.path).catch(() => {});
    else c.early.push(note.data.path);
  }
}

function onData(msg) {
  call.heard = Date.now();
  if (!call.live) {
    call.live = true;
    call.framesAt = Date.now();
    everLive = true;
    fails = 0;
    hushed = false;
    enter('live');
  }
  if (msg.t === 'level') onLevel(msg.v);
  if (msg.t === 'history') {
    marks = msg.marks;
    step = msg.step;
    markAt = Date.now();
    lastLoud = 0;
    marks.forEach((v, i) => { if (v >= limit) lastLoud = Date.now() - (marks.length - 1 - i) * step; });
  }
  if (msg.t === 'state') { cam = msg; $('light').setAttribute('aria-pressed', String(!!cam.light)); }
  if (msg.t === 'bye') {
    hangUp();
    phase = 'lost';
    since = Date.now();
    cam = Object.assign({}, cam, { closed: true });
  }
}

function enter(next) {
  if (phase !== next) since = Date.now();
  phase = next;
  if (next === 'live') cam.closed = false;
}

function broken() {
  if (phase === 'live') enter('lost');
}

// Twice a second: is everything still really alive?
function tick() {
  const now = Date.now();
  if (phase === 'stopped') return;
  if (!call) { if (now - since > 2500) dial(); }
  else if (!call.pc) { if (now - call.asked > 2500) ask(); }
  else if (!call.live) { if (now - call.offered > 10000) { fails++; dial(); } }
  else {
    if (now - call.heard > 5000) broken();
    if (now - call.heard > 9000) dial();
    else watchFrames(now);
    if (now - (call.pinged || 0) > 3000) { call.pinged = now; tell({ t: 'ping' }); }
  }
  while (markAt && now - markAt > step) {
    marks.push(peak);
    peak = 0;
    markAt += step;
    if (marks.length > KEEP) marks.shift();
  }
  if (phase === 'lost' && alerts && !hushed && now - since > 10000 && now - lastBeep > 4000) { lastBeep = now; beep([740, 494, 740, 494]); }
  words();
}

// The sound link can be fine while the picture is stuck, so count real frames.
async function watchFrames(now) {
  const c = call;
  if (c.checked && now - c.checked < 2000) return;
  c.checked = now;
  const report = await c.pc.getStats().catch(() => null);
  if (!report || call !== c) return;
  let n = -1;
  report.forEach(r => { if (r.type === 'inbound-rtp' && (r.kind || r.mediaType) === 'video') n = r.framesDecoded || 0; });
  if (n !== c.frames) { c.frames = n; c.framesAt = now; }
}

const frozen = () => !!call && !!call.live && Date.now() - call.framesAt > 6000;

// ---- noise ----

function onLevel(v) {
  if (Date.now() < quietUntil || talkTrack) v = 0;
  level = v;
  peak = Math.max(peak, v);
  loudFor = v >= limit ? loudFor + 200 : Math.max(0, loudFor - 100);
  if (v >= limit) lastLoud = Date.now();
  if (loudFor >= 1200 && Date.now() - alertAt > 20000) {
    alertAt = Date.now();
    loudFor = 0;
    if (alerts) {
      beep([659, 784, 988]);
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
  }
}

function openTones() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!tones && Ctx) tones = new Ctx();
  if (tones && tones.state !== 'running') tones.resume().catch(() => {});
}

function beep(notes) {
  if (!tones || tones.state !== 'running') return;
  notes.forEach((f, i) => {
    const o = tones.createOscillator(), g = tones.createGain(), t = tones.currentTime + i * 0.2;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
    o.connect(g); g.connect(tones.destination);
    o.start(t); o.stop(t + 0.2);
  });
}

// ---- words and picture ----

function veil(head, sub, button) {
  $('veil').hidden = !head;
  $('veil-head').textContent = head || '';
  $('veil-sub').textContent = sub || '';
  $('retry').hidden = !button;
  $('retry').textContent = button || '';
}

function words() {
  const now = Date.now();
  const live = phase === 'live';
  const waited = now - since;

  if (live && frozen()) {
    veil(cam.hidden || !cam.video ? 'The iPad paused its camera' : 'The picture is stuck',
      cam.hidden || !cam.video ? 'The monitor page is no longer in front on the iPad. Open it there again.' : 'Sound is still coming through. Trying to bring the picture back.', '');
    if (now - call.framesAt > 20000 && cam.video && !cam.hidden) dial();
  } else if (live) veil('');
  else if (fails >= 1) {
    veil('This phone is not on the home Wi-Fi',
      'The iPad only connects on its own Wi-Fi. Join it and the picture comes back by itself. If you are on it already, turn off any VPN and avoid the guest network.',
      !everLive || hushed ? 'Try again' : waited < 10000 ? '' : 'Silence the alarm');
  } else if (cam.closed) {
    veil('The monitor was closed on the iPad', 'It reconnects by itself as soon as the page is open there again.', hushed ? '' : 'Silence the alarm');
  } else if (everLive) {
    veil('Lost the iPad', 'Trying again. Check on the baby if this lasts.', hushed || waited < 10000 ? '' : 'Silence the alarm');
  } else if (!link.isUp()) veil('Connecting', waited > 8000 ? 'This phone cannot get online. Check its connection.' : 'One moment.', '');
  else if (waited > 9000) {
    veil('The iPad is not answering', 'Check that it is plugged in, online, and showing the monitor page. Still trying.', '');
  } else veil('Connecting', 'Calling the iPad.', '');

  $('viewer').dataset.phase = phase;
  $('tap-sound').hidden = !live || soundOn;

  const loud = live && now - lastLoud < 4000 && lastLoud > 0;
  $('viewer').classList.toggle('loud', loud);
  let big = 'Not connected';
  if (live) {
    if (!cam.audio) big = 'No sound from the iPad';
    else if (talkTrack) big = 'The room can hear you';
    else if (loud) big = 'Noise in the room';
    else if (lastLoud) big = 'Quiet for ' + span(now - lastLoud);
    else if (marks.length * step < 60000) big = 'All quiet';
    else big = 'Quiet for ' + span(marks.length * step) + (marks.length >= KEEP ? ' or more' : '');
  }
  $('now').textContent = big;
  $('live-dot').textContent = live ? 'Live' : phase === 'lost' ? 'Lost' : 'Off';
  document.title = loud ? 'Noise in the room' : live ? 'Live · Baby monitor' : 'Baby monitor';
}

let drawn = 0;
function drawRibbon(t) {
  requestAnimationFrame(drawRibbon);
  if (t - drawn < 100) return;
  drawn = t;
  const c = $('ribbon');
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
  if (!w || !h) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  g.clearRect(0, 0, w, h);
  const bar = 3 * dpr, gap = 2 * dpr, count = Math.floor(w / (bar + gap));
  const all = marks.concat(Math.max(peak, level));
  const per = KEEP / count;
  for (let i = 0; i < count; i++) {
    // newest on the right; each bar is the loudest moment in its slice
    const to = Math.round(i * per), from = Math.round((i + 1) * per);
    let v = 0, known = false;
    for (let j = to; j < Math.max(from, to + 1); j++) {
      const k = all.length - 1 - j;
      if (k >= 0) { known = true; v = Math.max(v, all[k]); }
    }
    if (i === 0) v = Math.max(level, all[all.length - 1] || 0);
    const x = w - (i + 1) * (bar + gap) + gap;
    const tall = Math.max(2 * dpr, v / 100 * h);
    g.fillStyle = v >= limit ? '#ff6b4a' : known ? '#d9a58c' : '#4a352d';
    g.fillRect(x, h - tall, bar, tall);
  }
  const y = h - limit / 100 * h;
  g.strokeStyle = '#8a6a5c';
  g.setLineDash([4 * dpr, 5 * dpr]);
  g.lineWidth = dpr;
  g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
}

function play() {
  const v = $('live');
  v.muted = !soundOn || !!talkTrack;
  const p = v.play();
  if (p) p.catch(() => { soundOn = false; v.muted = true; paintSound(); v.play().catch(() => {}); });
}

function setSound(on) {
  soundOn = on;
  openTones();
  play();
  paintSound();
  words();
}

function paintSound() {
  $('sound').setAttribute('aria-pressed', String(soundOn));
  $('sound').lastElementChild.textContent = soundOn ? 'Sound on' : 'Sound off';
}

// ---- talking to the room ----

async function talk(on) {
  clearTimeout(talkTimer);
  if (on) {
    if (!call || !call.mic || phase !== 'live') return;
    openTones();
    let got;
    try {
      got = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      note('Allow the microphone for this page to talk to the room.');
      return;
    }
    if (!call || !call.mic || phase !== 'live') { got.getTracks().forEach(t => t.stop()); return; }
    talkTrack = got.getAudioTracks()[0];
    $('live').muted = true; // or you would hear yourself
    tell({ t: 'talk', on: true });
    await call.mic.replaceTrack(talkTrack).catch(() => {});
    talkTimer = setTimeout(() => talk(false), 60000);
  } else if (talkTrack) {
    talkTrack.stop();
    talkTrack = null;
    quietUntil = Date.now() + 1200;
    if (call && call.mic) call.mic.replaceTrack(null).catch(() => {});
    tell({ t: 'talk', on: false });
    setTimeout(() => { if (!talkTrack) play(); }, 700);
  }
  $('talk').setAttribute('aria-pressed', String(!!talkTrack));
  $('talk').lastElementChild.textContent = talkTrack ? 'Stop talking' : 'Talk';
  words();
}

let noteTimer = 0;
function note(text) {
  $('note').textContent = text;
  $('note').hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { $('note').hidden = true; }, 5000);
}

// ---- buttons ----

$('tap-sound').addEventListener('click', e => { e.stopPropagation(); setSound(true); });
$('sound').addEventListener('click', () => setSound(!soundOn));
$('talk').addEventListener('click', () => talk(!talkTrack));
$('light').addEventListener('click', () => { if (phase === 'live') tell({ t: 'light', on: !cam.light }); });
$('flip').addEventListener('click', () => { if (phase === 'live') { tell({ t: 'flip' }); note('Switching the iPad camera'); } });
$('more').addEventListener('click', () => { $('sheet').hidden = false; $('sheet-close').focus(); });
$('sheet-close').addEventListener('click', () => { $('sheet').hidden = true; $('more').focus(); });
$('stage').addEventListener('click', () => { $('live').classList.toggle('fill'); });
$('retry').addEventListener('click', e => {
  e.stopPropagation();
  if ($('retry').textContent === 'Silence the alarm') { hushed = true; words(); return; }
  fails = 0;
  phase = everLive ? 'lost' : 'calling';
  since = Date.now();
  dial();
  words();
});
$('limit').addEventListener('input', () => { limit = Number($('limit').value); store.set('limit', String(limit)); });
$('alerts').addEventListener('change', () => { alerts = $('alerts').checked; store.set('alerts', alerts ? '' : 'off'); openTones(); });
$('bright').addEventListener('change', () => { bright = $('bright').checked; store.set('bright', bright ? 'yes' : ''); $('live').classList.toggle('bright', bright); });
$('pip').addEventListener('click', async () => {
  const v = $('live');
  try {
    if (v.requestPictureInPicture) await v.requestPictureInPicture();
    else v.webkitSetPresentationMode('picture-in-picture');
    $('sheet').hidden = true;
  } catch (e) { note('The small window did not open. Wait for the picture, then try again.'); }
});
$('forget').addEventListener('click', () => {
  hangUp();
  store.set('viewerCode', '');
  store.set('role', '');
  history.replaceState(null, '', location.pathname);
  location.reload();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (tones && tones.state !== 'running') tones.resume().catch(() => {});
  if ($('live').srcObject) play();
  tick();
});
addEventListener('pagehide', () => tell({ t: 'bye' }));
