// ── Printer links ────────────────────────────────────────────────────────────
// `#<slug>` in the URL picks a printer in every printer picker (Label, Nametag,
// ZPL), e.g. https://stikka.party/#front-desk. Matching is done on slugified
// names (lowercase, `-` instead of any special/space char), so `#my-printer-1`
// matches a printer literally named "My Printer #1". A link to a printer that
// is not online yet waits for it to show up, then is used up, so it doesn't
// override a later manual selection. Editing the hash in an open page (or
// following a link to it from the same tab) also re-applies it: the browser
// doesn't reload the page for that.

// Lowercase, dashes instead of anything else.
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

// Read before anything can change the address bar (clicking a tab replaces
// the hash), so pickers built later still see the link the page opened with.
const initialHash = window.location.hash

// A tab's name (#citizen) opens that tab instead; ui.ts says which those are.
let isTabHash: (hash: string) => boolean = () => false
export function setTabHashCheck(check: (hash: string) => boolean): void {
  isTabHash = check
}

function slugFromHash(hash: string): string | null {
  const raw = hash.replace(/^#/, '')
  if (!raw || isTabHash(raw)) return null
  let decoded = raw
  try { decoded = decodeURIComponent(raw) } catch { /* keep as is */ }
  return slugify(decoded) || null
}

export interface PrinterLink {
  // The printer the link names, if it is in `printers`; the link is then used up.
  take<T extends { name: string }>(printers: T[]): T | undefined
}

// One per printer picker. `onLink` runs when the hash changes to a printer
// link while the page is open: call take() with the picker's current list.
export function followPrinterLink(onLink: () => void): PrinterLink {
  let pending = slugFromHash(initialHash)
  window.addEventListener('hashchange', () => {
    const slug = slugFromHash(window.location.hash)
    if (!slug) return
    pending = slug
    onLink()
  })
  return {
    take(printers) {
      if (!pending) return undefined
      const match = printers.find(p => slugify(p.name) === pending)
      if (match) pending = null
      return match
    },
  }
}
