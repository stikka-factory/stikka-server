// src/ui.ts only reads these for the Map tab, which this build leaves out.
export const getServerPrinterEntries = (): never[] => []
export const onServerPrintersChanged = (_listener: () => void): (() => void) => () => {}
