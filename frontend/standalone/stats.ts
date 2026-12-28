// Print statistics, kept in this browser.

import type { ImageSourceKind, PrintStats } from '../src/types'

const KEY = 'stikka.standalone.stats'

const FIELD: Record<ImageSourceKind, keyof PrintStats> = {
  cat: 'printed_cats',
  dog: 'printed_dogs',
  nametag: 'printed_nametags',
  webcam: 'printed_webcam_images',
  upload: 'printed_uploaded_images',
  none: 'printed_without_image',
}

export function readStats(): PrintStats {
  const stats: PrintStats = {
    printed_total: 0, printed_cats: 0, printed_dogs: 0, printed_nametags: 0,
    printed_uploaded_images: 0, printed_webcam_images: 0, printed_without_image: 0,
  }
  try { Object.assign(stats, JSON.parse(localStorage.getItem(KEY) ?? '{}')) } catch { /* start over */ }
  return stats
}

export function countPrint(kind: ImageSourceKind): void {
  const stats = readStats()
  stats.printed_total++
  stats[FIELD[kind]]++
  try { localStorage.setItem(KEY, JSON.stringify(stats)) } catch { /* private mode */ }
  window.dispatchEvent(new Event('stikka-stats'))
}
