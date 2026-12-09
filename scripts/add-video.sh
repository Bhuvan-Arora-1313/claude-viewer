#!/bin/sh
# Add a video background for Appearance > Background. It's converted to a 1440p, 30 fps, silent MP4 that loops,
# with a still picture for the picker, and kept in data/videos/ (your machine only, never in git).
# Usage: sh scripts/add-video.sh <video file or https URL> "Name shown in the picker"
# Remove one: delete its three files (<name>.mp4 .jpg .json) from data/videos/.
set -e
[ $# -eq 2 ] || { echo 'Usage: sh scripts/add-video.sh <video file or https URL> "Name"'; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg is needed (brew install ffmpeg)"; exit 1; }
APP="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$APP/data/videos"; mkdir -p "$OUT"
SRC="$1"; NAME="$2"
ID=$(printf '%s' "$NAME" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9]\{1,\}/-/g; s/^-//; s/-$//')
[ -n "$ID" ] || { echo "Give it a name with letters or digits"; exit 1; }
TMP=""
case "$SRC" in
  https://*) TMP="$OUT/.$ID.download"; echo "Downloading $NAME…"; curl -fL --retry 3 -C - -o "$TMP" "$SRC" ||
    # resuming a download that had already finished: fine if the sizes match
    [ "$(curl -fsIL "$SRC" | awk 'tolower($1)=="content-length:" {n=$2} END {print n+0}')" = "$(wc -c < "$TMP" | tr -d ' ')" ]
    SRC="$TMP" ;;
esac
[ -f "$SRC" ] || { echo "No such file: $SRC"; exit 1; }
echo "Converting $NAME (a few minutes for a long 4K video)…"
# hardware decode and encode; frames are dropped to 30 fps and scaled to fit 2560x1440
ffmpeg -hide_banner -loglevel error -stats -y -hwaccel videotoolbox -i "$SRC" -an \
  -vf "fps=30,scale='min(2560,iw)':-2" -c:v h264_videotoolbox -b:v 9M -maxrate 12M -bufsize 18M -profile:v high \
  -pix_fmt yuv420p -tag:v avc1 -movflags +faststart "$OUT/.$ID.mp4"
mv "$OUT/.$ID.mp4" "$OUT/$ID.mp4"
ffmpeg -hide_banner -loglevel error -y -ss 8 -i "$OUT/$ID.mp4" -frames:v 1 -vf "scale=640:-2" -q:v 4 "$OUT/$ID.jpg"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ name: process.argv[2] }) + "\n")' "$OUT/$ID.json" "$NAME"
[ -n "$TMP" ] && rm -f "$TMP"
echo "Added \"$NAME\" ($(du -h "$OUT/$ID.mp4" | cut -f1)). Pick it in Appearance > Background."
