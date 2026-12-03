#!/usr/bin/env bash
# Installs the `orca` CLI from Orca's Linux package, pinned and checksum-verified, without the app.
set -euo pipefail

manifest="${1:-.github/orca.json}"
version="$(jq -r .version "$manifest")"
sha256="$(jq -r .sha256 "$manifest")"
deb="orca-ide_${version}_amd64.deb"
cache="${ORCA_CACHE_DIR:-$RUNNER_TEMP/orca-cache}"
root="$RUNNER_TEMP/orca"

mkdir -p "$cache"
if [ ! -f "$cache/$deb" ]; then
  curl -fsSL --retry 3 -o "$cache/$deb" "https://github.com/stablyai/orca/releases/download/v${version}/${deb}"
fi
echo "${sha256}  $cache/$deb" | sha256sum -c -

rm -rf "$root" && mkdir -p "$root"
dpkg-deb --fsys-tarfile "$cache/$deb" | tar -x -C "$root" \
  ./opt/Orca/resources/orcad-template/out \
  ./opt/Orca/resources/plugins \
  ./opt/Orca/resources/app.asar.unpacked/resources/plugins
resources="$root/opt/Orca/resources"
# The CLI looks for the test kit beside the typings; the package keeps it unpacked from the app archive.
cp "$resources"/app.asar.unpacked/resources/plugins/declarative/*.mjs "$resources/plugins/declarative/"

mkdir -p "$root/bin"
printf '#!/usr/bin/env bash\nexec node "%s" "$@"\n' "$resources/orcad-template/out/cli/index.js" > "$root/bin/orca"
chmod +x "$root/bin/orca"
echo "$root/bin" >> "$GITHUB_PATH"
echo "Orca CLI ${version} ready"
