<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="Marsad, مرصد" width="340">
  </picture>
</p>

<p align="center">
  <b>A live, checked globe of what is happening on Earth.</b><br>
  Earthquakes, tsunamis, storms, fires, ships, aircraft, satellites, weather from space and 17,500 public cameras.<br>
  Self-hosted, no API keys, in English and Arabic.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-1be8ac?style=flat-square&labelColor=0c132d"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-1be8ac?style=flat-square&labelColor=0c132d&logo=typescript&logoColor=white">
  <img alt="Node 22" src="https://img.shields.io/badge/Node-22-1be8ac?style=flat-square&labelColor=0c132d&logo=nodedotjs&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-distroless-1be8ac?style=flat-square&labelColor=0c132d&logo=docker&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-220%20passing-1be8ac?style=flat-square&labelColor=0c132d&logo=vitest&logoColor=white">
  <img alt="English and Arabic" src="https://img.shields.io/badge/languages-English%20%C2%B7%20Arabic-1be8ac?style=flat-square&labelColor=0c132d">
</p>

<p align="center">
  <a href="#run-it">Run it</a> ·
  <a href="#what-it-shows">What it shows</a> ·
  <a href="#security">Security</a> ·
  <a href="#public-cameras">Cameras</a> ·
  <a href="#configuration">Configuration</a>
</p>

<p align="center">
  <img src="docs/screenshots/01-middle-east-live-satellite.webp" alt="Marsad showing the Middle East and India under live Meteosat imagery, with earthquakes, news and satellites on the globe" width="100%">
</p>

*Marsad* (مرصد) is Arabic for observatory. It brings together official live feeds, checks every report before it shows it, says plainly where each one came from, and runs on your own server without sending anything about its visitors anywhere.

## At a glance

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/02-khalifasat.webp" alt="KhalifaSat selected on the globe, with its orbit and operator"><br><sub><b>Satellites, tracked every second.</b> Stations, science, weather, navigation, and 34 satellites of the Middle East, from KhalifaSat and MBZ-SAT to Arabsat, Türksat and Nilesat.</sub></td>
    <td width="50%"><img src="docs/screenshots/03-cameras-new-york.webp" alt="Public traffic cameras across Manhattan"><br><sub><b>17,500 public cameras.</b> Open feeds from transport agencies in 18 countries, states and provinces (23 with free keys), with live video in California, Delaware and Maryland.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/04-camera-card.webp" alt="A Spanish DGT traffic camera with its source credited"><br><sub><b>Every source credited.</b> Each camera and report says who published it, under which licence, with a link to the original.</sub></td>
    <td width="50%"><img src="docs/screenshots/06-assistant.webp" alt="The assistant answering a question about today's biggest earthquake"><br><sub><b>An assistant you can talk to.</b> Ask in English or Arabic, by keyboard or voice: briefings, places, layers, the biggest quake today.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/07-security.webp" alt="Passphrase lock settings: idle lock and erase after wrong passphrases"><br><sub><b>Locked like a vault.</b> Two ciphers, two password hashes, lockout after wrong passphrases, idle lock.</sub></td>
    <td width="50%"><img src="docs/screenshots/08-activity-log.webp" alt="The tamper-evident activity log"><br><sub><b>A log of everything.</b> Every unlock, backup, camera and alert, hash-chained so a changed entry shows.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/10-camera-wall.webp" alt="A camera wall with eight public cameras from London, New York, Hong Kong, Toronto, Iceland, Madrid, Singapore and Seattle"><br><sub><b>A wall of cameras.</b> Pin up to 16 cameras from anywhere and watch them side by side, with live video where the publisher streams it.</sub></td>
    <td width="50%"><img src="docs/screenshots/09-arabic.webp" alt="The whole interface in Arabic, right to left"><br><sub><b>عربي بالكامل.</b> The interface, the assistant and the map's place names, laid out right to left.</sub></td>
  </tr>
</table>

## Run it

```
git clone https://github.com/aijacob/marsad.git
cd marsad
npm install
npm run models       # the open models for object recognition (about 31 MB)
npm run build
npm start            # http://localhost:3000
```

Or with Docker:

```
docker compose up -d                                             # localhost only
DOMAIN=marsad.example.com docker compose --profile https up -d   # automatic HTTPS
```

## What it shows

| Layer | Source | Refresh |
| --- | --- | --- |
| Earthquakes, M2.5 and up | US Geological Survey | 1 min |
| Tsunami warnings, advisories and all-clears | NOAA National and Pacific Tsunami Warning Centers | 2 min |
| Fires, storms, volcanoes, ice | NASA EONET | 10 min |
| Disaster alerts, rated by impact on people | GDACS (UN and European Commission) | 10 min |
| Severe weather warnings (US) | National Weather Service | 5 min |
| Aircraft | adsb.lol, ODbL | 15 s, on screen only |
| Ships (Baltic and Norwegian waters) | Fintraffic Digitraffic, CC BY 4.0; BarentsWatch for the Norwegian Coastal Administration, NLOD | 1 min |
| World news headlines, 65+ languages, placed on the map | The GDELT Project | 15 min |
| Satellites: stations, science, weather, GPS, Galileo, Middle East satellites (34, civil and commercial), Starlink sample | TLE API (CelesTrak data), propagated with SGP4 in the browser | every second |
| Aurora forecast | NOAA SWPC OVATION | 10 min |
| Rain radar (off unless enabled, see below) | RainViewer | 5 min |
| Live satellite: GOES-West, GOES-East, Meteosat, Meteosat Indian Ocean and Himawari stitched into one picture of the planet | NOAA and JMA via NASA GIBS; EUMETSAT | 10 min (Meteosat hourly) |
| Satellite imagery, yesterday | NASA GIBS, VIIRS | daily |
| City lights | NASA Black Marble | static |
| Road cameras, about 17,500 | TfL London, LTA Singapore, HK Transport Department, Caltrans (about 2,200 with live video), Fintraffic road weather cameras in Finland, DriveBC in British Columbia, DGT across Spain (about 2,000), NYC DOT (about 970), WSDOT in Washington State (about 1,600), Iowa DOT (about 1,250), Vegagerðin in Iceland (about 500), City of Toronto, NZ Transport Agency Waka Kotahi, DelDOT in Delaware (about 370, live video only), Via Lietuva in Lithuania (about 310), the City of Austin (about 830), Seattle DOT (about 380), the City of Calgary (about 220), ODOT TripCheck in Oregon (about 1,170) and MDOT SHA CHART in Maryland (about 520, live video only). With free keys: Ontario 511, 511 Alberta, Alaska 511, Idaho 511 and QLDTraffic in Queensland | live video, 20 s stills, or 2 to 15 min stills depending on the publisher |
| Your own cameras | wherever you host them | you choose |

## Things you can do

- **Five globe styles.** Ops (city lights from space, glowing coastlines), Holo (Blue Marble under glass), Ember (molten coastlines on black), plus calm Chart and Night maps for daily use. Globe or flat, grid, stars, orbits, marker size and accent colour are all settings. Country names, place names and road or water names switch on and off separately, or press `L` for just the map.
- **Watch areas.** Draw a box around a city and get an alert, in the app or as a browser notification, when something confirmed happens inside it. Download the area and its events as GeoJSON.
- **Replay.** Scrub or play back the last day or week on the timeline.
- **Go anywhere fast.** Press `/` or `Ctrl K` for places, cameras, satellites, watch areas, layers and styles. `Ctrl ,` opens settings.
- **Search every camera.** Type a camera's name, a road or a city into the same search ("Piccadilly", "I-5", "cameras in Madrid", «دبي»). Accents and Arabic letter forms don't matter, and a city's own cameras come first. Press `Enter` to fly there, or `Shift Enter` to pin it without leaving the search.
- **A camera wall.** Pin cameras from their card, from search, or a whole street at once, then press `W` to watch them side by side: up to 16, in small, medium or large tiles. Drag to reorder, enlarge one, play live video on up to two, or jump back to any camera on the map. Pins are saved encrypted with the rest of your setup and go into your backups.
- **What is around a camera.** Every public camera's card lists the nearest other cameras (with a button to pin them all), recent events within 250 km, news placed nearby, and a search for more cameras in the same city.
- **Live satellite.** The newest pictures from five weather satellites parked over the equator, stitched together so each covers the part of the planet it sees best: clouds, storms and dust as they are now, with city lights where it is night. The Middle East and India come from Meteosat's Indian Ocean satellite, almost straight overhead, while it is day there. Himawari, over Asia and the Pacific, is shown in black and white and only in daylight, since NASA's open copy has no night or colour version. The layer shows when each picture was taken. Open the International Space Station on the map for a link to NASA's live video from the station.
- **Object recognition on your own cameras.** Switch on "Recognise objects" for a camera and Marsad looks at it every few seconds, finds people, vehicles, animals and 70 other everyday things, and lists every sighting with a picture. Search them in plain words ("cars", "dog", "سيارة"), by camera and by day, or pick an object and find others that look like it. Ask for alerts when a camera sees something, or ask the assistant "when did my cameras last see the van?".
- **Number plates, on your own cameras.** Switch on "Read number plates" for a camera you are responsible for, like a driveway or a car park gate, and Marsad reads the plate on each vehicle, shows a sharp close-up of it, and lets you search by full or partial plate ("K 48271", "4827"), get an alert when a plate appears, or list every sighting of one plate. It forgives the characters cameras mix up (0 and O, 8 and B). It reads Latin letters and digits; Arabic script on a plate is not read.
- **Close-ups with zoom.** Every sighting keeps sharp close-ups of what it found, taken from the full camera picture. Start zoomed in on a car, a plate or a parcel and zoom out step by step to see where it was in the scene. Public cameras get a "What is in this picture?" button with the same close-ups and zoom; it keeps nothing and never reads plates.
- **Teach it your own things.** Open a sighting and name what you see ("my van", "parcel", "gate open"), or teach from a few photos. Correct it when it is wrong ("Not a dog", or "no, that is not my van") and it stops making that mistake, for past sightings too. Marsad will notice people but will never learn who anyone is.
- **Live road cameras.** About 2,200 Caltrans cameras in California stream real live video (a red light on the marker); the rest show stills. Marsad relays the video itself, so viewers never connect to the publisher.
- **Your own cameras.** Add a doorbell, a driveway or an office lobby. See below for how this stays safe.
- **An assistant you can talk to.** Press `Ctrl J` to type or `V` to speak. Ask for a briefing, fly somewhere, switch layers or styles, find the biggest quake or anything near you, or follow the space station across the globe. Replies can be read aloud, and it can call out new events in your watch areas (or anything severe, anywhere). Rename it in settings; its name is also its optional wake word.
- **World news, unfiltered.** Headlines from news outlets in every country and dozens of languages, placed where the story happens. Marsad does not pick outlets, rank viewpoints or hide stories: it shows each headline as its outlet published it, links to the source, and labels it as not checked by Marsad. Search, filter by topic or language, or limit it to what is on screen. Ask the assistant for "news about Sudan" or «أخبار من غزة».
- **Shareable views.** The map position is in the address bar.
- **English and Arabic.** The whole interface, the assistant and the map's place names switch to Arabic, laid out right to left. It follows your browser by default; change it in settings or just say "speak Arabic". Arabic voice commands work too: «اذهب إلى دبي»، «أظهر السفن»، «أعطني ملخصًا».
- **Install it, get alerts.** Install Marsad as an app on a phone or computer. If the server owner turns push on, each device can ask for alerts about severe confirmed events and tsunami warnings, or tsunami warnings only, even when the app is closed. On iPhone and iPad, add it to the Home Screen first; that is Apple's rule for web push.
- **Works offline, a little.** The app shell is cached, so it opens without a connection and shows what it last had; live data needs the network.

## Checking every report

Marsad never invents, edits or guesses a report. Every record is checked before anyone sees it, and dropped (and counted on the Sources panel) if it fails.

- Coordinates must be on Earth, and not at 0,0 where broken geocoders put things.
- Times cannot be in the future or implausibly old.
- Duplicates are removed. Cancelled, test and expired warnings are dropped.
- Satellite elements need valid checksums, matching catalogue numbers, a real orbit, and an epoch recent enough to be accurate.
- Camera stills must actually be JPEG bytes, Singapore stills must be recent, and a Finnish camera that has not updated for two hours is shown as not sending.
- Live video passes through a relay that rewrites the publisher's playlist, keeping only known HLS tags and segment names of one exact shape. The relay will only fetch a segment named in the playlist it last saw for that camera, checks that the bytes are an MPEG transport stream, and serves many viewers of one camera from one upstream stream, with a cap on how many cameras stream at once.
- Live satellite pictures are taken only from the newest time each service lists, never more than six hours old. Meteosat tiles, which EUMETSAT draws slowly on request, are fetched once per picture by the server, kept, and shared with every visitor; the globe-level tiles are fetched as soon as a new picture appears.
- Tsunami bulletins need a position and a bulletin id; cancellations are removed, and each bulletin stays on the map only for its own window (a day for warnings, three days for all-clears). A bulletin that matches a USGS earthquake within 300 km, three hours and 0.6 magnitude is corroborated, and so is the earthquake.
- News headlines need an http or https link to a real public domain (no credentials, no local addresses), a title, and a time inside the last four hours. Repeated headlines are merged, and no single outlet can fill more than 25 places, so one site cannot flood the feed. The headline itself is never edited, ranked or filtered by opinion.
- Ships need a real ship identity (MMSI in the ship range, not a beacon, aircraft or buoy), a position that is not AIS's "not available" value, a speed a ship can do, and a report less than 30 minutes old. A position that jumps further than 80 knots from the ship's last one is rejected as a bad fix. When two networks see the same ship, the newer report wins. Private yachts and sailing boats are left out on purpose.

Each report carries a verification label: **reviewed** by the agency, **official** warning, **corroborated** by two independent sources (for example a GDACS alert that matches a USGS solution within 150 km, an hour and half a magnitude), **curated** by NASA from named agencies, or **preliminary**. By default Marsad shows confirmed reports only and says how many preliminary ones it is holding back; one click shows them, clearly labelled. Watch-area alerts never fire on preliminary reports.

## Security

The short version: the server stores nothing about anyone, the browser encrypts everything it saves twice, and the page can only load code and data from a short fixed list.

**In the browser**
- Strict Content Security Policy with no inline script or style, and Trusted Types enforced.
- Subresource Integrity (SHA-384) on every script and stylesheet tag.
- Cross-origin isolated: `COOP: same-origin`, `COEP: credentialless`, `CORP: same-origin`.
- Settings, watch areas, your cameras, alert history, sightings, what you taught it and the activity log are **encrypted twice, with two unrelated ciphers**, in IndexedDB: AES-256-GCM inside, XChaCha20-Poly1305 outside, then an HMAC-SHA-512 seal over the lot that is checked before anything is decrypted. Three separate keys, a fresh random nonce per layer per save (192-bit for XChaCha20), each record bound to its name. AES and ChaCha20 rest on different mathematics, so a break in one still leaves the other.
- Optional passphrase lock, derived through **two password hashes at once**: Argon2id (64 MiB, 3 passes, memory-hard against GPU and ASIC cracking) and PBKDF2-SHA-512 (600,000 rounds), combined and split with HKDF-SHA-512, so both have to be beaten. Passphrases need 14+ characters and an estimated 64 bits of guessing work. After three wrong tries each further try waits longer (up to 30 minutes, kept across reloads), you can choose to erase everything after 5, 10 or 20 wrong tries, and the vault locks itself after 5, 15 or 60 idle minutes, wiping the keys from memory.
- Encrypted backups use the same layers and hashes. Backups and stores from earlier versions are read and upgraded in place. Nothing is written to localStorage or cookies, and nothing is saved at all without a secure context.
- An **activity log** of everything done in Marsad on that device (unlocks and failed tries, backups, cameras, recognition, teaching, alerts, searches, settings), kept in the encrypted store for 180 days and hash-chained with SHA-256 so a changed or removed entry shows. It can be searched, filtered and downloaded from Settings.

**On the server**
- Read-only: only GET and HEAD are accepted. With push alerts switched on, exactly three paths also take a small JSON POST (sign up, sign off, send a test), and only from this site's own pages: Origin and Fetch Metadata must both say same-origin, bodies are capped at 4 KB and checked field by field, and the push address must belong to a known push service (Google, Mozilla, Apple, Microsoft), so the endpoint cannot be used to make the server call anywhere else.
- Never fetches a URL a visitor supplies. Every upstream host is on a fixed list, redirects are refused, and responses are size-capped, time-limited and schema-checked.
- The camera proxy looks images up by id in its own catalogue, where each address was checked against an exact host and path when loaded.
- Per-client rate limits that cannot be dodged with a spoofed `X-Forwarded-For`, with memory bounded.
- A global cap on upstream requests in flight, so traffic spikes cannot exhaust sockets.
- Optional host allowlist against DNS rebinding, and cross-site API calls are refused using Fetch Metadata.
- Built-in HTTPS with TLS 1.3 only by default and automatic HSTS, or Caddy with automatic certificates.
- No cookies, no accounts, no analytics, no IP addresses in logs.
- Push alerts are end-to-end encrypted to each device (RFC 8291) and signed with the server's VAPID key (RFC 8292), written against the standards with no extra dependency and tested against an independent implementation. The subscriber list is encrypted at rest under the same three layers as the browser (AES-256-GCM, then ChaCha20-Poly1305, then HMAC-SHA-512), with keys from the VAPID secret and, if you set one, `MARSAD_SECRET`. The server never learns anyone's location or watch areas; alerts are chosen by severity alone.
- An encrypted, chained **audit log** of what the server did and refused: starts and stops, sources going down and coming back, push sign-ups and deliveries (counts only), rate-limit hits and refused requests (counted per minute), and errors. Every line is under the same three layers, and each line's seal covers the one before, across rotated files, so lines cannot be removed, reordered or changed unseen. It never records IP addresses or anything about what people looked at. Read and check it with `node dist/server/audit-cli.js`.
- Secrets can be read from files (`MARSAD_SECRET_FILE`, `PUSH_VAPID_PRIVATE_KEY_FILE` and so on) so they stay out of the environment.

**Shipping**
- Distroless, non-root container with a read-only filesystem, all capabilities dropped, `no-new-privileges`, and memory and process limits.
- Dependencies installed without running install scripts; signatures checked with `npm audit signatures`.
- CI runs type checks, tests, a dependency audit, CodeQL and OpenSSF Scorecard, with every action pinned to a commit.
- Release images are signed with Sigstore (keyless) and ship with SBOM and build provenance.

See [SECURITY.md](SECURITY.md) for the threat model and how to report a problem.

## Public cameras

Public cameras are shown exactly as their publishers share them, as stills or live video, with the publisher and licence credited on every camera and on the camera wall. The "What is in this picture?" view names the objects in the current picture in your browser and keeps nothing. Public cameras never have plates read, and people are never recognised or compared, on any camera.

On the camera wall each still is fetched no more than every 30 seconds, and at most two tiles play live video at once, so a full wall of 16 stays inside the server's default limit of 90 pictures a minute per visitor. Nothing is fetched while the tab is hidden.

### Your own API keys

Anyone using Marsad can add their own free keys under **Settings, Your API keys**: Windy Webcams, Ontario 511, 511 Alberta, Alaska 511, Idaho 511 and QLDTraffic. Each key is kept in the encrypted store in that person's browser (it goes into their encrypted backups too), shown only masked once saved, and sent only with that person's own requests, in a request header. The server uses it for that request and keeps nothing: it is never written to disk or logged, and the webcams and cameras it unlocks are cached under that key alone, so nobody else ever sees them through it or spends its quota. Settings links to where each key comes from.

A key in the server's `.env` is different: it serves every visitor of the server. To keep your key to yourself, add it in Settings instead and leave the server's unset.

### More cameras with free keys

Five more networks need a key that only you can ask for, in your own name. Add it in Settings for yourself, or to `.env` to share it with everyone who uses your server:

| Setting | Cameras | How to get the key |
|---|---|---|
| `ONTARIO511_KEY` | Ontario highways | Sign up on [511on.ca](https://511on.ca/developers/doc), then request a developer API key |
| `ALBERTA511_KEY` | Alberta highways | Same, on [511.alberta.ca](https://511.alberta.ca/developers/doc) |
| `ALASKA511_KEY` | Alaska highways | Same, on [511.alaska.gov](https://511.alaska.gov/developers/doc) |
| `IDAHO511_KEY` | Idaho highways | Same, on [511.idaho.gov](https://511.idaho.gov/developers/doc) |
| `QLDTRAFFIC_KEY` | Queensland | Email QLDTraffic@tmr.qld.gov.au with your organisation, contact name, email and application name |

### Live video browsers cannot play

About 50 of Maryland's cameras send full Baseline H.264, which browsers do not decode, so their live video stays black. Give Marsad an ffmpeg built with libx264 (`FFMPEG_PATH`) and it re-encodes just those streams on the fly into ordinary H.264, one short segment at a time: ffmpeg reads a checked video segment from a pipe and writes one to a pipe, with no files, no network and a time limit, at most three at once. The player also recovers from the odd frame a camera garbles, instead of giving up. A few Maryland cameras show their encoder's own "NO VIDEO" card or a corrupt picture; that is how the publisher sends them.

### Places without open camera feeds (December 2026)

- **New York (511NY)** moved to a new platform and retired its developer API; its cameras will come back when a documented API does.
- **Québec 511** publishes its camera list as open data (CC BY 4.0), but its picture site blocks servers like Marsad's.
- **New South Wales** publishes its camera list as open data, but its picture host only serves browsers on its own site.
- **Taiwan and South Korea** publish road cameras as open data with free keys, but their streams are MJPEG or short-lived signed links on networks that could not be reached to test them; Japan's road cameras are not offered for reuse. **India** publishes camera counts and locations, not pictures, and no open camera feed turned up for Thailand, Malaysia, the Philippines or Indonesia.
- For these places the Windy webcams layer (add a Windy key in Settings) fills in with cameras their owners share. In December 2026 Windy had about 1,490 webcams in Japan, 700 in Vietnam, 600 in Indonesia, 200 in China, 170 in South Korea, 100 each in Malaysia and Thailand, and 90 in Taiwan, but only a few in India.

### Why there are few public cameras in the Middle East

Marsad shows cameras whose owners publish them for reuse: transport agencies' open data, or networks whose terms allow it. In December 2026 no government in the Gulf, the Levant, Türkiye or Egypt published its road cameras that way. Dubai's RTA and Abu Dhabi's Integrated Transport Centre run large networks but do not open them; ZATCA shows Saudi land-port cameras only inside its own website; Istanbul's municipality shows sightseeing cameras without publishing a feed; Cyprus publishes its CCTV locations as open data but not the pictures. Windy's webcams (add a Windy key in Settings) help a little: in December 2026 Windy had about 74 webcams in Türkiye, 23 in Israel, 12 in Cyprus and a handful in Egypt, Qatar and Lebanon, but none in the UAE, Saudi Arabia, Oman, Kuwait, Bahrain or Jordan.

From space, the region is well covered: the Live satellite layer includes EUMETSAT's Meteosat over the Indian Ocean at 45.5°E, and the satellites layer tracks the region's own satellites, from KhalifaSat, MBZ-SAT, Thuraya and Al Yah (UAE) to Arabsat and SaudiSat, Es'hail (Qatar), Türksat and İMECE, Nilesat and EgyptSat, and AMOS. Military reconnaissance satellites are left out.

## Your own cameras

Personal cameras are off until the server owner lists the origins they may come from:

```
PERSONAL_CAMERA_ORIGINS=https://cams.myhome.example,https://nvr.tail1234.ts.net
```

Those origins are added to the page's Content Security Policy and nothing else is. Supported feeds are JPEG stills (refreshed), MJPEG streams and HLS video (`.m3u8`). Addresses must be https and must not contain a user name or password; use a viewer token or a link from your NVR instead. If your cameras speak RTSP, put something like go2rtc or Frigate in front to serve HLS or JPEG over HTTPS, and reach it through Tailscale or a reverse proxy.

The browser loads these feeds directly. The Marsad server never sees the addresses and never fetches them, so it cannot be turned into a way into your home network. The addresses are stored encrypted in your browser only.

### Object recognition

Recognition runs entirely in your browser, in a background worker, with Google's MediaPipe models: EfficientDet-Lite2 to find objects (80 everyday categories) and MobileNet-V3 to describe each one as an embedding. Pictures never leave your device and the server never sees them. The models (about 18 MB, plus 13 MB for plates, fetched only when plate reading is first switched on) are served by your Marsad server and checked against pinned SHA-256 fingerprints before use; fetch them once with `npm run models` (the Docker build does this for you).

To read pictures, the browser needs permission from your camera's server: it must send `Access-Control-Allow-Origin` for this site. go2rtc, Frigate and most reverse proxies can add it. JPEG and MJPEG cameras are watched in the background while Marsad is open; HLS cameras while their picture is open.

Number plates use two more small open models (MIT licence), run with ONNX Runtime in the same worker: a YOLOv9-t plate finder from open-image-models and the fast-plate-ocr global reader, trained on plates from 65 countries. A plate is only kept when it is on a vehicle the detector found, or, for a car that fills the picture, when it is read very clearly away from the time stamps at the picture's edges. Plate reading is off unless you switch it on for a camera, runs only on your own cameras, and stores plates only in the encrypted store for 14 days. Number plates are personal data in the UAE, the EU and many other places: read them only where you are responsible for the property, and put up a sign where the law asks for one.

Marsad deliberately does not read plates on public traffic cameras. Reading every plate on thousands of public cameras would build a record of where ordinary people drive, which is mass surveillance, is unlawful in many of the places those cameras are, and is not what their publishers share them for.

Teaching works by example, the way phone photo apps learn faces, except that Marsad refuses to do it for people. Each name you teach keeps up to 80 example pictures and any corrections, and new sightings are compared with them. Sightings (up to 400, kept for 14 days, with their close-ups and any plates) and everything taught are double encrypted in your browser like the rest of your data, and included in encrypted backups.

Only the vision worker may compile WebAssembly: it is served with its own Content Security Policy adding `'wasm-unsafe-eval'`, while the page's policy stays as strict as before.

## Encryption

Everything Marsad keeps or sends is encrypted:

- **In your browser:** every record it saves (settings, watch areas, your cameras, alert history, sightings and their pictures, what you taught it) is encrypted twice with two different ciphers, as described under Security. Backups are encrypted files.
- **Your camera pictures:** stills from your own cameras are fetched straight into memory and never written to the browser's disk cache. Sightings are kept only inside the encrypted store.
- **Between your browser and Marsad:** HTTPS with TLS 1.3 and HSTS, either built in or through Caddy. The page upgrades any stray http request.
- **Between Marsad and its sources:** https only, to a fixed list of hosts; plain http and redirects are refused. Push alerts are end-to-end encrypted (RFC 8291).
- **On the server:** the only things written to disk are the push subscriber list and the audit log, both under AES-256-GCM, then ChaCha20-Poly1305, then an HMAC-SHA-512 seal. Camera pictures, live video and satellite tiles are held in memory only, and camera responses are marked `no-store` so they stay out of disk caches.
- **News links** always open over https, even when the outlet gave an http address.

Two things are outside Marsad's reach, so set them up on the host: DNS lookups from the server use the system resolver (turn on DNS over TLS or HTTPS there, for example with systemd-resolved), and secrets in `.env` are only as safe as the disk they are on (use the `*_FILE` variables with Docker secrets, or an encrypted disk). The interface language is kept in plain text by the service worker so alerts can be shown in Arabic while the app is closed; it is the only plain-text item, and it says nothing more than "en" or "ar".

## The assistant and your privacy

Commands are understood by a small, predictable parser that runs in your browser. There is no language model and no server involved, so typed commands never leave the page, and every number it says comes from a report on screen. When it does not understand, it says so.

Spoken replies use your device's own voices. Voice input uses your browser's speech recognition; some browsers, Chrome included, send the audio to their maker's servers for that, so Marsad asks before using the microphone and says so plainly. Listening for the wake word is off by default, and only runs while the tab is open and in front.

## Data terms

Marsad only uses sources that publish for reuse, and shows the credit each one asks for. If you run a public instance, you are the one using these services, so read their terms too:

- **OpenFreeMap** (base map): free, commercial use allowed, attribution shown on the map.
- **TfL** asks API users to register. Register at [api-portal.tfl.gov.uk](https://api-portal.tfl.gov.uk) and set `TFL_APP_KEY`. Its required credit appears on every London camera.
- **Singapore, Hong Kong, Caltrans**: open data licences; credits appear on each camera.
- **RainViewer**'s free radar is for personal and educational use only, so the rain layer is hidden unless you set `ENABLE_RAINVIEWER=true`. Do not enable it on a commercial site without RainViewer's permission.
- **adsb.lol** is ODbL: credit is shown, and anything you publish built from its data must stay open.
- **TLE API and CelesTrak** are run by volunteers. Marsad asks for orbital elements once every six hours, one request at a time.
- **NOAA tsunami bulletins** are US government work. Each links to the full bulletin. Marsad is not a warning service: if you are on a coast under a warning, follow your local emergency authority.
- **Fintraffic Digitraffic** is CC BY 4.0: "Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY" appears on every ship it reports, and Marsad identifies itself with the `Digitraffic-User` header as they ask.
- **GDELT** is free and open for any use with a credit to The GDELT Project, which appears whenever the news layer is on. Headlines and links belong to their publishers; Marsad shows the headline and sends readers to the original. GDELT reads outlets automatically and translates non-English stories by machine, so a place on the map is GDELT's best guess at where the story is, not a confirmed location.
- **Caltrans** cameras and live video are published by the California Department of Transportation for public use; its credit appears on every California camera.
- **Spain (DGT)** cameras come from the Spanish National Access Point for traffic data (nap.dgt.es), published for reuse under Spain's open-data reuse law with credit to the DGT, which appears on every Spanish camera.
- **NYC DOT, WSDOT, Iowa DOT and DelDOT** publish their cameras for public use; each agency's credit appears on its cameras. Delaware publishes live video only, relayed the same way as Caltrans.
- **City of Austin** traffic cameras come from Austin's open data portal, where they are public domain; only cameras the city lists as switched on are shown.
- **City of Calgary** traffic cameras are under the Open Government Licence – City of Calgary, whose credit appears on every Calgary camera.
- **ODOT TripCheck** (Oregon) publishes its camera inventory and pictures on TripCheck.com; ODOT's credit appears on every Oregon camera.
- **Maryland (MDOT SHA CHART)** publishes its camera list and live video in CHART's public data feeds; live video only, relayed the same way as Caltrans and Delaware.
- **Ontario 511, 511 Alberta, Alaska 511 and Idaho 511** are used through each service's developer API with the operator's own free key, within their limit of ten calls a minute (Marsad asks once every six hours). The camera pictures themselves are public. Each service's credit appears on its cameras.
- **QLDTraffic** (Queensland Department of Transport and Main Roads) is CC BY 4.0 AU and needs the operator's own key. Every Queensland camera shows the citation TMR asks for.
- **Seattle DOT** cameras are published under the City of Seattle's open data policy, which puts its data on an open licence and asks for the source to be named; the credit appears on every Seattle camera. Washington State's cameras in Seattle come from WSDOT, so they are not shown twice.
- **Windy.com webcams** (with a Windy key, in Settings or `WINDY_WEBCAMS_KEY`) are shared on Windy by their owners and shown under the Windy Webcams API terms: "Webcams provided by windy.com" with an "add a webcam" link on every webcam, each picture linking to the webcam's page on windy.com, pictures never enlarged beyond Windy's preview size. Marsad asks for them by map area as you zoom in and stays under 600 requests an hour for each key.
- **Via Lietuva** publishes Lithuania's road cameras on eismoinfo.lt, the national traffic information service; its credit appears on every Lithuanian camera.
- **Vegagerðin** (Iceland) publishes its road cameras on its open data service; its credit appears on every Icelandic camera.
- **City of Toronto** traffic cameras are under the Open Government Licence – Toronto, whose credit appears on every Toronto camera.
- **NZ Transport Agency Waka Kotahi** cameras are CC BY 4.0; the credit and licence appear on every New Zealand camera.
- **DriveBC** highway cameras are published by the Government of British Columbia under the Open Government Licence - British Columbia; its credit appears on every BC camera.
- **MediaPipe models** (EfficientDet-Lite2, MobileNet-V3) are published by Google for use with MediaPipe; read Google's model cards for their terms before shipping Marsad in a product.
- **Plate models**: the plate finder (open-image-models) and plate reader (fast-plate-ocr) by ankandrew are MIT licensed.
- **Fintraffic** road weather cameras are CC BY 4.0: "Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY" appears on every Finnish camera.
- **EUMETSAT** hourly Meteosat imagery is free and open under CC BY 4.0 in EUMETSAT's data policy; more frequent near-real-time data needs a licence, so Marsad uses the picture taken on the hour and shows "Contains modified EUMETSAT Meteosat data" whenever the layer is on.
- **NASA GIBS** serves the GOES (NOAA, US government work) and Himawari (JMA) pictures with no restriction on use; credit appears whenever the layer is on.
- **BarentsWatch** (Norwegian Coastal Administration) is NLOD and needs a free API client; its NLOD credit appears on every ship it reports. Their open data already leaves out small fishing and leisure boats.

Aircraft and ship positions are public broadcasts (ADS-B and AIS), the same data any receiver can pick up. Marsad shows them as they are, keeps only the latest position in memory to check the next one, and does not track or store anyone's movements. There is no free, legal source of worldwide ship positions, so the ships layer says which waters it covers instead of pretending to be global.

## Configuration

All settings are environment variables; see [.env.example](.env.example).

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `TRUST_PROXY_HOPS` | `0` | Proxies in front of Marsad that you control |
| `ALLOWED_HOSTS` | any | Host names to answer to |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | unset | Serve HTTPS directly |
| `TLS_MIN_VERSION` | `TLSv1.3` | Or `TLSv1.2` for old clients |
| `HSTS` | `false` | Always on when serving HTTPS directly |
| `PERSONAL_CAMERA_ORIGINS` | unset | Origins allowed for personal cameras |
| `TFL_APP_KEY` | unset | Your TfL API key, kept on the server |
| `ENABLE_RAINVIEWER` | `false` | Show the rain radar layer (personal and educational use only) |
| `ENABLE_SHIPS` | `true` | Ships from Digitraffic (Baltic), no key needed |
| `ENABLE_NEWS` | `true` | World news headlines from GDELT, no key needed |
| `BARENTSWATCH_CLIENT_ID`, `BARENTSWATCH_CLIENT_SECRET` | unset | Add Norwegian waters; free client from barentswatch.no, scope `ais` |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_CONTACT` | unset | Turn on push alerts (all three together) |
| `PUSH_STORE_FILE` | `data/push-subscriptions.bin` | Where the encrypted subscriber list lives |
| `PUSH_MAX_SUBSCRIPTIONS` | `10000` | Cap on subscribers |
| `WINDY_WEBCAMS_KEY` | unset | Webcams worldwide from the Windy Webcams API, for every visitor (free key from api.windy.com/keys). Leave unset to have each person add their own in Settings |
| `ONTARIO511_KEY`, `ALBERTA511_KEY`, `ALASKA511_KEY`, `IDAHO511_KEY` | unset | Road cameras from those 511 services, for every visitor (free developer key from each; see above) |
| `QLDTRAFFIC_KEY` | unset | Queensland road cameras from QLDTraffic, for every visitor (key from TMR; see above) |
| `FFMPEG_PATH` | unset | Absolute path to an ffmpeg with libx264, to re-encode live video browsers cannot decode (some Maryland cameras) |
| `MARSAD_SECRET` | unset | Extra secret mixed into every server key (32+ characters). Recommended |
| `SERVER_KEY_FILE` | `data/server.key` | Random key the server makes for the audit log when `MARSAD_SECRET` is unset |
| `AUDIT_LOG` | `true` | The encrypted server audit log |
| `AUDIT_LOG_FILE`, `AUDIT_LOG_MAX_MB`, `AUDIT_LOG_KEEP` | `data/audit.log`, 10, 5 | Where it lives, when it rotates, how many old files to keep |
| `*_FILE` | unset | Read `MARSAD_SECRET`, `PUSH_VAPID_PRIVATE_KEY`, `TFL_APP_KEY`, the camera keys or the BarentsWatch pair from a file instead (Docker secrets) |
| `RATE_LIMIT_API`, `RATE_LIMIT_IMAGES`, `RATE_LIMIT_AIRCRAFT`, `RATE_LIMIT_LIVE`, `RATE_LIMIT_PUSH` | 180, 90, 40, 150, 12 | Requests per minute per client |

### Audit log

The server writes `data/audit.log` (on the `marsad-data` volume in Docker). To read it and check that nothing was removed or changed:

```
node dist/server/audit-cli.js            # every entry, oldest first
node dist/server/audit-cli.js --check    # only whether the chain is whole (exit code 2 if not)
docker compose exec marsad /nodejs/bin/node dist/server/audit-cli.js
```

It needs the same `MARSAD_SECRET`, or the `data/server.key` the server made. Keep a copy of either somewhere other than the server.

### Push alerts

Push is off until you give the server a key pair. Make one once and keep the private key secret:

```
node dist/server/vapid.js          # or: docker compose run --rm marsad dist/server/vapid.js
```

Put the three lines it prints in `.env`, with your own contact address in `PUSH_CONTACT`. Setting `MARSAD_SECRET` as well (`openssl rand -base64 48`) means the subscriber file cannot be read even by someone who has the VAPID key; set it before the first subscriber, or the existing list will need the old setup to open. In Docker the subscriber list is kept on the `marsad-data` volume. An alert goes out once per event, only for confirmed reports, only for events that happened after the server started, and never for preliminary data.

## Development

```
npm install
npm run models     # once: the image models for recognition
npm run dev        # API on :3000, app on :5173
npm test
npm run typecheck
```

Stack: TypeScript, React, MapLibre GL, Hono on Node 22, Vite, Vitest.

## Credits

Base map: OpenFreeMap © OpenMapTiles, data from OpenStreetMap contributors. Imagery from NASA GIBS. Coastlines from Natural Earth. Data from USGS, NOAA (tsunami centres and SWPC), NASA EONET, GDACS, the US National Weather Service, RainViewer, adsb.lol, The GDELT Project, EUMETSAT, NOAA GOES and JMA Himawari via NASA GIBS, Fintraffic Digitraffic, DriveBC, DGT, NYC DOT, WSDOT, Iowa DOT, Vegagerðin, the City of Toronto, NZ Transport Agency Waka Kotahi, DelDOT, Via Lietuva, the City of Austin, the City of Calgary, Seattle DOT, ODOT TripCheck, MDOT SHA CHART, Ontario 511, 511 Alberta, Alaska 511, Idaho 511, the State of Queensland (TMR), the Norwegian Coastal Administration via BarentsWatch, and the camera publishers listed above. Each keeps its own terms. Arabic type is IBM Plex Sans Arabic (SIL Open Font License).

## License

MIT © Athul Iyju Jacob
