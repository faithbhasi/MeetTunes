#!/bin/sh
set -eu

# PulseAudio's socket lives in $XDG_RUNTIME_DIR. It must be set HERE, in the entrypoint's own environment: the setup
# script runs as a child process, so anything it exports is lost, and then node/pactl/pacat/Chromium would look for
# the socket somewhere else ("pa_context_connect() failed: Connection refused").
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/runtime-$(id -u)}"
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
export PULSE_SERVER="${PULSE_SERVER:-unix:$XDG_RUNTIME_DIR/pulse/native}"

# After an unclean stop (e.g. the Docker host rebooting) a plain container restart keeps /tmp, so PulseAudio's old pid
# file and socket are still there. The old PID is often reused by another process, PulseAudio decides it is already
# running and exits, and the container crash-loops with "pulseaudio did not start". Xvfb's display lock goes stale
# the same way. Nothing can be running yet at this point, so clear them all.
rm -rf "$XDG_RUNTIME_DIR/pulse" "$HOME"/.config/pulse/*-runtime 2>/dev/null || true
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true

# 1. virtual audio devices (music sink -> virtual microphone)
/app/docker/pulse-setup.sh

# 2. virtual display: a real (headful) Chromium is far more compatible with meeting clients than headless
if [ "${HEADLESS:-false}" != "true" ]; then
  export DISPLAY="${DISPLAY:-:99}"
  Xvfb "$DISPLAY" -screen 0 1400x1000x24 -nolisten tcp >/dev/null 2>&1 &
  sleep 1
fi

# 3. keep yt-dlp fresh (best effort)
if [ "${YTDLP_AUTO_UPDATE:-true}" = "true" ]; then
  yt-dlp -U || echo "yt-dlp was not updated, starting with the installed version" >&2
fi

# Chromium keeps stale lock files in a persisted profile after an unclean stop
rm -f "${PROFILE_DIR:-${DATA_DIR:-/data}/profile}"/Singleton* 2>/dev/null || true

exec node /app/src/server.js
