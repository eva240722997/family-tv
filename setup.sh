#!/usr/bin/env bash
# One-time setup: gives Family TV its own up-to-date yt-dlp (in .venv, nothing system-wide changes) and
# checks for the two programs it needs beside it. Safe to run again; it then just updates yt-dlp.
set -euo pipefail
cd "$(dirname "$0")"

missing=0
for tool in node python3 ffmpeg ffprobe deno; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing: $tool   (brew install ${tool/ffprobe/ffmpeg})"
    missing=1
  fi
done
[ "$missing" = 0 ] || { echo "Install what is missing, then run ./setup.sh again."; exit 1; }

[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/python -m pip install --quiet --upgrade --disable-pip-version-check "yt-dlp[default]"
echo "yt-dlp $(.venv/bin/yt-dlp --version) is ready."
mkdir -p videos
echo "Start Family TV from Home Toolbox, or with ./familytv start"
