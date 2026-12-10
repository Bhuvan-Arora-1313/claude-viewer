#!/bin/sh
# Publish a new version of Claude Viewer:   sh scripts/release.sh 1.2.0
# First add a section at the top of CHANGELOG.md:   ## 1.2.0 — Short name (YYYY-MM-DD)   with "- what changed" lines.
# This sets the version in package.json, commits, tags v1.2.0, pushes, and makes a GitHub release with those notes
# (if the gh CLI is installed). Copies cloned from GitHub then see "Update available" with the notes.
set -e
cd "$(dirname "$0")/.."
V="$1"
echo "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "usage: sh scripts/release.sh <major.minor.patch>"; exit 1; }
if git rev-parse -q --verify "refs/tags/v$V" >/dev/null; then echo "v$V already exists"; exit 1; fi
TOP=$(grep -m1 -E '^## ' CHANGELOG.md || true)
echo "$TOP" | grep -Eq "^## v?$V( |$)" || { echo "Add a \"## $V — Name ($(date +%F))\" section at the top of CHANGELOG.md first"; exit 1; }
NAME=$(echo "$TOP" | sed -E 's/^## v?[0-9.]+ *//; s/^(—|–|-) *//; s/ *\([0-9-]+\) *$//')
NOTES=$(awk -v v="$V" '/^## /{ if (p) exit; if ($0 ~ "^## v?" v "( |$)") { p = 1; next } } p' CHANGELOG.md)
node -e "const fs=require('fs'),p=JSON.parse(fs.readFileSync('package.json','utf8'));p.version='$V';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n')"
git add package.json CHANGELOG.md
git diff --cached --quiet || git commit -q -m "v$V — $NAME"
git tag -a "v$V" -m "v$V — $NAME"
git push -q
git push -q origin "v$V"
if command -v gh >/dev/null 2>&1; then
  printf '%s\n' "$NOTES" | gh release create "v$V" --title "v$V — $NAME" --notes-file - >/dev/null && echo "GitHub release v$V published"
fi
echo "Released v$V — $NAME"
