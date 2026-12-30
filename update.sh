#!/bin/sh
# Build tokpull.app and install it in /Applications.
#
#   ./update.sh              build, install, and open the app again if it was open
#   ./update.sh --open       build, install, and always open the app
#   ./update.sh --no-open    install and leave the app closed
#   ./update.sh --release    use full release optimization for a smaller app
#
# The script runs without prompts, so an agent can use it after a change.
# It stops on the first error. A failed build leaves the installed app as it was.
# Settings and data in ~/Library/Application Support/dev.tokpull.desktop stay.

set -eu

APP_NAME=tokpull
TARGET="/Applications/$APP_NAME.app"
OPEN=auto
PROFILE=local
for arg in "$@"; do
  case "$arg" in
    --release) PROFILE=release ;;
    --open) OPEN=yes ;;
    --no-open) OPEN=no ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "update.sh: unknown argument: $arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")"
PATH="$HOME/.bun/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
for tool in bun cargo; do
  command -v "$tool" >/dev/null || { echo "update.sh: $tool is not in PATH" >&2; exit 2; }
done

echo "==> Install packages"
bun install --frozen-lockfile

echo "==> Build ($PROFILE)"
if [ "$PROFILE" = release ]; then
  bun run tauri build --bundles app
else
  bun run tauri build --bundles app -- --profile "$PROFILE"
fi
BUILT="target/$PROFILE/bundle/macos/$APP_NAME.app"
[ -d "$BUILT" ] || { echo "update.sh: the build did not make $BUILT" >&2; exit 1; }

RUNNING=no
if pgrep -xq tokpull-app; then
  RUNNING=yes
  echo "==> Quit the running app"
  osascript -e "tell application id \"dev.tokpull.desktop\" to quit" >/dev/null 2>&1 || true
  # A sync in progress stops at the next check. Wait up to 15 s, then force it.
  i=0
  while pgrep -xq tokpull-app && [ $i -lt 30 ]; do sleep 0.5; i=$((i + 1)); done
  pkill -x tokpull-app 2>/dev/null || true
fi

echo "==> Install $TARGET"
# Copy beside the target first, then swap, so a failed copy keeps the old app.
STAGING="/Applications/.$APP_NAME.app.new"
rm -rf "$STAGING"
ditto "$BUILT" "$STAGING"
rm -rf "$TARGET"
mv "$STAGING" "$TARGET"
# A local build has no quarantine flag; remove one in case a copy added it.
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true

VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$TARGET/Contents/Info.plist")
echo "==> Installed $APP_NAME $VERSION ($(git rev-parse --short HEAD 2>/dev/null || echo "no git"))"

if [ "$OPEN" = yes ] || { [ "$OPEN" = auto ] && [ "$RUNNING" = yes ]; }; then
  echo "==> Open the app"
  open "$TARGET"
fi
