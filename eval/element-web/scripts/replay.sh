#!/usr/bin/env bash
# usage: replay.sh <run-id>   (run from the el/ folder)
set -u
id=${1:-}; [[ $id =~ ^[0-9]+$ ]] || { echo "usage: replay.sh <numeric run-id>" >&2; exit 2; }
R=element-hq/element-web; d="runs/$id"
[ -f "$d/spectra-report/summary.md" ] && { echo "$id: already done"; exit 0; }
mkdir -p "$d/dl" "$d/blobs"
gh run download "$id" -R "$R" -p 'blob-report-*' -D "$d/dl" >/dev/null 2>&1 || { echo "$id: download failed"; exit 1; }
# Playwright e2e shards only (skip desktop blob-report-linux-*)
find "$d/dl" -name "*.zip" | grep -vE "blob-report-(linux|win|macos)" | xargs -I{} cp {} "$d/blobs/"
n=$(ls "$d/blobs" | wc -l); [ "$n" -eq 0 ] && { echo "$id: no e2e blobs"; exit 1; }
( cd "$d" && npx playwright merge-reports --config ../../merge.config.mjs blobs >merge.log 2>&1 )
( cd "$d" && npx spectra generate -r spectra-results -o spectra-report --name "element-web run $id" >gen.log 2>&1 )
rm -rf "$d/dl"
echo "$id: shards=$n $(grep -o '[0-9]* tests.*group(s)' "$d/gen.log")"
