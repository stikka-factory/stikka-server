// What the page remembers: the ZPL label size and the number of copies.

export interface Label { width: number; length: number; round: boolean; copies: number; dpi: number }

const KEY = 'stikka.standalone.label'

export const label: Label = { width: 50, length: 30, round: false, copies: 1, dpi: 203 }
try { Object.assign(label, JSON.parse(localStorage.getItem(KEY) ?? '{}')) } catch { /* keep the defaults */ }

export function saveLabel(): void {
  try { localStorage.setItem(KEY, JSON.stringify(label)) } catch { /* private mode */ }
}
