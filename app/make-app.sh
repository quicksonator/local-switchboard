#!/bin/zsh
# Builds "Local Switchboard.app": a real Mac app (its own window and Dock icon) that shows the chat window. No browser involved.
# Run again after moving the project folder, or after changing app/main.swift.
set -e
ROOT=${0:A:h:h}; APP="${1:-/Applications}/Local Switchboard.app"
BIN=$(mktemp -d)/LocalSwitchboard
swiftc -O "$ROOT/app/main.swift" -o "$BIN" -framework Cocoa -framework WebKit
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/LocalSwitchboard"
cat > "$APP/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Local Switchboard</string>
<key>CFBundleDisplayName</key><string>Local Switchboard</string>
<key>CFBundleIdentifier</key><string>local.switchboard.app</string>
<key>CFBundleExecutable</key><string>LocalSwitchboard</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$(<$ROOT/VERSION)</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>SBRoot</key><string>$ROOT</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
P
[[ -f $ROOT/app/icon.icns ]] && cp "$ROOT/app/icon.icns" "$APP/Contents/Resources/icon.icns"
codesign --force --deep -s - "$APP" 2>/dev/null || true
touch "$APP"; print "Built $APP"
