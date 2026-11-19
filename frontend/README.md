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
| Raw ZPL | Send hand-written ZPL to a Zebra printer |
| Cable Label | Two-line labels for cables, wrapped around the cable. The two lines are put into a ZPL template |
| Map | Printers on a map, for those with coordinates |
| About | This page, plus the print statistics |
| Add printer | Flash a board, commission it over USB (AT) and pair it |
| Fonts | Upload fonts to use on labels |
| Settings | Admin only, in sub-tabs: **Site** (title, visible tabs, themes, statistics, password), **Printers** (rename, delete, pin location, update firmware) and **Templates** (the Raw ZPL example and the Cable Label template) |

## Architecture

* One central server hosts this web app and keeps the settings, known printers, fonts and statistics in a database.
* Each printer has an ESP32 connected to it.
* The ESP32 dials **out** to the server over a secure WebSocket, so nothing has to be opened at the printer's site.
   1. A printer reports its status to the server. While it is connected it shows up in the printer list.
   2. Print jobs are queued on the server and offered to the printer, which downloads the payload and prints it.
   3. A printer that stops answering is marked offline. An admin can delete offline printers in Settings > Printers.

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

1. On the ESP32 board there are 2 open solder jumpers, they need to be bridged.
2. Connect to the USB port named **COM** for flashing.
3. Flash the ESP using the **Add printer** tab of this app, choosing the build for your board. The same tab can commission the board over USB (Web Serial, Chromium browsers): enter the Wi-Fi, printer and location details, hold BOOT for 10 s when asked, and it sends the AT settings and a pairing code for you.
4. If the ESP32 isn't connected to a known network, it makes its own named `Stikka-XXXXXX`.
5. Connect to it using the password `stikkaesp32`.
6. The WebUI is on IP `1.2.3.4`. It leads you through the setup process:
   - Pick the Wi-Fi network. After setting the WLAN or changing the printer type the ESP32 restarts.
   - Get a **pairing code** with the *Add a Printer* button in the Add printer tab and enter it together with this server's address. Codes work once and expire after 15 minutes.
7. Give the printer a name, and optionally *details* (free text such as "2nd floor, lab"), which are shown in the printer lists. The name is kept when the printer pairs.
   - *Location* is coordinates only: `auto` (the default, looked up from a Wi-Fi scan taken on every restart), fixed coordinates, or off. An admin can also pin a printer on the map.
8. The ESP32 WebUI is reachable under `<name>.local` (slugified: **Test_Brother** becomes `test-brother.local`).

### Updating the printer

An admin can update a connected printer remotely from **Settings > Printers**. The printer downloads the new firmware, checks it, flashes it and reconnects; running prints finish first. Printers on firmware too old to report its build need one update over USB or through the Firmware tab on the ESP32 WebUI (download firmware.bin from the Add printer tab). Pairing the same board again keeps its name and statistics.

### Removing a printer

A printer that has gone offline stays in the list of known printers. An admin can delete it in **Settings > Printers**, which also revokes its access.
