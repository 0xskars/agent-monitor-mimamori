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
# The standalone CLI resolves both typings and the test kit from its own template.
template="opt/Orca/resources/orcad-template"
dpkg-deb --fsys-tarfile "$cache/$deb" | tar -x -C "$root" \
  "./$template/out" \
  "./$template/resources/plugins"

mkdir -p "$root/bin"
printf '#!/usr/bin/env bash\nexec node "%s" "$@"\n' "$root/$template/out/cli/index.js" > "$root/bin/orca"
chmod +x "$root/bin/orca"
echo "$root/bin" >> "$GITHUB_PATH"
echo "Orca CLI ${version} ready"
