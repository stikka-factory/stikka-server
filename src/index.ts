import { loadConfig } from './config.js'
import { buildApp } from './server.js'

const config = loadConfig()
const { app } = await buildApp(config)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} received, shutting down`)
    void app.close().then(() => process.exit(0))
  })
}

await app.listen({ port: config.PORT, host: config.HOST })
