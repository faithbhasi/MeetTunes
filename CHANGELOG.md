# Changelog

All notable changes to MeetTunes. Each release is a git tag (`v0.1.0`, `v0.2.0`, ...), so any earlier
version can be viewed or run with `git checkout v0.1.0`, and compared with
`git diff v0.1.0 v0.2.0`. Format follows [Keep a Changelog](https://keepachangelog.com/).

## [0.5.6] - 2026-12-31

### Fixed
- **Zoom: "showed no raw-audio option to select".** Zoom's web client can open a small audio panel that only shows
  *Noise removal (default)*; its other settings are behind **Open all settings**, which the bot never clicked. It now
  goes through that button to the Audio settings and looks for *Browser built-in noise suppression* / *Original sound
  for musicians* there. Not yet confirmed in a real Zoom meeting.
- The "Controls seen" list in the notice is no longer cut off at 500 characters (now 1500).

### Tests
- Unit tests drive the Zoom routes through a copy of that panel.

## [0.5.5] - 2026-12-31

### Added
- Every merge to `main` publishes the image as `ghcr.io/faithbhasi/meettunes:latest` (amd64), so
  `docker compose pull && docker compose up -d` updates without building. Pull requests build it without publishing.

## [0.5.4] - 2026-12-31

### Fixed
- **yt-dlp was never updated at container start.** `yt-dlp -U` replaces its own file, but that file was in
  `/usr/local/bin`, owned by root, while the container runs as `mt`. The update failed every time and the error was
  hidden, so the version stayed the one from the image build. An old yt-dlp can end in "no audio received". It now
  lives in `/opt/yt-dlp`, owned by `mt`, and the result of the update is written to the container log.

### Tests
- Unit test checks that `mt` owns the yt-dlp folder and that a failed update is logged.

## [0.5.3] - 2026-12-18

### Fixed
- **Container crash-looped with "pulseaudio did not start" after the Docker host rebooted.** A plain container restart
  keeps `/tmp`, so PulseAudio's old pid file and socket from the unclean stop were still in `$XDG_RUNTIME_DIR/pulse`;
  the old PID was reused by another process, PulseAudio thought it was already running and exited. The entrypoint now
  clears PulseAudio's runtime files, and Xvfb's display lock (which goes stale the same way), before starting them.
  Recreating the container (`docker compose up -d --force-recreate`) also cleared it, which is why it only showed up
  after reboots.

### Tests
- Unit test checks the entrypoint removes the stale PulseAudio and Xvfb files before starting them.

## [0.5.2] - 2026-12-02

### Fixed
- **Zoom still delivered only vocals (no bass, no instruments).** Zoom's web client has no "Original sound" mode; per
  Zoom's own instructions its Audio Profile offers *Zoom background noise removal* (default, strips everything but
  voice) or *Browser built-in noise suppression*. After joining, the bot now opens Audio settings -> Audio ->
  Background noise suppression and picks **Browser built-in noise suppression**; MeetTunes keeps the browser's own
  suppression off, so nothing processes the audio. The Settings window is found through its sidebar (General / Video /
  Audio / Statistics / About) because the footer also has an "Audio" button that must never be clicked.
- New route step `{ label, choose }` picks an option whether it is shown as radio buttons (Zoom's real layout), a native
  `<select>` or a custom dropdown, and ignores hidden duplicates of the label.

### Tests
- The mock now reproduces Zoom's real Settings layout (sidebar list items without ARIA roles + radio buttons) plus a
  custom dropdown and a native select; e2e 62 -> 65.

## [0.5.1] - 2026-12-02

### Added
- **Zoom "Microphone modes" support (fixes thin music / no bass).** Zoom's own "Noise removal: Auto" treats music as
  noise. After joining, the bot follows routes to **Original sound for musicians** (microphone menu, or
  More/Audio menu -> Settings -> Audio tab -> the radio; scoped to the settings dialog so the footer "Audio" (mute)
  button is never clicked), closes the dialog again and makes sure it is still unmuted. Routes are data
  (`musicMode.paths`), so they can be fixed through `SELECTORS_FILE` without code.
- When no route completes, the UI notice lists the controls the bot could see where it stopped, and
  `GET /api/debug/ui` returns the clickable controls on the page, so a stale route can be corrected from facts.
- **Fidelity test:** tones from 40 Hz to 8 kHz through the whole chain (player, mixer, PulseAudio, the meeting's
  microphone) arrive at the same level, with a silence control. The bass is not lost on MeetTunes' side.

## [0.5.0] - 2026-12-02

### Fixed
- **Leave left a "ghost" participant.** The bot closed its browser without the meeting being told it left (the old
  bot stayed listed, muted, next to the new one). Leave now behaves like a person: it reveals the auto-hiding toolbar,
  clicks Leave, clicks the confirmation (Zoom's "Leave Meeting", or any "Leave" button in a dialog/menu), checks that
  the call UI is gone (retrying once) and waits a moment so the client can tell the server, and only then closes the
  browser. The log says whether the leave was clean. Tests: auto-hiding toolbar + confirmation, and a confirmation
  dialog with differently-named buttons (fails without the generic-dialog fallback).

### Added
- **Music mode ("original sound for musicians") for every app** (`MUSIC_MODE`, default on): (1) voice processing off
  in the browser (already so), plus voice isolation off, 48 kHz stereo; (2) for WebRTC clients (Meet, Teams, Webex,
  Slack) the Opus SDP is rewritten to stereo, 256 kbit/s, no DTX - verified against a real `RTCPeerConnection` in
  Chromium; (3) best effort: the client's own original-sound / music-mode switch is turned on when found (Zoom's audio
  menu is opened for it). The UI chat panel reports the outcome. The in-app switch could not be checked against real
  Zoom/Webex/Teams pages.

## [0.4.0] - 2026-12-02

Second round of fixes from the real Zoom meeting (audio worked, chat reading and Leave did not, bot joined muted).

### Fixed
- **Chat commands typed in Zoom were still not read.** I cannot see Zoom's real markup, so chat reading no longer relies
  on it: a second, independent reader looks at the page's *visible text* every 1.5 s (`CHAT_POLL_MS`) for lines that
  start with the command prefix, including inside open shadow roots. The in-page observer stays the primary reader (it
  knows the sender); a counter guarantees each command runs exactly once even when both readers see it, and never
  replays history. Commands from the text reader have no sender, so `COMMAND_ALLOWLIST` cannot match them.
- **Self-test:** ~8 s after joining the bot checks that it can see its own greeting in the page; if not, the UI chat
  panel shows a "Chat check" notice. `GET /api/debug/chat` returns what each frame can see.
- **Leave button did not leave.** (1) Every page operation shared one lock without a timeout, so one hung call blocked
  Leave forever: operations now time out (20 s) and Leave waits at most ~3 s for the lock before clicking directly.
  (2) A browser that would not close left the session stuck in "Leaving": closing is bounded to 6 s, then the
  Chromium processes are killed; pressing Leave again forces it. (3) Zoom's "Leave Meeting" confirmation is now clicked.
- **Joined muted.** Pre-join "Unmute" is clicked on Zoom's preview, and after joining the bot keeps clicking Unmute
  until the button is gone (verified, up to ~8 s), then falls back to Zoom's Alt+A shortcut only if the Unmute button is
  still visibly there. Un-muting when music starts is verified the same way. A host who mutes the bot on purpose is
  still respected.

### Tests
- Unit tests 105 -> 113; e2e 52 -> 56 (shadow-DOM chat read once, both readers once, self-test, Leave with a wedged
  lock). The shadow-DOM test fails with the text reader disabled, so it really exercises it.

## [0.3.3] - 2026-12-02

Found on a real Zoom meeting with the Docker image.

### Fixed
- **No audio in Docker ("pa_context_connect() failed: Connection refused").** PulseAudio's socket lives in
  `$XDG_RUNTIME_DIR`, which `pulse-setup.sh` exported only inside its own process. The app then looked for the socket
  somewhere else and the meeting heard nothing. `docker/entrypoint.sh` now exports it (and `PULSE_SERVER`) itself, so
  node, `pactl`, `pacat` and Chromium all find the same server. Reproduced and verified through the real entrypoint:
  before `audio.ok = false` with exactly that error, after `audio.ok = true`.
- **The bot could send chat messages but never read them (commands typed in Zoom were ignored).** When a platform's
  message *container* selector still matched but its *text* selector had gone stale, the generic fallback skipped the
  text as "already handled" and nothing was reported. The fallback now skips only messages the selectors really
  extracted.
- **`#play <link>` lost its link in the generic fallback**: chat clients split a line into several inline elements and
  only the first fragment (`#play`) was reported. The whole visible line is now reported. A sender is taken from the
  platform's sender selector when it matches.
- A one-time warning is logged when the generic fallback is in use, so stale selectors are visible.

### Tests
- Unit tests: 100 -> 105 (4 observer regressions for the above, 1 entrypoint guard).

## [0.3.2] - 2026-12-02

### Fixed
- **Docker build failed** at `useradd -m -u 1001 mt` because the Playwright base image already has a user with
  UID 1001. The `mt` user now gets any free UID (nothing depends on a specific one: PulseAudio's runtime dir uses
  `id -u`, and ownership is set by name).

## [0.3.1] - 2026-12-02

### Added
- `MEETTUNES_BIND` in `docker-compose.yml` / `.env`: set `0.0.0.0` to reach the UI from other machines on your
  network without editing the tracked compose file (default stays `127.0.0.1`).
- README section for LAN use (password requirement, plain-HTTP note) and memory sizing (~1 GB, cap 2 GB).
- `docker-compose.override.yml` is git-ignored, so local overrides never block `git pull`.

## [0.3.0] - 2026-12-02

### Changed
- **Default web UI port is now 7007** (was 3000, which many dev tools use). Changed in the app (`PORT`), the
  Docker image, `docker-compose.yml`, the README, the security notes and the tests. The compose file still
  publishes on `127.0.0.1` only; the host-side port can be changed with `MEETTUNES_PORT` in `.env`.
  Upgrading: open `http://localhost:7007`; if you set `PORT=3000` yourself nothing changes for you.

## [0.2.0] - 2026-10-08

### Security
- **Fixed an SSRF guard bypass through IPv6.** Addresses such as `http://[::ffff:127.0.0.1]/`,
  `[::ffff:169.254.169.254]`, NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`), `::a.b.c.d` and site-local
  `fec0::/10` were treated as public, so a meeting participant could aim the bot at loopback services or
  cloud metadata. IPv6 is now parsed into bytes and any embedded IPv4 address is checked; Teredo, multicast,
  unique-local, link-local and unparsable forms are refused. (`docs/SECURITY.md` #21)
- `POST /api/queue/add-track` now runs the same URL guard up front instead of only at play time.

### Fixed
- Fractional or otherwise non-integer queue positions (`remove`, `move`, `play`) are rejected instead of
  throwing an internal `Cannot read properties of undefined` error; the API no longer silently plays track 1
  for an out-of-range index.
- **Chat messages could be lost silently when the meeting client closes its chat panel** (greeting or command
  reply never appeared, nothing logged). Typing into a panel that has just closed does not raise an error, so the
  retry logic never ran. Sending now checks that the input is still visible before and the text is gone after
  sending, clears leftovers before each attempt, reopens the panel by polling instead of fixed 1.7 s of sleeping,
  fails fast (1.5 s) on vanished elements, and tries up to 4 times. The "chat panel closes itself repeatedly"
  scenario failed ~1 run in 3 before and passed 15 of 15 after.
- `add-track` no longer accepts negative or absurd durations (they broke the progress bar).

### Tests
- Unit tests: 96 -> 99 (IPv6 SSRF regression, public IPv6 still allowed, player index validation).

## [0.1.0] - 2026-10-07

First release.

### Added
- Joins Zoom, Teams, Google Meet, Webex and Slack huddle links as a browser guest (Playwright + Chromium) and
  plays music into the meeting through a virtual microphone (PulseAudio).
- Web UI: join form with display name, full transport controls (play/pause, next, previous, skip, stop, seek by
  dragging the progress bar, volume, mute, loop, shuffle), queue management, search, local library upload,
  chat view and a Live view of the bot's browser.
- Chat commands (`#play`, `#pause`, `#next`, `#previous`, `#mute`, `#volume 30`, `#search`, `#queue`, ...)
  with allow-list, rate limiting and a configurable prefix.
- Docker image and `docker-compose.yml`; optional `UI_PASSWORD`.
- Hardening (20 findings, see `docs/SECURITY.md`), 96 unit tests and 52 real-browser end-to-end tests.
