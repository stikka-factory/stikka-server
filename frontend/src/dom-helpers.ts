// Small, framework-free DOM-builder primitives shared by every tab/panel
// builder — no app state, no API calls, just element construction.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Partial<HTMLElementTagNameMap[K]> & { [k: string]: unknown } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') (e as HTMLElement).className = v as string
    else if (k === 'style') Object.assign((e as HTMLElement).style, v)
    else (e as HTMLElement).setAttribute(k, String(v))
  }
  for (const c of children) {
    e.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return e
}

export function slider(
  label: string,
  min: number, max: number, step: number, value: number,
  onChange: (v: number) => void,
): HTMLElement {
  const id = 'slider-' + Math.random().toString(36).slice(2)
  const valDisplay = el('span', { class: 'slider-value' }, String(value))
  const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), id })
  input.addEventListener('input', () => {
    const v = parseFloat(input.value)
    valDisplay.textContent = String(v)
    onChange(v)
  })
  const row = el('div', { class: 'slider-row' },
    el('label', { for: id, class: 'slider-label' }, label),
    input,
    valDisplay,
  )
  return row
}

export function resetSlider(row: HTMLElement, value: number): void {
  const input = row.querySelector('input') as HTMLInputElement | null
  const display = row.querySelector('.slider-value') as HTMLElement | null
  if (input) input.value = String(value)
  if (display) display.textContent = String(value)
}

export function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const id = 'toggle-' + Math.random().toString(36).slice(2)
  const input = el('input', { type: 'checkbox', id })
  if (value) input.setAttribute('checked', '')
  input.addEventListener('change', () => onChange((input as HTMLInputElement).checked))
  return el('label', { class: 'toggle', for: id }, input, el('span', { class: 'toggle-text' }, label))
}

export function select<T extends string>(
  label: string,
  options: T[],
  value: T,
  onChange: (v: T) => void,
): HTMLElement {
  const sel = el('select')
  for (const opt of options) {
    const o = el('option', { value: opt }, opt)
    if (opt === value) o.setAttribute('selected', '')
    sel.append(o)
  }
  sel.addEventListener('change', () => onChange((sel as HTMLSelectElement).value as T))
  return el('div', { class: 'select-row' },
    el('label', {}, label),
    sel,
  )
}

// A bordered, collapsible section whose children are divided rows. Form
// controls and buttons passed in directly get wrapped in a row of their own,
// so they sit inset like the rest (a bare control would otherwise run edge to
// edge against the section border).
const CONTROL_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'])
export function section(title: string, ...children: HTMLElement[]): HTMLDetailsElement {
  const details = el('details')
  details.setAttribute('open', '')
  const rows = children.map(c =>
    CONTROL_TAGS.has(c.tagName) || c.classList.contains('upload-zone') ? el('div', {}, c) : c,
  )
  details.append(el('summary', { class: 'section-title' }, title), ...rows)
  return details
}

export function btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { class: cls }, label)
  b.addEventListener('click', onClick)
  return b
}
