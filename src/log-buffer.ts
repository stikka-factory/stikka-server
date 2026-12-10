// The last log lines, kept in memory for the Admin > Logs view. The logger
// writes every line to stdout (journald keeps the full history) and to this
// buffer, which is lost on restart.

export interface LogEntry {
  seq: number
  time: number
  level: 'info' | 'warn' | 'error'
  msg: string
  printer?: string
}

const LEVELS: Record<number, LogEntry['level']> = { 30: 'info', 40: 'warn', 50: 'error', 60: 'error' }

export class LogBuffer {
  private entries: LogEntry[] = []
  private seq = 0

  constructor(private readonly capacity = 1000) {}

  // A pino destination: one JSON object per line.
  write(chunk: string): void {
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue
      let rec: Record<string, unknown>
      try {
        rec = JSON.parse(line)
      } catch {
        continue
      }
      const level = LEVELS[Number(rec.level)]
      if (!level) continue
      let msg = typeof rec.msg === 'string' ? rec.msg : ''
      const err = rec.err as { message?: unknown } | undefined
      if (err && typeof err.message === 'string' && !msg.includes(err.message)) msg += msg ? `: ${err.message}` : err.message
      this.entries.push({
        seq: ++this.seq,
        time: typeof rec.time === 'number' ? rec.time : Date.now(),
        level,
        msg,
        ...(typeof rec.printer === 'string' ? { printer: rec.printer } : {}),
      })
    }
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
  }

  // Entries newer than `after` (a seq from an earlier call), oldest first.
  // `last` lets a client notice the server restarted: it is then below `after`.
  since(after = 0): { entries: LogEntry[]; last: number } {
    return { entries: after > 0 ? this.entries.filter(e => e.seq > after) : [...this.entries], last: this.seq }
  }
}
