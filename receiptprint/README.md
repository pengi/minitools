# receiptprint

Two userscripts that print on an Epson TM-T88VI receipt printer through its
built-in ePOS-Print service.

- `keep-list.user.js`: prints the unchecked items of the open
  [Google Keep](https://keep.google.com/) list.
- `ica-recipe.user.js`: prints the recipe on an
  [ICA](https://www.ica.se/recept/) recipe page.

Both scripts send raw ESC/POS bytes as hex in the `<command>` element of a
SOAP request over HTTP. The code page is set to PC858, so å, ä, ö and other
Western European letters print. No driver, print server or other software is
needed. Requests go through the userscript manager (`GM_xmlhttpRequest`): a
plain page request from an `https://` page to a LAN `http://` address is
blocked as mixed content and by CORS. `@connect *` in a script header can be
replaced with the printer's host to restrict the script to that host.

## Install

Needs a userscript manager in the browser: Tampermonkey, Violentmonkey or
Greasemonkey 4.

```
./install.sh              # print install steps, open both scripts
./install.sh --uninstall  # print removal steps
```

Open each `.user.js` file in the browser; the userscript manager shows its
install page. For a `file://` URL the extension needs **Allow access to file
URLs** (browser extension settings). Alternatively, drag the files onto the
extension's dashboard. Reload the target pages afterwards.

Each script installs separately and stores its own printer address.

To uninstall, delete the scripts `Google Keep list → receipt printer (Epson
TM-T88VI)` and `ICA recipe → receipt printer (Epson TM-T88VI)` in the
extension's dashboard.

## Printer setup

1. Open the printer's Web Config (`http://<printer address>/` in a browser).
2. Under **ePOS-Print**, select **Enable** and save. The printer restarts.
3. Keep the device ID `local_printer` (the default); the scripts send to it.

The first print opens a prompt for the printer address: `192.168.1.50`,
`printer.lan`, `192.168.1.50:8008`, or a full `http://` / `https://` URL. An
address without a scheme gets `http://`. The userscript manager stores the
address across sessions. The Tampermonkey menu entry **Set printer
address…** changes it.

On the first print Tampermonkey asks whether the script may connect to the
printer's host; allow it (`Always allow`).

## keep-list.user.js

While a list note is open in Keep, a **Receipt** button sits at the bottom
right of the page. A click prints directly; Shift+click shows a text preview
instead. The receipt holds the title in double size and bold (when the note
has one), a rule, then one `[ ] item` line per unchecked item, two spaces of
indent per level, word-wrapped at 42 columns with a hanging indent, then a
cut. Checked items and empty items are not printed. Text notes get no button.

### Usage

1. Open a list note in Keep.
2. Click **Receipt** to print. The list is read at the click.
3. Shift+click, or the Tampermonkey menu entry **Preview receipt**,
   shows the receipt as text without printing. Click the preview to close it.

The button shows `Printing…` while sending (`Building…` for a preview) and
`✔ Printed` on success.

### Limitations

- Keep has no public DOM contract and obfuscates its class names. The script
  finds the open list through ARIA roles (`role="checkbox"`,
  `aria-checked`), `contenteditable` and element geometry only. A Keep
  redesign can still break detection; then the button no longer appears.
- A row is the nearest ancestor of a checkbox that holds that checkbox and an
  editable text on the same line. Item level is the rank of the checkbox's
  left edge among all visible rows; edges less than 8 px apart count as one
  level.
- Only visible rows are read. Checked items in a collapsed "checked items"
  section do not affect the levels.
- With the list composer ("Take a note", list mode) open on the main page and
  no note open, the composer's list is printed.
- The code page is PC858. Characters outside it, including emoji, print as
  `?`.
- The line width assumes 80 mm paper and Font A (42 columns, 21 for the
  title). For 58 mm paper set `COLS` to 32 in the script.
- The printer must be reachable from the browser's machine; there is no
  queue or retry.

## ica-recipe.user.js

On recipe pages (`https://www.ica.se/recept/<name>-<id>/`) a **Receipt**
button sits at the bottom right of the page. Other `/recept/` pages, such as
lists, get no button.

### Usage

1. Open a recipe page.
2. Click **Receipt** to print.
3. Shift+click, or the Tampermonkey menu entry **Preview receipt**,
   shows the receipt as text without printing. Click the preview to close it.

The button shows the same states as in `keep-list.user.js`.

### Receipt layout

1. Title in double size and bold, centred.
2. Yield and total time on one line, for example `4 servings | 30 min`.
3. `INGREDIENTS`: one `[ ]` line per ingredient, grouped under the page's
   sub-headings (for example `Marinad`) in bold.
4. `METHOD`: numbered steps, separated by blank lines.
5. `TIPS`: tip lines, when the page has any.
6. QR code with the recipe URL, then the URL as text, then a cut.

### Limitations

- The recipe data comes from the page's schema.org `Recipe` JSON-LD block
  (`application/ld+json`). A page without it cannot be printed.
- Ingredient groups and tips are read from the rendered page and rely on the
  Swedish headings `Ingredienser` and `Gör så här`, and on the Swedish phrases
  that end the tips section (`STOP` in the script). A change to ica.se
  markup or wording drops the groups or tips; the ingredients and steps still
  print.
- Servings are labelled `servings` only when the page gives a bare number;
  other yield text prints as on the page.
- The code page is PC858. Characters outside it, including emoji, print as
  `?`.
- The line width assumes 80 mm paper and Font A (42 columns). For 58 mm paper
  set `COLS` to 32 in the script.
- The printer must be reachable from the browser's machine; there is no
  queue or retry.

## Errors

A failure opens an alert with a message of the form
`[error code]: description`.

Both scripts:

| Message | Cause |
|---|---|
| `[config error]: Missing printer address` | The address prompt was cancelled. |
| `[network error]: Cannot reach printer at <url>` | Printer off, wrong address, or the userscript manager blocked the host. |
| `[network error]: Timeout, printer at <url>` | No reply within 20 s. |
| `[printer error]: HTTP <n>, ePOS-Print possibly disabled in printer settings` | The printer answered with a status other than 200; ePOS-Print is probably disabled. |
| `[printer error]: Print rejected: <code>` | Printer reply `success="false"`, for example `EPTR_COVER_OPEN`. The `: <code>` part is omitted when the reply has no code. |

`keep-list.user.js`:

| Message | Cause |
|---|---|
| `[keep error]: Missing unchecked items` | All items checked or empty. |
| `[keep error]: Missing open list` | List note closed before the click. |

`ica-recipe.user.js`:

| Message | Cause |
|---|---|
| `[recipe error]: Missing schema.org Recipe block (application/ld+json)` | The page has no `Recipe` JSON-LD block. |
| `[recipe error]: Missing ingredients in Recipe data` | The `Recipe` block has no `recipeIngredient`. |
| `[recipe error]: Missing instructions in Recipe data` | The `Recipe` block has no `recipeInstructions`. |
