## Overview

Webservice to remotely print on label printers spread all over the galaxy with the power of IoT and AI (buzzwords for investors).

## How to print stuff

1. Pick a printer at the top of the **Label** tab. Printers that are offline are hidden. Each one is listed by name, with its serial and details (where it is, what it is for).
2. Make a label:
   - **Image:** get a cat, a dog, a webcam shot, or upload your own. Crop, rotate, and adjust levels, contrast and dithering until the preview looks right.
   - **Text overlay:** add as many text lines as you like, each with its own font, size, alignment, offset and rotation.
   - **Barcode:** QR, Code128, Aztec or DataMatrix, placed anywhere on the label.
3. Hit **Print**. The job goes to the server, which hands it to the printer.

Other tabs:

| Tab | What it does |
|---|---|
| Nametag | "HELLO my name is" labels with a name and an optional second line |
| ZPL | ZPL for Zebra printers from a template: each printer's own (Admin > Printers) or the site's default. `$Name$` placeholders become input fields; with a CSV (header = variable names) it prints one label per row, and the preview shows the first row |
| Map | Printers on a map, for those with coordinates |
| About | This page, plus the print statistics |
| Add printer | Flash a board, commission it over USB (AT) and pair it |
| Fonts | Upload fonts to use on labels |
| Admin | Admin only, in sub-tabs: **Site** (title, visible tabs, themes, statistics, password), **Printers** (rename, delete, pin location, ZPL template, update firmware), **Logs** (the last 1000 server log lines, filterable by printer and level), **Templates** (the default ZPL template) |

Each tab has a link: `#nametag`, `#citizen`, `#zpl`, `#map`, `#about`, `#add-printer`, `#fonts`, `#admin` (e.g. `https://stikka.party/#citizen`). The address bar follows the open tab, so it can be copied from there. Any other `#name` preselects the printer with that name.

## Architecture

* One central server hosts this web app and keeps the settings, known printers, fonts and statistics in a database.
* Each printer has an ESP32 connected to it.
* The ESP32 dials **out** to the server over a secure WebSocket, so nothing has to be opened at the printer's site.
   1. A printer reports its status to the server. While it is connected it shows up in the printer list.
   2. Print jobs are queued on the server and offered to the printer, which downloads the payload and prints it.
   3. A printer that stops answering is marked offline. An admin can delete offline printers in Admin > Printers.

### Supported boards

- ESP32-S3 DevKitC-1 N16R8 ([AliExpress example](https://www.aliexpress.com/item/1005012092039320.html)), the recommended one: enough RAM for images. Firmware build `esp32-s3-n16r8`.
- ESP32-S3 N8R2, with less RAM. Firmware build `esp32-s3-n8r2`.

### Supported printers

| Printer | Method | Description |
|---|---|---|
| Zebra / ZPL | Network | Printer connected to the same network as the ESP32 (not recommended) |
| Zebra / ZPL | USB | Printer connected to the USB-B port of the printer |
| Brother QL | USB | Printer connected to the USB-B port of the printer |
| Seiko SLP | USB | Printer connected to the USB-B port of the printer |

### ESP32 Firmware

Firmware source: [github.com/stikka-factory/stikka-esp32](https://github.com/stikka-factory/stikka-esp32), a WebUI-configurable firmware for the ESP32-S3 N16R8 module that connects it to this server.

## Printer setup

### Add a new printer

Everything happens on the **Add printer** tab, in a Chromium-based browser (Chrome, Edge).

1. On the ESP32 board there are 2 open solder jumpers, they need to be bridged.
2. Connect the board's USB port named **COM** to your computer.
3. **Flash the firmware.** In *1. Flash the firmware* pick the build for your board (`esp32-s3-n16r8` or `esp32-s3-n8r2`) and press **Flash Stikka Firmware**.
4. **Commission it.** In *Commission over USB (AT)* fill in the form:
   - **Wi-Fi network** and **password** (empty for an open network).
   - **Printer name** (optional) and **details** (optional free text, such as "2nd floor, lab"), which are shown in the printer lists.
   - **Location:** *Automatic* (the server locates the printer from nearby Wi-Fi, repeated on every restart), *Fixed coordinates* (`47.3769, 8.5417`) or *None*.
   - **Printer type**, plus host and port for a network printer.
   - **Resolution, label width and label length** (optional; length 0 means endless).
   - **Admin password** for the printer's own web page (optional).
5. Press **Connect and commission…** and choose the board's serial port. When asked, hold the board's **BOOT** button for 10 seconds until its LED shows config mode. The page then sends all settings, requests a pairing code and enters it for you, and reports *Done: the printer is paired and online* once it has connected.

The printer now shows up in the printer lists, and its name is kept.

**Without the form:** *Add a Printer* at the bottom of the tab gives a one-time pairing code (valid once, 15 minutes). If the ESP32 can't join a known Wi-Fi network it makes its own, named `Stikka-XXXXXX` (password `stikkaesp32`, web page at `1.2.3.4`). Connect to it, pick the Wi-Fi network and printer type, and enter the code with this server's address. The printer's web page is then reachable under `<name>.local` (slugified: **Test_Brother** becomes `test-brother.local`).

### Updating the printer

An admin can update a connected printer remotely from **Admin > Printers**. The printer downloads the new firmware, checks it, flashes it and reconnects; running prints finish first. Printers on firmware too old to report its build need one update over USB or through the Firmware tab on the ESP32 WebUI (download firmware.bin from the Add printer tab). Pairing the same board again keeps its name and statistics.

### Removing a printer

A printer that has gone offline stays in the list of known printers. An admin can delete it in **Admin > Printers**, which also revokes its access.
