// Flax 服务端入口：加载环境变量配置并启动 HTTP 服务。
import { createFlaxServer } from './app'
import { loadConfig } from './config'

const config = loadConfig()
const app = createFlaxServer(config)

const addr = await app.listen()
console.log(
  `Flax Server listening on ${addr.url} (storage=${config.storage.kind}, dataDir=${config.dataDir}, auth=${config.password ? 'password' : 'off'})`
)

let closing = false
const shutdown = async (signal: string) => {
  if (closing) return
  closing = true
  console.log(`Received ${signal}, shutting down...`)
  await app.close()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
