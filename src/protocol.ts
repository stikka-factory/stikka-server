// Node <-> server WebSocket protocol, version 1.
//
// Every message is one JSON object sharing the envelope {v, type, id, ts}.
// Unknown fields are ignored (Zod strips them), so either side can add
// fields without bumping `v`. These schemas are the protocol's reference:
// the firmware (stikka-esp32) must match them.

import { z } from 'zod'

export const PROTOCOL_VERSION = 1

const envelope = {
  v: z.literal(PROTOCOL_VERSION),
  id: z.string().min(1).max(64),
  ts: z.string().datetime({ offset: true }),
}

// ── Shared pieces ──────────────────────────────────────────────────────────

export const PrinterInfo = z.object({
  protocol: z.string().max(32), // zpl | ql | seiko
  method: z.string().max(32), // network | serial | usb_host
  connected: z.boolean(),
  model: z.string().max(128).optional(),
  dpi: z.number().int().positive().optional(),
  // Rendering parameters the browser needs, passed through to the web app
  // unchanged. Same keys as today's MQTT status snapshot (buildStatusJson()
  // in stikka-esp32): label {width, length (mm), isRound, verticalOffset,
  // cut}; capabilities {zplCompression, qlPrintheadPx, qlInvalidateBytes,
  // qlAutoCut, qlFeedMarginDots, qlRightMarginDots, seikoMaxDots,
  // seikoDensity, seikoSpeed}.
  label: z.record(z.string(), z.unknown()).optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
})
export type PrinterInfo = z.infer<typeof PrinterInfo>

export const RollState = z.enum(['ok', 'low', 'empty'])

// Roll status comes from a sensor wired to the ESP32. Without a sensor the
// node reports {state: 'ok', source: 'default'}.
export const Roll = z.object({
  state: RollState,
  source: z.enum(['sensor', 'default']),
})
export type Roll = z.infer<typeof Roll>

export const NodeState = z.enum(['idle', 'printing', 'paused', 'error'])

export const NodeError = z.object({
  code: z.string().max(64),
  message: z.string().max(512).optional(),
})

export const NodeHealth = z.object({
  firmware: z.string().max(64).optional(),
  uptime_s: z.number().int().nonnegative().optional(),
  rssi_dbm: z.number().int().optional(),
  free_heap: z.number().int().nonnegative().optional(),
})

export const PayloadType = z.enum(['zpl', 'image', 'ql_raster', 'seiko_raster'])
export type PayloadType = z.infer<typeof PayloadType>

export const JobStatus = z.enum(['accepted', 'downloading', 'printing', 'done', 'failed'])
export type JobStatus = z.infer<typeof JobStatus>

// ── Node -> server ─────────────────────────────────────────────────────────

export const HelloMsg = z.object({
  ...envelope,
  type: z.literal('hello'),
  name: z.string().max(64).optional(),
  firmware: z.string().max(64),
  // PlatformIO environment the firmware was built from; picks the image for
  // remote updates.
  firmware_env: z.string().max(64).optional(),
  chip_id: z.string().max(32).optional(),
  // Free text shown next to the printer's name.
  details: z.string().max(100).optional(),
  // How the node wants to be located: 'auto' = Wi-Fi scan, geolocated by the
  // server; 'fixed' = the coordinates in `location`; 'off' = none.
  location_mode: z.enum(['auto', 'fixed', 'off']).optional(),
  location: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).optional(),
  printer: PrinterInfo.optional(),
})

export const StatusMsg = z.object({
  ...envelope,
  type: z.literal('status'),
  name: z.string().max(64).optional(),
  state: NodeState,
  error: NodeError.nullable().optional(),
  printer: PrinterInfo.optional(),
  roll: Roll.optional(),
  node: NodeHealth.optional(),
})
export type StatusMsg = z.infer<typeof StatusMsg>

export const JobUpdateMsg = z.object({
  ...envelope,
  type: z.literal('job.update'),
  job_id: z.string().max(64),
  status: JobStatus,
  message: z.string().max(512).nullable().optional(),
})

export const AccessPoint = z.object({
  bssid: z.string().regex(/^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/),
  rssi: z.number().int(),
  channel: z.number().int().optional(),
})
export type AccessPoint = z.infer<typeof AccessPoint>

export const WifiScanMsg = z.object({
  ...envelope,
  type: z.literal('wifi.scan'),
  aps: z.array(AccessPoint).max(30),
})

export const FirmwareUpdateStatus = z.enum(['downloading', 'flashing', 'rebooting', 'failed'])
export type FirmwareUpdateStatus = z.infer<typeof FirmwareUpdateStatus>

export const FirmwareUpdateStatusMsg = z.object({
  ...envelope,
  type: z.literal('firmware.update.status'),
  version: z.string().max(64).optional(),
  status: FirmwareUpdateStatus,
  message: z.string().max(512).nullable().optional(),
})

export const NodeMessage = z.discriminatedUnion('type', [
  HelloMsg,
  StatusMsg,
  JobUpdateMsg,
  WifiScanMsg,
  FirmwareUpdateStatusMsg,
])
export type NodeMessage = z.infer<typeof NodeMessage>

// ── Server -> node ─────────────────────────────────────────────────────────

export interface WelcomeMsg {
  type: 'welcome'
  node_id: string
  name: string
  server_time: string
  ping_interval_s: number
}

export interface JobOfferMsg {
  type: 'job.offer'
  job_id: string
  payload_type: PayloadType
  payload_encoding: 'binary'
  payload_size: number
  payload_sha256: string
  payload_url: string
  copies: number
  expires_at: string
}

export interface ConfigSetMsg {
  type: 'config.set'
  name?: string
  // Label size in mm; length 0 means endless.
  label?: { width: number; length: number }
}

// Tells the node to download an image, check its sha256, flash it to the
// next OTA slot and reboot. The node reports progress with
// firmware.update.status and confirms by reconnecting with the new version in
// its hello.
export interface FirmwareUpdateMsg {
  type: 'firmware.update'
  version: string
  url: string
  sha256: string
  size: number
}

export interface StatusRequestMsg {
  type: 'status.request'
}

export type ServerMessage = WelcomeMsg | JobOfferMsg | ConfigSetMsg | StatusRequestMsg | FirmwareUpdateMsg

export function envelopeFor<T extends ServerMessage>(msg: T): T & { v: number; id: string; ts: string } {
  return { v: PROTOCOL_VERSION, id: crypto.randomUUID(), ts: new Date().toISOString(), ...msg }
}
