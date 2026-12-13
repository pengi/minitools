#!/bin/sh
# Install the receiptprint userscripts. Usage: ./install.sh [--uninstall]
# The scripts live in the browser's userscript manager, so this only prints
# the steps and opens the script files.
set -e

SRC=$(cd "$(dirname "$0")" && pwd)

if [ "$1" = "--uninstall" ]; then
    cat <<EOT
To remove the receiptprint userscripts:
  1. Open the dashboard of the userscript manager (Tampermonkey,
     Violentmonkey or Greasemonkey).
  2. Delete the scripts
     "Google Keep list → receipt printer (Epson TM-T88VI)" and
     "ICA recipe → receipt printer (Epson TM-T88VI)".
EOT
    exit 0
fi

cat <<EOT
To install the receiptprint userscripts:
  1. Install Tampermonkey, Violentmonkey or Greasemonkey 4 in the browser.
  2. Open these files in that browser; the userscript manager shows an
     install page for each:
       $SRC/keep-list.user.js
       $SRC/ica-recipe.user.js
     For a file:// URL the extension needs "Allow access to file URLs"
     (browser extension settings).
     Alternatively, drag the files onto the extension's dashboard.
  3. Reload https://keep.google.com/ and the ICA recipe pages.
EOT

# xdg-open picks the handler by MIME type and opens .js in a text editor.
for b in sensible-browser x-www-browser; do
    if command -v "$b" >/dev/null 2>&1; then
        "$b" "file://$SRC/keep-list.user.js" >/dev/null 2>&1 &
        "$b" "file://$SRC/ica-recipe.user.js" >/dev/null 2>&1 &
        break
    fi
done
