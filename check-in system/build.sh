#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

NAME="Check-In Kiosk"
rm -rf build dist "$NAME.dmg"

.venv/bin/python export_pin.py

.venv/bin/pyinstaller --noconfirm --windowed --name "$NAME" \
  --osx-bundle-identifier com.local.checkinkiosk \
  --icon assets/AppIcon.icns \
  --add-data "web:web" \
  --collect-submodules keyring \
  app.py

STAGE=$(mktemp -d)
cp -R "dist/$NAME.app" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "$NAME" -srcfolder "$STAGE" -ov -format UDZO "$NAME.dmg"
rm -rf "$STAGE"
echo "Built: $(pwd)/$NAME.dmg"
