#!/bin/bash
# Builds a double-clickable macOS launcher (Shaefer.app) for this project.
#
#   npm run launcher                  -> ~/Applications/Shaefer.app
#   bash scripts/macos/build-launcher.sh /some/dir   -> /some/dir/Shaefer.app
#
# The app starts `node server.js` in the background (logs in data/server.log,
# pid in data/server.pid) and opens the browser. Launching it again while the
# server runs offers "Abrir" or "Detener servidor".
#
# The project path, node binary and the shell PATH are baked in at build time:
# re-run this script if you move the project, switch Node versions or install
# tools in new locations (better-sqlite3 is a native module, so after switching
# Node also run `npm rebuild better-sqlite3`).
#
# Why PATH matters: apps opened from Finder get a minimal PATH
# (/usr/bin:/bin:/usr/sbin:/sbin), so the server would not find `docker`
# (/usr/local/bin), its buildx plugin or credential helpers.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DEST_DIR="${1:-$HOME/Applications}"
APP="$DEST_DIR/Shaefer.app"
NODE_BIN="$(command -v node || true)"

if [ -z "$NODE_BIN" ]; then
  echo "node not found in PATH" >&2
  exit 1
fi

mkdir -p "$DEST_DIR"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# PATH for the server: the PATH of the shell running this build, plus common
# tool locations as a fallback. Stored as a file (not sed-substituted) so
# unusual characters in PATH entries can't break the launcher script.
printf '%s' "$(dirname "$NODE_BIN"):$PATH:/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  > "$APP/Contents/Resources/path"

# App icon: square PNG with transparent background -> .icns.
# The artwork is scaled to 824px inside a transparent 1024px canvas, which is
# the standard macOS icon safe area, so it doesn't look oversized in the Dock.
ICON_SRC="$PROJECT_DIR/public/shaefer-logo-launcher.png"
if [ -f "$ICON_SRC" ]; then
  TMP_ICON="$(mktemp -d)"
  ICONSET="$TMP_ICON/Shaefer.iconset"
  mkdir -p "$ICONSET"
  sips -z 824 824 "$ICON_SRC" --out "$TMP_ICON/scaled.png" >/dev/null
  sips -p 1024 1024 "$TMP_ICON/scaled.png" --out "$TMP_ICON/master.png" >/dev/null
  for s in 16 32 128 256 512; do
    sips -z "$s" "$s" "$TMP_ICON/master.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$TMP_ICON/master.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Shaefer.icns"
  rm -rf "$TMP_ICON"
else
  echo "warning: $ICON_SRC not found, building without a custom icon" >&2
fi

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Shaefer</string>
  <key>CFBundleDisplayName</key><string>Shaefer</string>
  <key>CFBundleIdentifier</key><string>local.shaefer.launcher</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIconFile</key><string>Shaefer</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
</dict>
</plist>
PLIST

cat > "$APP/Contents/MacOS/launcher" <<'LAUNCHER'
#!/bin/bash
PROJECT_DIR="__PROJECT_DIR__"
NODE_BIN="__NODE_BIN__"

# Finder gives apps a minimal PATH; use the one captured at build time so the
# server can find docker (and buildx / credential helpers).
PATH_FILE="$(cd "$(dirname "$0")/../Resources" && pwd)/path"
if [ -f "$PATH_FILE" ]; then
  PATH="$(cat "$PATH_FILE")"
fi
export PATH

dialog() { osascript -e "$1" 2>/dev/null; }

if [ ! -x "$NODE_BIN" ]; then
  dialog "display dialog \"No se encontró Node en $NODE_BIN. Vuelve a ejecutar: npm run launcher\" buttons {\"OK\"} with icon stop with title \"Shaefer\""
  exit 1
fi

PORT="$(grep -E '^PORT=' "$PROJECT_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]"')"
PORT="${PORT:-3001}"
URL="http://localhost:$PORT"
mkdir -p "$PROJECT_DIR/data"
PIDFILE="$PROJECT_DIR/data/server.pid"
LOG="$PROJECT_DIR/data/server.log"

is_ours()   { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
responds()  { curl -s -o /dev/null --max-time 1 "$URL/api/auth/status"; }

if is_ours; then
  choice="$(dialog 'button returned of (display dialog "Shaefer ya está corriendo." buttons {"Detener servidor", "Abrir"} default button "Abrir" with title "Shaefer")')"
  case "$choice" in
    "Detener servidor")
      kill "$(cat "$PIDFILE")" 2>/dev/null
      rm -f "$PIDFILE"
      dialog 'display notification "Servidor detenido" with title "Shaefer"'
      ;;
    "Abrir") open "$URL" ;;
  esac
  exit 0
fi

# Something else (e.g. `npm run dev`) is already serving on this port: just open it.
if responds; then
  open "$URL"
  exit 0
fi

rm -f "$PIDFILE"
cd "$PROJECT_DIR" || exit 1
echo "=== $(date '+%Y-%m-%d %H:%M:%S') starting Shaefer ===" >> "$LOG"
nohup "$NODE_BIN" server.js >> "$LOG" 2>&1 < /dev/null &
echo $! > "$PIDFILE"
disown

for _ in $(seq 1 50); do
  responds && break
  is_ours || break
  sleep 0.2
done

if responds; then
  open "$URL"
else
  rm -f "$PIDFILE"
  dialog "display dialog \"No se pudo iniciar Shaefer. Revisa el log:\n$LOG\" buttons {\"OK\"} with icon stop with title \"Shaefer\""
  exit 1
fi
LAUNCHER

sed -i '' -e "s|__PROJECT_DIR__|$PROJECT_DIR|" -e "s|__NODE_BIN__|$NODE_BIN|" "$APP/Contents/MacOS/launcher"
chmod +x "$APP/Contents/MacOS/launcher"

echo "Built $APP"
echo "  project: $PROJECT_DIR"
echo "  node:    $NODE_BIN"
