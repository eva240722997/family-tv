# Family TV

[![CI](https://github.com/eva240722997/family-tv/actions/workflows/ci.yml/badge.svg)](https://github.com/eva240722997/family-tv/actions/workflows/ci.yml)
![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![Zero npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

A video library for the house. A parent picks YouTube videos and folders on this Mac; the family page shows only
those. No ads, no Shorts, no comments, no "up next" from anyone but the parent.

It runs on a Mac at home and is reachable only from the home network (in my setup, through a small home-network
landing page at `http://home.local`).

**Stack:** Node.js 20 with zero npm dependencies · vanilla JS/HTML/CSS · yt-dlp + ffmpeg · Kotlin Android TV app ·
SwiftUI + WKWebView iPhone/iPad app · Google Cast and DIAL casting · `node:test` (33 tests, run in GitHub Actions).

## Engineering highlights

- **A ~1,300-line HTTP server with no framework and no npm packages.** It serves the pages and video files with
  HTTP range requests, runs a download-and-convert job queue (yt-dlp, ffmpeg), rescans local folders, and provides
  a PIN-protected admin API.
- **TV casting written from the protocol up** (`lib/cast.js`, ~450 lines). It finds TVs with SSDP/DIAL, opens a
  TLS socket to port 8009 and frames Google Cast v2 messages by hand (length-prefixed protobuf with JSON payloads).
  YouTube videos are handed to the TV's own YouTube app through the YouTube "lounge" remote-control API.
- **Locked down for a home network.** It binds to 127.0.0.1 behind a LAN proxy and keeps a Host-header allowlist,
  so a public website can't reach it through a family member's browser (DNS rebinding). The parent PIN is stored
  as a scrypt hash, compared in constant time and rate-limited. Admin requests need a header other sites can't
  send, links are reduced to a video id before anything runs, and child processes start without a shell.
- **One family page, three clients.** The same page runs in any browser, inside an Android TV app driven by the
  remote (Kotlin; the D-pad moves a focus ring) and inside an iPhone/iPad app (SwiftUI + WKWebView, generated
  with xcodegen). Both apps find the server on the home network by themselves.
- **Child-proof playback.** A "lock screen" mode swallows every tap and key until a two-second hold or the
  parent PIN. Hidden shelves and channels are filtered out of every place a video could appear: shelves, Up
  next, Continue watching, search and history.

## Using it

| | |
|---|---|
| Watch | `http://home.local:15230` from any device at home (`http://localhost:5230` on the Mac). On an iPad: Share → Add to Home Screen. |
| On an Android TV | The Family TV app (`android/`, see below): open it from the TV's app row and use the remote. Arrows move, OK plays and pauses, ◀ ▶ jump 10 seconds, Back goes one step out. |
| Add and arrange | The lock button on the family page, or `/manage`. It asks for the parent PIN, which you choose the first time. |
| Search YouTube | On a device unlocked with the PIN, the search bar also searches YouTube (Shorts and live streams left out); each result has "+ Add" to put it on a shelf, or can be played once without adding. Other devices search only your videos, unless you turn on "Let every device at home search" in Settings. Press Lock on the grown-ups page to lock a device again. |
| Get latest | A shelf can follow the YouTube channels its videos come from ("Follow …" under the shelf on the grown-ups page). "Get latest videos" there, "Get latest" on an unlocked family page, or `./familytv pull` adds up to 5 of the newest videos you don't have yet from each followed channel, first on the shelf. Removed videos are remembered and never pulled again. Settings can also check by itself every hour; that check only adds what a channel has uploaded since the newest video you already have. |
| Hide | "Hide shelf" takes a whole shelf off the family page, and "Hide <channel>" does the same for every video from one channel, wherever it sits and including ones that arrive later. Both are on the grown-ups page (under each shelf) and, on an unlocked device, on the family page (beside each shelf's name and under a playing video). Nothing is removed; the same button brings it back. Hidden videos are not offered anywhere on the family page: not on shelves, in "Up next", in "Continue watching", in search (the library's or YouTube's), nor as a replay link in History. |
| Lock screen | "Lock screen" under a playing video (and the lock in the player's bar) fills the screen with the video and switches off every tap and key, so small hands can't pause it, leave it or pick something else. A tap only shows the unlock button; hold it for two seconds to open the screen again. With "Ask for the PIN to unlock a locked screen" on in Settings, the button asks for the parent PIN instead (that only lifts the lock; the device does not become an unlocked one). The lock belongs to the device and survives a reload; while locked, the next video still starts by itself if that setting is on. It can't stop the device's own buttons and gestures (Home, switching apps): for that, add the iPad's Guided Access on top. |
| Cast to a TV | "Cast" under a playing video (and the cast icon in the player's bar) lists the TVs this Mac finds on the home network. Pick one and the video plays there, carrying on from where the device was; a strip along the bottom then has Pause and Stop. It works from any phone, tablet or computer, because the Mac does the casting. A YouTube video plays in the TV's own YouTube app, under whoever is signed in on the TV (so ads depend on that account); only that video is sent, plus the rest of its shelf when "start the next one" is on, and autoplay is switched off so the TV stops at the end instead of moving on to suggestions. A saved or local video plays in the TV's plain cast player, fetched from this Mac. Casts appear in History as "TV". The TV has to be on and on the same network; TVs with Chromecast built in, or with a YouTube app that answers DIAL, are found. |
| History | The menu on the left (the ☰ button) has Home, History and the shelves. History lists what was played on any device at home, newest first, with the time and the kind of device. It is kept on this Mac in `data/history.json` (the last 1000 plays); any device can read it, and only an unlocked device can clear it. |
| Local videos | Drop files into `videos/` here, or add other folders on the grown-ups page. They appear within a minute. A folder inside a folder becomes its own shelf. |
| From the terminal | `./familytv add --shelf "Cartoons" LINK…` · `./familytv add --file links.txt` · `./familytv status` · `./familytv reset-pin` |

## The two ways a YouTube video can play

**Keep a copy on this Mac** (the default). The video is fetched once with yt-dlp into `media/yt/` as H.264 + AAC
MP4, then served from this Mac like any local file. There is nothing of YouTube on screen and nothing to buffer,
it works offline, and it plays on every device. It uses disk space: roughly 100 MB for ten minutes at 1080p.
Saving copies is outside YouTube's terms of service, so keep it to videos for your own household.

**Stream from YouTube.** Nothing is saved. The video plays in YouTube's own embedded player; a shield over the
picture stops taps reaching the title, logo, end cards and "more videos", and the page's own buttons drive it.
Limits that can't be fixed from here: a device shows ads unless its browser is signed in to YouTube Premium
(Safari on iPad and iPhone keeps embedded players signed out), the maker's end cards are visible in the last
seconds, and some videos don't allow embedding at all.

Switch any video between the two from its row on the grown-ups page.

"Use my YouTube sign-in" in Settings is only for private, age-restricted or members-only videos and your own
private playlists. It reads the sign-in from the chosen browser on this Mac each time yt-dlp runs.

## Setup

```sh
./setup.sh          # once: its own yt-dlp in .venv, and a check for node, ffmpeg and deno
./familytv start    # or start it from Home Toolbox
npm test
```

YouTube changes often, and an old yt-dlp stops working (downloads fail with "403"). "Update downloader" in
Settings, or `./setup.sh` again, brings it up to date. Nothing system-wide is touched.

## How it is put together

| | |
|---|---|
| `server.js` | The whole server, no dependencies. Family pages, video files with range requests, the parent API, the download and convert queue, the folder scan. |
| `lib/util.js` | Link parsing, range parsing and the network guards, tested in `test/util.test.js`. |
| `public/` | `index.html` + `app.js` (family page and player), `manage.html` + `manage.js` (grown-ups), `app.css`. Laid out like YouTube (search bar, chips, thumbnail grid, watch page with an Up next list), with no outside fonts or files. |
| `data/` | `library.json` (shelves and videos), `settings.json` (settings and the PIN's hash), `runtime.json` (port and command-line token while running). |
| `media/` | `yt/` saved copies, `converted/` playable copies of local files browsers can't play, `thumbs/`. |
| `videos/` | The built-in folder for local videos. |
| `public/tv.js` | TV mode of the family page: a remote instead of fingers. On inside the Android TV app, or with `?tv=1` in any browser (that's how to try it on the Mac). Arrow keys move a big focus ring, a playing video fills the screen with a strip at the bottom, Back steps out. |
| `ios/` | The iPhone and iPad app (SwiftUI + WKWebView): finds Family TV (the address that worked last, home.local, then the home Wi-Fi), shows the ordinary touch page edge to edge, swipe-from-the-edge for Back, pull down to reload. The Xcode project is generated from `project.yml` with `xcodegen`. |
| `android/` | The Android TV app: one screen that finds Family TV on the home network (the address that worked last, else every address on the TV's network at port 15230) and shows the family page full screen. It passes Back and the media keys to the page and keeps the screen awake while a video plays. |

What keeps it to the family:

- It listens on 127.0.0.1. Home Toolbox forwards home-network devices to it and nobody else.
- It only answers to a home name (an address, `localhost`, `*.local`, this Mac's name), so a public website
  can't reach it through someone's browser. `FAMILYTV_TRUSTED_HOSTS=name,name` adds others.
- Changing anything needs the parent PIN (stored as a scrypt hash; five wrong tries lock it for a minute) and a
  request header other websites can't send. The two things a device does without the PIN are adding a line to the
  watch history when it plays a video, and asking whether a typed PIN is right to open a locked screen (the same
  five-tries rule applies, and a right answer unlocks nothing else).
- Casting: the Mac only talks to devices that answered its own search from a home address, never to an address a
  page sends, and a device can send a TV only what it could play itself. YouTube casts go through YouTube's
  remote-control service, the one the YouTube phone app uses to cast. `FAMILYTV_CAST=off` turns casting off.
- Links are reduced to a video or playlist id before anything is run, and programs are started without a shell.
- Files in your own folders are never deleted or changed. Removing a YouTube video deletes only its saved copy.

Local files that browsers can't play (`.mkv`, `.avi`, …) are listed with a "Make a playable copy" button, which
writes an MP4 into `media/converted/` and leaves the original alone.

If "Cast" says the Mac is not letting Family TV look for TVs: macOS asks once whether `node` may reach devices on
the home network. Allow it under System Settings → Privacy & Security → Local Network, then press "Look again".

If macOS blocks a folder you added (Movies, Downloads, Desktop and Documents are protected), allow `node` under
System Settings → Privacy & Security → Files and Folders, then press "Look again now".

## The Android TV app

```sh
cd android && ./gradlew assembleRelease            # app/build/outputs/apk/release/app-release.apk
adb connect <tv-ip>:5555 && adb install -r app/build/outputs/apk/release/app-release.apk
```

The TV first needs Developer options (Settings → Device Preferences → About → press Build seven times) and USB
debugging switched on there; the first `adb connect` asks on the TV to allow this computer. Sony's Bravia TVs
take the connection over the network once USB debugging is on.

It only works on TVs that run Android TV or Google TV (the Sony). Samsung TVs run Tizen and can't install it.
The debug build (`assembleDebug`) can be inspected from the Mac's Chrome at `chrome://inspect`; the release can't.
Streamed YouTube videos play in YouTube's embedded player inside the app, which is not signed in, so they can show ads.

## The iPhone and iPad app

```sh
cd ios && xcodegen generate
xcodebuild -project FamilyTV.xcodeproj -scheme FamilyTV -destination 'generic/platform=iOS' \
  -derivedDataPath build -allowProvisioningUpdates DEVELOPMENT_TEAM=<your team id> build
xcrun devicectl device install app --device <device> "build/Build/Products/Debug-iphoneos/Family TV.app"
```

It needs Xcode signed in to an Apple ID (Xcode → Settings → Accounts) and the device connected once by cable,
trusted, with Developer Mode on (Settings → Privacy & Security). With a free Apple ID the app stops opening after
7 days and has to be installed again; a paid developer account makes that a year. The first time, the device asks
for the developer to be trusted: Settings → General → VPN & Device Management.
Safari's Share → Add to Home Screen gives nearly the same thing without any of that.
