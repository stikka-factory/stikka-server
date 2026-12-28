// Tabs this build leaves out: Citizen isn't wanted here, and Map, Admin and
// Add printer need a stikka-server. main.ts hides them.
export const buildCitizenTab = (..._args: unknown[]): HTMLElement => document.createElement('div')
export const buildMapTab = () => ({ root: document.createElement('div'), hasMarkers: () => false, refresh() {}, show() {} })
export const buildSettingsTab = (..._args: unknown[]): HTMLElement => document.createElement('div')
export const buildESP32FlasherTab = (): HTMLElement => document.createElement('div')
