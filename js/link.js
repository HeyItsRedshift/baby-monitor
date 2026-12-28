// How the iPad and the phone find each other.
//
// There is no server of our own. Both devices connect to the same public message relays and
// swap a few short notes ("I'm here", "here is how to reach me"). After that, picture and sound
// go straight from the iPad to the phone.
//
// Every note is locked with a key made from the pairing code, so the relays only see scrambled
// bytes, and nobody without the code can ask the iPad for its picture.

const RELAYS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt'
];

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---- pairing code: 12 characters, about 59 random bits, no look-alikes (0 O 1 I L) ----

const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 12;

export function newCode() {
  let out = '';
  while (out.length < CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    for (let i = 0; i < bytes.length && out.length < CODE_LENGTH; i++) {
      if (bytes[i] < 248) out += LETTERS[bytes[i] % 31]; // 248 = 31 * 8, so every letter is equally likely
    }
  }
  return out;
}

// Returns the bare code, or '' when the text is not a complete code.
export function readCode(text) {
  const bare = String(text || '').toUpperCase().replace(/[\s-]/g, '');
  if (bare.length !== CODE_LENGTH) return '';
  for (const c of bare) if (LETTERS.indexOf(c) < 0) return '';
  return bare;
}

export function showCode(code) {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), hex).join('');
}

function hex(b) {
  return b.toString(16).padStart(2, '0');
}

async function keysFrom(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 150000, salt: enc.encode('baby-monitor-link-v1') }, base, 384));
  const key = await crypto.subtle.importKey('raw', bits.slice(16), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { topic: Array.from(bits.slice(0, 16), hex).join(''), key };
}

// ---- a very small MQTT 3.1.1 client (connect, subscribe, publish, ping) ----

function text(s) {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255].concat(Array.from(b));
}

function packet(type, body) {
  const head = [type];
  let n = body.length;
  do {
    const digit = n % 128;
    n = Math.floor(n / 128);
    head.push(n ? digit | 128 : digit);
  } while (n);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

function relay(url, topicIn, onBytes, onChange) {
  let ws = null;
  let up = false;
  let closed = false;
  let wait = 1000;
  let heard = 0;
  let buffer = new Uint8Array(0);
  let retryTimer = 0;
  let pulse = 0;
  let giveUp = 0;

  function open() {
    clearTimeout(retryTimer);
    if (closed || ws) return;
    let s;
    try { s = new WebSocket(url, 'mqtt'); } catch (e) { later(); return; }
    ws = s;
    s.binaryType = 'arraybuffer';
    buffer = new Uint8Array(0);
    giveUp = setTimeout(() => drop(s), 10000);
    s.onopen = () => s.send(packet(0x10, text('MQTT').concat([4, 2, 0, 40], text('bm' + randomId()))));
    s.onmessage = e => { heard = Date.now(); feed(new Uint8Array(e.data)); };
    s.onclose = s.onerror = () => drop(s);
  }

  function drop(s) {
    if (s !== ws) return;
    ws = null;
    const was = up;
    up = false;
    clearTimeout(giveUp);
    clearInterval(pulse);
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    try { s.close(); } catch (e) { /* already gone */ }
    if (was) onChange();
    later();
  }

  function later() {
    if (closed) return;
    retryTimer = setTimeout(open, wait);
    wait = Math.min(wait * 2, 30000);
  }

  function feed(bytes) {
    const joined = new Uint8Array(buffer.length + bytes.length);
    joined.set(buffer);
    joined.set(bytes, buffer.length);
    buffer = joined;
    for (;;) {
      let size = 0, shift = 1, at = 1, digit;
      do {
        if (at >= buffer.length) return;
        digit = buffer[at++];
        size += (digit & 127) * shift;
        shift *= 128;
      } while (digit & 128);
      if (buffer.length < at + size) return;
      const type = buffer[0] >> 4;
      const body = buffer.slice(at, at + size);
      buffer = buffer.slice(at + size);
      take(type, body);
    }
  }

  function take(type, body) {
    if (type === 2) { // connected
      if (body[1] !== 0) { drop(ws); return; }
      ws.send(packet(0x82, [0, 1].concat(text(topicIn), [0])));
    } else if (type === 9) { // subscribed: ready
      clearTimeout(giveUp);
      up = true;
      wait = 1000;
      const s = ws;
      pulse = setInterval(() => {
        if (Date.now() - heard > 45000) { drop(s); return; }
        try { s.send(packet(0xC0, [])); } catch (e) { drop(s); }
      }, 15000);
      onChange();
    } else if (type === 3) { // a note
      const n = (body[0] << 8) | body[1];
      onBytes(body.slice(2 + n));
    }
  }

  open();

  return {
    isUp: () => up,
    publish(topicOut, bytes) {
      if (!up) return false;
      try { ws.send(packet(0x30, text(topicOut).concat(Array.from(bytes)))); return true; } catch (e) { return false; }
    },
    nudge() { // the device just woke up or came back online: do not sit out the wait
      wait = 1000;
      if (ws && up && Date.now() - heard > 25000) drop(ws);
      if (!ws) open();
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      if (ws) drop(ws);
    }
  };
}

// ---- the link both sides use ----

// side: 'camera' or 'viewer'. onNote(note) gets { type, from, to, data }.
export async function openLink(code, side, onNote, onChange) {
  const { topic, key } = await keysFrom(code);
  const me = randomId();
  const inTopic = 'bm1/' + topic + (side === 'camera' ? '/c' : '/v');
  const outTopic = 'bm1/' + topic + (side === 'camera' ? '/v' : '/c');
  const seen = [];
  let order = Promise.resolve();
  let waiting = [];
  let closed = false;

  function onBytes(bytes) {
    order = order.then(async () => {
      if (closed || bytes.length < 29) return;
      let note;
      try {
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(inTopic) }, key, bytes.slice(12));
        note = JSON.parse(dec.decode(plain));
      } catch (e) { return; } // not from someone with the code
      if (seen.indexOf(note.id) >= 0) return; // the same note through the other relay
      seen.push(note.id);
      if (seen.length > 400) seen.shift();
      if (note.to && note.to !== me) return;
      await onNote(note);
    }).catch(e => console.warn('note failed', e));
  }

  const relays = RELAYS.map(url => relay(url, inTopic, onBytes, changed));

  function changed() {
    if (closed) return;
    if (isUp() && waiting.length) {
      const fresh = waiting.filter(w => Date.now() - w.at < 15000);
      waiting = [];
      fresh.forEach(w => relays.forEach(r => r.publish(outTopic, w.bytes)));
    }
    onChange(isUp());
  }

  function isUp() { return relays.some(r => r.isUp()); }

  let sending = Promise.resolve();
  function send(type, to, data) {
    const note = { id: randomId(), type, from: me, to: to || '', data: data || null };
    sending = sending.then(async () => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(outTopic) }, key, enc.encode(JSON.stringify(note))));
      const bytes = new Uint8Array(12 + body.length);
      bytes.set(iv);
      bytes.set(body, 12);
      const sent = relays.map(r => r.publish(outTopic, bytes)).some(Boolean);
      if (!sent && type !== 'hello') waiting.push({ at: Date.now(), bytes });
    }).catch(e => console.warn('send failed', e));
  }

  const nudge = () => { if (document.visibilityState === 'visible') relays.forEach(r => r.nudge()); };
  addEventListener('online', nudge);
  document.addEventListener('visibilitychange', nudge);

  return {
    me, send, isUp,
    close() {
      closed = true;
      removeEventListener('online', nudge);
      document.removeEventListener('visibilitychange', nudge);
      relays.forEach(r => r.close());
    }
  };
}
