# Baby monitor

A website that turns an iPad into a baby monitor. The iPad stays awake with its camera ready, and a phone on the same Wi-Fi opens the live picture and sound.

## Use it
1. iPad, in Safari: open the site, tap **Put this one in the baby's room**, then **Start the monitor**, and allow the camera and microphone.
2. Phone: scan the square code on the iPad once and bookmark the page that opens. From then on, open the bookmark.
3. Plug the iPad in, set Auto-Lock to Never (Settings, Display & Brightness), and leave the page in front. The screen goes dark by itself.

## Good to know
- Alarms only sound while the phone is unlocked with the page open.
- Picture and sound go straight from iPad to phone, encrypted. Nothing is recorded. Two public message relays (EMQX and HiveMQ) introduce the devices to each other and only see scrambled notes.
- Anyone with the pairing code can watch. **More options, Make a new code** unpairs every phone.
- Only devices on the iPad's own network can connect, even with the right code. The iPad accepts private home addresses only and checks the route before it sends anything (`js/home.js`). It will not work over mobile data. A VPN that joins your home network counts as being on it.
- It is a convenience, not a medical or safety device.

## Files
`index.html` and `style.css` are the pages. `js/camera.js` is the iPad, `js/viewer.js` the phone, `js/link.js` how they find each other, `js/home.js` the Wi-Fi-only rule, `js/awake.js` keeps the screen on, `js/qr.js` draws the code. There is no build step: any https host can serve this folder. `node serve.mjs` runs it on this computer for testing.
