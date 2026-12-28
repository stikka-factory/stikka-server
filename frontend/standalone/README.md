# Single-file Stikka (printing over USB)

The app as one HTML file that runs from disk in Chrome or Edge and prints with
WebUSB, without stikka-server: `zpl.html` for ZPL printers, `ql.html` for
Brother QL (which reads the loaded roll from the printer).

    npm run build:standalone

writes both into `../../stikka-lokaal/` (the repositories side by side). The
printer-specific code is in `printers/`.

It is built from `../src`. The files here only replace what needs the server
(see `SWAP` in `vite.config.ts`). Left out: the 40c3 Citizen, Map, Admin and Add printer tabs.
