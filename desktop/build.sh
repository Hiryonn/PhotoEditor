#!/bin/sh
# Compile PhotoEditor.exe (Windows 64 bits) depuis n'importe quel système avec Go installé.
set -e
cd "$(dirname "$0")"
rm -rf app && cp -r ../app app
[ -f go.mod ] || go mod init PhotoEditor >/dev/null 2>&1
if command -v python3 >/dev/null && python3 -c "import PIL" 2>/dev/null; then python3 make_syso.py ../app/icon.png; fi
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -H windowsgui" -o ../PhotoEditor.exe .
echo "PhotoEditor.exe créé"
