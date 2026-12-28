import { $, store, show } from './util.js';
import { readCode } from './link.js';
import { openCamera } from './camera.js';
import { openViewer } from './viewer.js';

const fromLink = readCode(location.hash.slice(1));
const role = store.get('role');

if (role === 'camera' && (!fromLink || fromLink === store.get('cameraCode'))) openCamera();
else if (fromLink) openViewer(fromLink);
else if (role === 'viewer' && readCode(store.get('viewerCode'))) openViewer(store.get('viewerCode'));
else show('home');

$('be-camera').addEventListener('click', openCamera);
$('be-viewer').addEventListener('click', () => { show('pair'); $('pair-code').focus(); });
document.querySelectorAll('[data-home]').forEach(b => b.addEventListener('click', () => { store.set('role', ''); show('home'); }));

$('pair-code').addEventListener('input', e => {
  const bare = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  e.target.value = bare.replace(/(.{4})(?=.)/g, '$1-');
  $('pair-problem').textContent = '';
});
$('pair-form').addEventListener('submit', e => {
  e.preventDefault();
  const code = readCode($('pair-code').value);
  if (!code) {
    $('pair-problem').textContent = 'That code is not complete. It has 12 letters and numbers, and never uses 0, 1, I, L or O.';
    return;
  }
  openViewer(code);
});

// A pairing link opened while the page is already up.
addEventListener('hashchange', () => { if (readCode(location.hash.slice(1))) location.reload(); });
