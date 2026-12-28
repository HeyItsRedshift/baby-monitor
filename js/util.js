export const $ = id => document.getElementById(id);

// Private browsing can refuse storage. The app still works then, it just forgets.
const memory = {};
export const store = {
  get(k) { try { return localStorage.getItem('bm.' + k) || ''; } catch (e) { return memory[k] || ''; } },
  set(k, v) { memory[k] = v; try { v ? localStorage.setItem('bm.' + k, v) : localStorage.removeItem('bm.' + k); } catch (e) { /* kept in memory */ } }
};

export function show(id) {
  ['home', 'camera', 'pair', 'viewer'].forEach(s => { $(s).hidden = s !== id; });
  document.body.dataset.screen = id;
}

export function clock(d) {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function span(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'under a minute';
  if (m < 60) return m + ' min';
  return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}
