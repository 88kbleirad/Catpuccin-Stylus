#!/usr/bin/env bash
set -euo pipefail

# CI and local Linux reference runs use the same official static faces.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
curl -fsSL https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-NF-CN.zip -o maple.zip
echo 'af913b6322905348b3f50e4397fedc35b3a880db5effcce7969003051dcd3e94  maple.zip' | sha256sum -c -
unzip -q maple.zip LICENSE.txt MapleMono-NF-CN-{Regular,Bold,Italic}.ttf
grep -F 'SIL Open Font License, Version 1.1' LICENSE.txt
for style in Regular Bold Italic; do
  face="MapleMono-NF-CN-$style"
  names=$(fc-scan -f '%{family}|%{style}|%{postscriptname}' "$face.ttf")
  echo "$names"
  [[ "$names" == "Maple Mono NF CN|$style|$face" ]]
done
dest="${XDG_DATA_HOME:-$HOME/.local/share}/fonts/maple-nf-cn-v7.9"
install -d "$dest"
install -m 644 LICENSE.txt ./*.ttf "$dest/"
fc-cache -f "$dest"
fc-list 'Maple Mono NF CN' -f '%{file} %{postscriptname}\n'
