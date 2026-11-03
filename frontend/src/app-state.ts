// The single AppState instance, shared (by reference) across every tab/panel
// builder module. Reassigned once, from initApp() in ui.ts; every other
// module only ever mutates its properties.
import type { AppState } from './types'

export let state: AppState

export function setAppState(s: AppState): void {
  state = s
}
