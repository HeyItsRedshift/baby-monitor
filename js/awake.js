// Keeps the screen from locking while the page is open and in front.
//
// Newer iPads and phones (iOS 16.4 and up) have a proper switch for this, the Wake Lock.
// Older ones do not, and pages opened from a Home Screen icon ignored it before iOS 18.4.
// Those also get a tiny silent video that keeps playing, which stops the screen from sleeping.

const standalone = navigator.standalone === true;
const hasLock = 'wakeLock' in navigator;

let wanted = false;
let lock = null;
let asking = false;
let video = null;
let tell = () => {};

export function awakeState() {
  if (!wanted) return 'off';
  if (lock) return 'on';
  if (video && !video.paused) return 'on';
  return 'unsure';
}

// Call straight from a tap: the backup video may only start then.
export function stayAwake(onChange) {
  tell = onChange || tell;
  wanted = true;
  ask();
  playBackup();
}

export function letSleep() {
  wanted = false;
  if (lock) lock.release().catch(() => {});
  lock = null;
  if (video) video.pause();
}

async function ask() {
  if (!hasLock || !wanted || lock || asking || document.visibilityState !== 'visible') return;
  asking = true;
  try {
    const got = await navigator.wakeLock.request('screen');
    if (!wanted) { got.release().catch(() => {}); return; }
    lock = got;
    got.addEventListener('release', () => {
      if (lock === got) lock = null;
      tell(awakeState());
      setTimeout(ask, 500);
    });
  } catch (e) {
    // refused for now (low battery, or no tap yet): the timer below asks again
  } finally {
    asking = false;
    tell(awakeState());
  }
}

function playBackup() {
  if (hasLock && !standalone) return;
  if (!video) {
    video = document.createElement('video');
    video.src = 'media/awake.mp4';
    video.setAttribute('playsinline', '');
    video.setAttribute('title', 'Keeps the screen on');
    video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
    // Safari lets the screen sleep during a looping video, so jump back by hand instead.
    video.addEventListener('timeupdate', () => { if (video.currentTime > 5) video.currentTime = Math.random(); });
    video.addEventListener('pause', () => { if (wanted) setTimeout(playBackup, 1000); });
    document.body.appendChild(video);
  }
  const p = video.play();
  if (p) p.then(() => tell(awakeState()), () => tell(awakeState()));
}

document.addEventListener('visibilitychange', () => { if (wanted) { ask(); if (video) playBackup(); } });
addEventListener('click', () => { if (wanted && awakeState() !== 'on') { ask(); playBackup(); } }, true);
setInterval(ask, 15000);
