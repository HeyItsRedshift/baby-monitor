// The "home Wi-Fi only" rule.
//
// A web page cannot read the Wi-Fi's name, but it does see the addresses two devices use to
// reach each other. Home networks hand out private addresses that do not work from outside.
// So the iPad only gives out its private address, ignores every other kind of address a phone
// offers, and never asks a server on the internet to help the two connect.

export function homeAddress(address) {
  const a = String(address || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (/^[0-9a-f-]{8,}\.local$/.test(a)) return true; // a nickname that only the same network can look up
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const p = v4.slice(1).map(Number);
    if (p.some(n => n > 255)) return false;
    return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
  }
  if (a.indexOf(':') < 0) return false;
  if (/^fd7a:115c:a1e0:/.test(a)) return false; // Tailscale: private, but reaches across the internet
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

// line: "candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host ..."
export function homeCandidate(line) {
  const f = String(line || '').replace(/^a=/, '').trim().split(/\s+/);
  return /^candidate:/.test(f[0]) && f[6] === 'typ' && f[7] === 'host' && homeAddress(f[4]);
}

// Takes every address that is not a home one out of a call description.
export function homeOnly(sdp) {
  return sdp.split(/\r?\n/).filter(l => l.indexOf('a=candidate:') !== 0 || homeCandidate(l)).join('\r\n');
}

// Looks at the route a call really uses. False as soon as any part of it is not a home address.
// A browser may hide the other side's address; the filters above already cover that case.
export async function homeRoute(pc) {
  const r = await pc.getStats();
  let pair = null;
  r.forEach(s => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = r.get(s.selectedCandidatePairId) || pair; });
  if (!pair) r.forEach(s => { if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) pair = s; });
  if (!pair) return true;
  return [r.get(pair.localCandidateId), r.get(pair.remoteCandidateId)].every(c => {
    if (!c) return true;
    if (c.candidateType === 'relay' || c.candidateType === 'srflx' || c.candidateType === 'serverreflexive' || c.candidateType === 'relayed') return false;
    const address = c.address || c.ip || c.ipAddress || '';
    return !address || homeAddress(address);
  });
}
