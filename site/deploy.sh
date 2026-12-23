#!/usr/bin/env bash
# dist/teslim içindeki paketleri ve siteyi yayınlar: bash site/deploy.sh kullanici@sunucu [ssh seçenekleri]
# Paketler değişmediyse başına SADECE_SAYFA=1 yaz.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=$1; shift
DEST=/opt/ortakizle/website; P=dist/teslim; OUT=dist/site
V=$(node -p "require('./package.json').version")
EXE=OrtakIzle-Kurulum-$V.exe; APK=OrtakIzle-$V.apk; ARM=OrtakIzle-Mac-arm64-$V.dmg; X64=OrtakIzle-Mac-x64-$V.dmg
mkdir -p "$OUT"; cp site/telefon.png build/icon.png "$OUT/"
ARGS=(-e "s/{{V}}/$V/g"); SUMS=
for k in EXE APK ARM X64; do
  f=${!k}; h=$(sha256sum < "$P/$f" | cut -c1-64); SUMS+="$h  $f"$'\n'
  ARGS+=(-e "s/{{SHA_$k}}/$h/" -e "s/{{SIZE_$k}}/$(( ($(stat -c%s "$P/$f") + 500000) / 1000000 ))/")
done
sed "${ARGS[@]}" site/index.html > "$OUT/index.html"
ssh "$@" "$HOST" "mkdir -p $DEST/.yeni"
pids=()
[ -n "${SADECE_SAYFA:-}" ] || for f in "$EXE" "$APK" "$ARM" "$X64"; do scp -q "$@" "$P/$f" "$HOST:$DEST/.yeni/" & pids+=($!); done
for p in ${pids[@]+"${pids[@]}"}; do wait "$p"; done
scp -q "$@" "$OUT"/{index.html,icon.png,telefon.png} "$HOST:$DEST/.yeni/"
printf %s "$SUMS" | ssh "$@" "$HOST" "cd $DEST/.yeni && { [ -n '${SADECE_SAYFA:-}' ] || sha256sum -c -; } && chmod 644 * && mv -f * .. && cd .. && rmdir .yeni && ls -la"
