#!/bin/sh
# Add a video background for Appearance > Background. It's converted to a 4K, 60 fps, silent HEVC MP4 that loops,
# with a still picture for the picker, and kept in data/videos/ (your machine only, never in git).
# Usage: sh scripts/add-video.sh <video file or https URL> "Name shown in the picker" [tags]
#   tags (optional, comma-separated) put it in shuffle bundles: sky forest coast mountains water desert india underwater space city
# Remove one: delete its three files (<name>.mp4 .jpg .json) from data/videos/.
set -e
[ $# -eq 2 ] || [ $# -eq 3 ] || { echo 'Usage: sh scripts/add-video.sh <video file or https URL> "Name" [tag,tag]'; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg is needed (brew install ffmpeg)"; exit 1; }
APP="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$APP/data/videos"; mkdir -p "$OUT"
SRC="$1"; NAME="$2"; TAGS="${3:-}"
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
# hardware decode and encode: 60 fps, at most 3840 wide, HEVC at a high bitrate so it looks like the original
ffmpeg -hide_banner -loglevel error -stats -y -hwaccel videotoolbox -i "$SRC" -an \
  -vf "fps=60,scale='min(3840,iw)':-2" -c:v hevc_videotoolbox -b:v 24M -maxrate 32M -bufsize 48M \
  -tag:v hvc1 -movflags +faststart "$OUT/.$ID.mp4"
mv "$OUT/.$ID.mp4" "$OUT/$ID.mp4"
ffmpeg -hide_banner -loglevel error -y -ss 8 -i "$OUT/$ID.mp4" -frames:v 1 -vf "scale=640:-2" -q:v 4 "$OUT/$ID.jpg"
# a 1440p copy for other devices (tablet, phone): about a tenth of the size, so it streams over ordinary Wi-Fi.
# All on the GPU with ffmpeg 7+ (scale_vt); older ffmpeg scales on the CPU, which is slower but gives the same file.
mkdir -p "$OUT/lite"
LITE="-c:v hevc_videotoolbox -b:v 7M -maxrate 9M -bufsize 14M -tag:v hvc1 -movflags +faststart"
ffmpeg -hide_banner -loglevel error -y -hwaccel videotoolbox -hwaccel_output_format videotoolbox_vld -i "$OUT/$ID.mp4" -an \
  -vf "scale_vt=w=2560:h=-2" $LITE "$OUT/lite/.$ID.mp4" 2>/dev/null ||
  ffmpeg -hide_banner -loglevel error -y -hwaccel videotoolbox -i "$OUT/$ID.mp4" -an -vf "scale=2560:-2" $LITE "$OUT/lite/.$ID.mp4"
mv "$OUT/lite/.$ID.mp4" "$OUT/lite/$ID.mp4"
node -e 'const t = process.argv[3].split(",").map(s => s.trim()).filter(Boolean); require("fs").writeFileSync(process.argv[1], JSON.stringify({ name: process.argv[2], ...(t.length ? { tags: t } : {}) }) + "\n")' "$OUT/$ID.json" "$NAME" "$TAGS"
[ -n "$TMP" ] && rm -f "$TMP"
echo "Added \"$NAME\" ($(du -h "$OUT/$ID.mp4" | cut -f1)). Pick it in Appearance > Background."
