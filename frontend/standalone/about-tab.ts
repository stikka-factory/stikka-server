import { el, section } from '../src/dom-helpers'
import { readStats } from './stats'
import { driver } from '#driver'
import type { PrintStats } from '../src/types'

const ROWS: Array<[string, keyof PrintStats]> = [
  ['Cats', 'printed_cats'], ['Dogs', 'printed_dogs'], ['Nametags', 'printed_nametags'],
  ['Selfies', 'printed_webcam_images'], ['Uploaded images', 'printed_uploaded_images'],
  ['No image', 'printed_without_image'], ['Total', 'printed_total'],
]

const ABOUT = `
<p>Stikka in one file: it prints to a label printer on this computer's USB port, without a server.</p>
<h2>How to print</h2>
<ol>
  ${driver.howTo.map(step => `<li>${step}</li>`).join('')}
  <li>Press <b>Load installed fonts</b> to use the fonts on this computer.</li>
  <li>Make a label and press <b>Print</b>.</li>
</ol>
<p>Needs Chrome or Edge. The cat and dog pictures need the internet.${driver.zplTab ? ' So does the preview on the ZPL tab, which sends the ZPL to labelary.com.' : ''}</p>`

export function buildAboutTab(): HTMLElement {
  const statsEl = el('div', { class: 'about-stats' })
  const render = (): void => {
    const stats = readStats()
    statsEl.innerHTML = ''
    statsEl.append(el('table', { class: 'stats-table' }, el('tbody', {}, ...ROWS.map(([name, field]) =>
      el('tr', { class: field === 'printed_total' ? 'stats-total-row' : '' },
        el('td', {}, name), el('td', { class: 'stats-count' }, String(stats[field])))))))
  }
  render()
  window.addEventListener('stikka-stats', render)
  const readme = el('div', { class: 'about-readme' })
  readme.innerHTML = ABOUT
  return el('div', { class: 'tab-content' }, section('Print Statistics', statsEl), section('About', readme))
}
