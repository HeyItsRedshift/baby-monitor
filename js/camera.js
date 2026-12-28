// The iPad side: holds the camera and microphone open, waits on standby, and answers phones
// that know the pairing code. Nothing is sent anywhere until a phone connects.

import { openLink, newCode, readCode, showCode } from './link.js';
import { drawQr } from './qr.js';
import { stayAwake, letSleep, awakeState } from './awake.js';
import { $, store, show, clock } from './util.js';

const MAX_PHONES = 4;
const DIM_AFTER = 25000;
const STEP = 5000; // one sound history mark covers 5 seconds
const KEEP = 360; // 30 minutes of marks

const STUN = { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] };

let code = '';
let link = null;
let running = false;
let facing = store.get('facing') || 'environment';
let stream = null; // what we send: one video track and one audio track
let recovering = false;
let light = false;
let hidden = false;
let peers = {}; // phone id -> { pc, dc, session, offer, at, heard }

let audio = null; // AudioContext
let meter = null;
let meterFrom = null;
let meterParts = []; // held on purpose: browsers throw away an audio source nobody points to
let deadSince = 0; // when the microphone began reading pure zero, which a real one never does
let rebuiltAt = 0;
let level = 0;
let peak = 0;
let marks = [];
let timers = [];
let dimTimer = 0;

// ---- screens ----

export function openCamera() {
  code = readCode(store.get('cameraCode')) || newCode();
  store.set('cameraCode', code);
  store.set('role', 'camera');
  show('camera');
  drawPairing();
  paint();
  $('relay-url').value = relay().urls || '';
  $('relay-user').value = relay().username || '';
  $('relay-pass').value = relay().credential || '';
  // Safari sometimes reloads a page by itself. If we were on duty, go straight back to it.
  if (store.get('onDuty') === 'yes') start();
}

function drawPairing() {
  const url = location.origin + location.pathname + '#' + code;
  drawQr($('qr'), url);
  $('code').textContent = showCode(code);
  $('copy-link').dataset.url = url;
}

function phonesOn() {
  return Object.keys(peers).filter(id => peers[id].pc.connectionState === 'connected').length;
}

function paint() {
  $('camera').classList.toggle('running', running);
  const n = phonesOn();
  let head = 'Ready when you are';
  let sub = 'Point the camera at the crib, then start.';
  if (running) {
    head = n === 0 ? 'On standby' : n === 1 ? '1 phone is watching' : n + ' phones are watching';
    sub = !link || !link.isUp() ? 'Looking for the internet…'
      : n ? 'Picture and sound are live.' : 'Open the monitor on your phone any time.';
  }
  $('cam-head').textContent = head;
  $('cam-sub').textContent = sub;
  $('dim-state').textContent = running ? (link && link.isUp() ? head : 'No internet') : '';
  const awake = awakeState();
  $('awake').textContent = awake === 'on' ? 'The screen will stay on.'
    : 'This iPad may still lock itself. Set Auto-Lock to Never (steps below).';
  $('awake').classList.toggle('warn', running && awake !== 'on');
}

function problem(text) {
  $('cam-problem').textContent = text || '';
  $('cam-problem').hidden = !text;
}

function dimSoon() {
  clearTimeout(dimTimer);
  if ($('dim').classList.contains('on') && running) $('preview').play().catch(() => {});
  $('dim').classList.remove('on');
  if (running) dimTimer = setTimeout(dimNow, DIM_AFTER);
}

function dimNow() {
  if (!running) return;
  $('dim').classList.add('on');
  $('preview').pause(); // nobody is looking at it; the phones still get their picture
  drift();
}

// The clock moves a little every minute so it never burns into the screen.
function drift() {
  $('dim-clock').textContent = clock(new Date());
  $('dim-box').style.transform =
    'translate(' + Math.round(Math.random() * 40 - 20) + 'vw,' + Math.round(Math.random() * 50 - 25) + 'vh)';
}

// ---- camera and microphone ----

const SOUND = { echoCancellation: false, noiseSuppression: false, autoGainControl: true }; // noise filters eat crying
const picture = side => ({
  facingMode: { ideal: side }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 20, max: 24 }
});

async function start() {
  if (running) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    problem('This browser will not share its camera here. Open the page in Safari, with an address that starts with https.');
    return;
  }
  $('start').disabled = true;
  problem('');
  stayAwake(paint); // has to happen inside the tap
  openAudio();
  try {
    await capture();
  } catch (e) {
    $('start').disabled = false;
    letSleep();
    problem(why(e));
    return;
  }
  running = true;
  $('start').disabled = false;
  store.set('onDuty', 'yes');
  timers = [setInterval(listen, 100), setInterval(tellLevel, 200), setInterval(mark, STEP), setInterval(check, 3000), setInterval(drift, 60000)];
  paint();
  dimSoon();
  try {
    link = await openLink(code, 'camera', onNote, paint);
  } catch (e) {
    problem('The secure link could not start. Reload the page and try again.');
  }
  paint();
}

function stop() {
  running = false;
  store.set('onDuty', '');
  timers.forEach(clearInterval);
  timers = [];
  clearTimeout(dimTimer);
  Object.keys(peers).forEach(id => { say(peers[id], { t: 'bye' }); });
  const old = link;
  link = null;
  setTimeout(() => { Object.keys(peers).forEach(drop); if (old) old.close(); }, 200);
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  meterFrom = null;
  $('preview').srcObject = null;
  setLight(false);
  letSleep();
  $('dim').classList.remove('on');
  paint();
}

function why(e) {
  if (e && e.name === 'NotAllowedError') {
    return 'The camera is blocked. In Safari tap the page menu in the address bar, open Website Settings, and set Camera and Microphone to Allow. Then tap Start again.';
  }
  if (e && e.name === 'NotFoundError') return 'No camera was found on this device.';
  return 'The camera did not open. Close other apps that use it, then tap Start again.';
}

async function capture() {
  let got;
  try {
    got = await navigator.mediaDevices.getUserMedia({ video: picture(facing), audio: SOUND });
  } catch (e) {
    if (e.name === 'NotAllowedError') throw e;
    got = await navigator.mediaDevices.getUserMedia({ video: picture(facing) }); // no microphone: picture only
    problem('No microphone was found, so your phone will get picture without sound.');
  }
  stream = got;
  got.getTracks().forEach(guard);
  $('preview').srcObject = stream;
  $('preview').play().catch(() => {});
  $('preview').classList.toggle('mirror', facing === 'user');
  await handOver();
  hookMeter();
}

// A track can end by itself (a call, Siri, another app). Watch for it and take it back.
function guard(track) {
  track.onended = () => { if (stream && stream.getTracks().indexOf(track) >= 0) recover(); };
  track.onmute = track.onunmute = tellState;
}

async function recover() {
  if (!running || recovering || document.visibilityState !== 'visible') return;
  recovering = true;
  try {
    if (stream) stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    await capture();
    problem('');
  } catch (e) {
    problem(why(e));
  } finally {
    recovering = false;
    tellState();
  }
}

async function handOver() {
  const v = stream.getVideoTracks()[0] || null;
  const a = stream.getAudioTracks()[0] || null;
  await Promise.all(Object.keys(peers).map(id => Promise.all([
    peers[id].video.replaceTrack(v), peers[id].audio.replaceTrack(a)
  ]).catch(() => drop(id))));
}

async function flip() {
  if (!running || recovering) return;
  recovering = true;
  const next = facing === 'user' ? 'environment' : 'user';
  const old = stream.getVideoTracks()[0];
  try {
    let got;
    try {
      // Ask first and keep the old picture until the new one is here.
      got = await navigator.mediaDevices.getUserMedia({ video: picture(next) });
    } catch (e) {
      if (e.name !== 'NotReadableError') throw e; // this device can only open one camera at a time
      if (old) { old.onended = null; old.stop(); }
      got = await navigator.mediaDevices.getUserMedia({ video: picture(next) });
    }
    if (old) { old.onended = null; old.stop(); stream.removeTrack(old); }
    const fresh = got.getVideoTracks()[0];
    guard(fresh);
    stream.addTrack(fresh);
    facing = next;
    store.set('facing', facing);
    $('preview').srcObject = stream;
    $('preview').play().catch(() => {});
    $('preview').classList.toggle('mirror', facing === 'user');
    await handOver();
  } catch (e) {
    problem('The other camera did not open, so the monitor stays on this one.');
  } finally {
    recovering = false;
    const v = stream && stream.getVideoTracks()[0];
    if (!v || v.readyState === 'ended') recover();
    tellState();
  }
}

// ---- sound level ----

function openAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!audio && Ctx) audio = new Ctx();
  if (audio && audio.state !== 'running') audio.resume().catch(() => {});
}

function hookMeter() {
  const track = stream && stream.getAudioTracks()[0];
  if (!audio || !track || meterFrom === track) return;
  meterFrom = track;
  meterParts.forEach(n => { try { n.disconnect(); } catch (e) { /* from an older context */ } });
  const source = audio.createMediaStreamSource(new MediaStream([track]));
  const silent = audio.createGain();
  silent.gain.value = 0;
  meter = audio.createAnalyser();
  meter.fftSize = 8192; // longer than the time between readings, so no short cry falls in a gap
  source.connect(meter);
  meter.connect(silent);
  silent.connect(audio.destination); // keeps the chain running; plays nothing
  meterParts = [source, meter, silent];
}

// The meter can go dead after a call or a sound change on the iPad. Build it again.
function rebuildMeter() {
  rebuiltAt = Date.now();
  const old = audio;
  audio = null;
  meter = meterFrom = null;
  if (old) old.close().catch(() => {});
  openAudio();
  hookMeter();
}

const wave = new Uint8Array(8192);
const fine = new Float32Array(8192);

function listen() {
  if (!meter || !audio || audio.state !== 'running') { level = 0; return; }
  let sum = 0;
  if (meter.getFloatTimeDomainData) {
    meter.getFloatTimeDomainData(fine);
    for (let i = 0; i < fine.length; i++) sum += fine[i] * fine[i];
    deadSince = sum > 0 ? 0 : deadSince || Date.now();
    if (deadSince && Date.now() - deadSince > 10000 && Date.now() - rebuiltAt > 30000) { rebuildMeter(); return; }
  } else {
    meter.getByteTimeDomainData(wave);
    for (let i = 0; i < wave.length; i++) sum += Math.pow((wave[i] - 128) / 128, 2);
  }
  const db = 10 * Math.log10(sum / fine.length + 1e-9);
  const now = talking() ? 0 : Math.max(0, Math.min(100, (db + 60) * 2)); // -60 dB is silent, -10 dB is loud
  level = now > level ? Math.round(now) : Math.floor(level * 0.7 + now * 0.3);
  peak = Math.max(peak, level);
  $('meter').style.transform = 'scaleX(' + level / 100 + ')';
}

function mark() {
  marks.push(peak);
  peak = 0;
  if (marks.length > KEEP) marks.shift();
}

function talking() {
  return Object.keys(peers).some(id => peers[id].talk);
}

// ---- phones ----

function relay() {
  try { return JSON.parse(store.get('relay')) || {}; } catch (e) { return {}; }
}

function servers() {
  const r = relay();
  if (!r.urls) return [STUN];
  return [STUN, { urls: r.urls.split(/[\s,]+/).filter(Boolean), username: r.username, credential: r.credential }];
}

async function onNote(note) {
  if (!running || !stream) return;
  const id = note.from;
  const p = peers[id];
  if (note.type === 'hello') {
    if (p && p.session === note.data.session) {
      if (p.offer && p.pc.signalingState === 'have-local-offer' && Date.now() - p.at > 2000) {
        p.at = Date.now();
        link.send('offer', id, p.offer);
      }
      return;
    }
    if (p) drop(id);
    const ids = Object.keys(peers);
    if (ids.length >= MAX_PHONES) {
      const idle = ids.filter(x => peers[x].pc.connectionState !== 'connected')[0];
      if (!idle) { link.send('full', id, { session: note.data.session }); return; }
      drop(idle);
    }
    await call(id, note.data.session);
  } else if (p && note.data && note.data.session === p.session) {
    if (note.type === 'answer' && p.pc.signalingState === 'have-local-offer') {
      try { await p.pc.setRemoteDescription({ type: 'answer', sdp: quickStart(note.data.sdp) }); }
      catch (e) { await p.pc.setRemoteDescription({ type: 'answer', sdp: note.data.sdp }); }
      p.early.splice(0).forEach(c => p.pc.addIceCandidate(c).catch(() => {}));
    } else if (note.type === 'path') {
      if (p.pc.remoteDescription) p.pc.addIceCandidate(note.data.path).catch(() => {});
      else p.early.push(note.data.path);
    }
  }
}

async function call(id, session) {
  const ice = servers();
  let pc;
  try {
    pc = new RTCPeerConnection({ iceServers: ice });
  } catch (e) { // a mistyped relay address must never take the monitor down
    problem('The relay address does not look right, so it is being skipped.');
    pc = new RTCPeerConnection({ iceServers: [STUN] });
  }
  const p = { pc, session, early: [], at: Date.now(), heard: Date.now(), talk: false };
  peers[id] = p;
  const v = stream.getVideoTracks()[0];
  const a = stream.getAudioTracks()[0];
  p.video = pc.addTransceiver(v || 'video', { direction: 'sendonly', streams: [stream] }).sender;
  p.audio = pc.addTransceiver(a || 'audio', { direction: 'sendrecv', streams: [stream] }).sender;

  p.dc = pc.createDataChannel('monitor');
  p.dc.onopen = () => {
    say(p, { t: 'history', step: STEP, marks });
    tellState();
    ease(p);
  };
  p.dc.onmessage = e => { p.heard = Date.now(); order(p, JSON.parse(e.data)); };

  pc.ontrack = e => { // the parent's voice
    if (e.track.kind !== 'audio') return;
    p.voice = document.createElement('audio');
    p.voice.autoplay = true;
    p.voice.setAttribute('playsinline', '');
    p.voice.srcObject = new MediaStream([e.track]);
    document.body.appendChild(p.voice);
    p.voice.play().catch(() => {});
  };
  pc.onicecandidate = e => {
    if (e.candidate && link) link.send('path', id, { session, path: e.candidate.toJSON() });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { if (peers[id] === p) drop(id); }
    paint();
  };

  await pc.setLocalDescription(await pc.createOffer());
  p.offer = { session, sdp: pc.localDescription.sdp, ice };
  if (link && peers[id] === p) link.send('offer', id, p.offer);
}

// Video calls start blurry and sharpen over half a minute. Ask for a better first guess.
function quickStart(sdp) {
  return sdp.split(/(?=^m=)/m).map(part => {
    if (part.indexOf('m=video') !== 0) return part;
    return part.replace(/^a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\/90000\r?\n/gm, (line, id) => {
      const has = new RegExp('^a=fmtp:' + id + ' ', 'm').test(part);
      return has ? line : line + 'a=fmtp:' + id + ' x-google-start-bitrate=900\r\n';
    }).replace(/^(a=fmtp:\d+ (?!apt=)(?!.*x-google).*?)(\r?\n)/gm, '$1;x-google-start-bitrate=900$2');
  }).join('');
}

// Keep the picture light enough for mobile data and for an iPad that runs all night.
function ease(p) {
  try {
    const q = p.video.getParameters();
    if (!q.encodings || !q.encodings.length) return;
    q.encodings[0].maxBitrate = 1500000;
    p.video.setParameters(q).catch(() => {});
  } catch (e) { /* older Safari: its own limits are fine */ }
}

function drop(id) {
  const p = peers[id];
  if (!p) return;
  delete peers[id];
  if (p.voice) { p.voice.srcObject = null; p.voice.remove(); }
  p.pc.onconnectionstatechange = p.pc.onicecandidate = p.pc.ontrack = null;
  p.pc.close();
  paint();
}

function say(p, msg) {
  if (p.dc && p.dc.readyState === 'open') { try { p.dc.send(JSON.stringify(msg)); } catch (e) { /* closing */ } }
}

function everyone(msg) {
  Object.keys(peers).forEach(id => say(peers[id], msg));
}

function tellLevel() {
  everyone({ t: 'level', v: level });
}

function tellState() {
  const v = stream && stream.getVideoTracks()[0];
  const a = stream && stream.getAudioTracks()[0];
  everyone({
    t: 'state', facing, light, hidden,
    video: !!v && v.readyState === 'live' && !v.muted,
    audio: !!a && a.readyState === 'live' && !a.muted && !(deadSince && Date.now() - deadSince > 25000)
  });
}

function order(p, msg) {
  if (msg.t === 'flip') flip();
  if (msg.t === 'light') { setLight(!!msg.on); tellState(); }
  if (msg.t === 'talk') { p.talk = !!msg.on; if (p.voice) p.voice.play().catch(() => {}); }
  if (msg.t === 'bye') Object.keys(peers).forEach(id => { if (peers[id] === p) drop(id); });
}

function setLight(on) {
  light = on;
  $('glow').classList.toggle('on', on);
}

// Every few seconds: clear out phones that went quiet and make sure the camera is still there.
function check() {
  Object.keys(peers).forEach(id => { if (Date.now() - peers[id].heard > 25000) drop(id); });
  if (audio && audio.state !== 'running') audio.resume().catch(() => {});
  const v = stream && stream.getVideoTracks()[0];
  if (!v || v.readyState === 'ended') recover();
  tellState();
  paint();
}

// ---- buttons ----

$('start').addEventListener('click', start);
$('cam-stop').addEventListener('click', stop);
$('cam-flip').addEventListener('click', flip);
$('cam-dim').addEventListener('click', e => { e.stopPropagation(); clearTimeout(dimTimer); dimNow(); });
$('dim').addEventListener('click', e => { e.stopPropagation(); dimSoon(); });
$('glow').addEventListener('click', () => { setLight(false); tellState(); dimSoon(); });
$('camera').addEventListener('click', () => { if (running) { openAudio(); dimSoon(); } });
$('camera').addEventListener('input', dimSoon);

$('copy-link').addEventListener('click', async e => {
  const b = e.currentTarget;
  try {
    await navigator.clipboard.writeText(b.dataset.url);
    b.textContent = 'Copied';
  } catch (err) {
    b.textContent = 'Copy failed. Type the code instead.';
  }
  setTimeout(() => { b.textContent = 'Copy link'; }, 2500);
});

$('new-code').addEventListener('click', async e => {
  const b = e.currentTarget;
  if (b.dataset.sure !== 'yes') {
    b.dataset.sure = 'yes';
    b.textContent = 'Tap again to unpair every phone';
    setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Make a new code'; }, 4000);
    return;
  }
  code = newCode();
  store.set('cameraCode', code);
  drawPairing();
  Object.keys(peers).forEach(drop);
  if (link) { link.close(); link = null; link = await openLink(code, 'camera', onNote, paint); }
  b.dataset.sure = '';
  b.textContent = 'Make a new code';
});

$('relay-form').addEventListener('submit', e => {
  e.preventDefault();
  const urls = $('relay-url').value.trim();
  store.set('relay', urls ? JSON.stringify({ urls, username: $('relay-user').value.trim(), credential: $('relay-pass').value.trim() }) : '');
  $('relay-saved').textContent = urls ? 'Saved. Phones use it the next time they connect.' : 'Relay removed.';
});

document.addEventListener('visibilitychange', () => {
  if (!running) return;
  hidden = document.visibilityState !== 'visible';
  tellState();
  if (!hidden) { openAudio(); check(); }
});
addEventListener('pagehide', () => { if (running) everyone({ t: 'bye' }); });
