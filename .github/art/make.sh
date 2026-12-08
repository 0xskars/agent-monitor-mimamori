#!/usr/bin/env bash
# Regenerates images/ from made-up agents (no real session titles): a copy of the plugin with
# demo-worker.ts is dev-loaded, its panel shot as Orca draws it in both themes, then composed with
# Google Chrome. macOS only: needs the Orca app and CLI, and hides Orca's window for a few seconds,
# because Orca paints the light theme only while its window is hidden.
# While working on the layouts, ART_SHOTS=<dir> keeps the panel shots there and reuses them on the
# next run, so only the composing runs again.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
art="$root/.github/art"
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
work="$(mktemp -d)"
demo="$work/plugin"
out="$work/out"
mkdir -p "$demo" "$out"

cleanup() {
  orca plugin dev unload "$demo" --json >/dev/null 2>&1 || true
  osascript -e 'tell application "System Events" to set visible of process "Orca" to true' >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

shots="${ART_SHOTS:-}"
if [ -n "$shots" ] && [ -f "$shots/outside-light.png" ]; then
  cp "$shots"/*.png "$out/"
else
rsync -a --exclude .git --exclude .orca --exclude '*.test.ts' --exclude .github --exclude images "$root/" "$demo/"
cp "$art/demo-worker.ts" "$demo/src/worker.ts"
# Its own plugin and panel id, so it never collides with an installed copy.
jq '.id = "mimamori-art" | .contributes.panels[0].id = "mimamori-art"
  | del(.contributes.statusBarItems, .contributes.hooks, .contributes.events, .icon, .cover, .screenshots)
  | .contributes.commands |= map(select(.action == null))
  | .capabilities = [{ "kind": "settings:own" }]' "$root/orca-plugin.json" > "$demo/orca-plugin.json"

# The demo copy runs only the demo worker; approve exactly the access Orca names for it.
approve="$(orca plugin dev load "$demo" --json 2>/dev/null | jq -r '.error.data.approvalFingerprint // empty' || true)"
if [ -n "$approve" ]; then orca plugin dev load "$demo" --json --approve "$approve" >/dev/null; fi

panel="$demo/src/ui/panel.ts"
cp "$panel" "$work/panel.ts"
shoot() { # <variant> <theme>
  cp "$work/panel.ts" "$panel"
  case "$1" in
    details) sed -i '' "s/expanded: new Set(),/expanded: new Set(['term_a']),/" "$panel" ;;
    outside) sed -i '' "s/outsideOpen: false/outsideOpen: true/" "$panel" ;;
  esac
  sleep 2
  orca plugin dev request "$demo" pulse.get --json >/dev/null
  sleep 1
  local result attempt
  # A panel that was just loaded or reloaded can refuse the first shot, and Orca paints the asked
  # theme only while its window is hidden; retry until the shot is in the right theme.
  for attempt in 1 2 3 4 5; do
    result="$(orca plugin shot local.mimamori-art --panel mimamori-art --width 440 --theme "$2" --out "$out/$1-$2.png" --json || true)"
    [ "$(jq -r '.ok and (.result.theme == $theme)' --arg theme "$2" <<<"$result")" = true ] && return
    osascript -e 'tell application "System Events" to set visible of process "Orca" to false' >/dev/null
    sleep 3
  done
  echo "Shot $1-$2 failed: $(jq -r '.error.message // .result.themeReason // .' <<<"$result")" >&2
  exit 1
}

# Hidden for every shot, so each one takes the theme it asks for whatever Orca shows now.
osascript -e 'tell application "System Events" to set visible of process "Orca" to false'
sleep 1
for variant in list details outside; do shoot "$variant" dark; done
for variant in list details outside; do shoot "$variant" light; done
osascript -e 'tell application "System Events" to set visible of process "Orca" to true'
if [ -n "$shots" ]; then mkdir -p "$shots" && cp "$out"/*.png "$shots/"; fi
fi

render() { # <html> <png>
  "$chrome" --headless=new --user-data-dir="$work/chrome" --no-first-run --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=1600,1000 --screenshot="$2" "file://$1" >/dev/null 2>&1
}
cp "$art/cover.html" "$out/cover.html"
render "$out/cover.html" "$root/images/cover.png"
for theme in dark light; do
  if [ "$theme" = dark ]; then base='#0e0e10' ink='#f1eee8'; else base='#f4f1ea' ink='#2a2724'; fi
  sed "s/THEME/$theme/g; s/WAVE_BASE/$base/g; s/WAVE_INK/$ink/g" "$art/hero.html" > "$out/hero-$theme.html"
  render "$out/hero-$theme.html" "$root/images/panel-$theme.png"
done
# The icon on a transparent background, drawn at 1024 and kept at 512 (Orca allows at most 256 KB).
"$chrome" --headless=new --user-data-dir="$work/chrome" --no-first-run --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=1 --window-size=1024,1024 --default-background-color=00000000 \
  --screenshot="$out/icon.png" "file://$art/icon.svg" >/dev/null 2>&1
sips -Z 512 "$out/icon.png" --out "$root/images/icon.png" >/dev/null
echo "Wrote images/cover.png, images/panel-dark.png, images/panel-light.png and images/icon.png"
