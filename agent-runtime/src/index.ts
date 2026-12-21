import http from "node:http"
import { timingSafeEqual } from "node:crypto"
import QRCode from "qrcode"
import { config } from "./config.js"
import { startGateway, stopGateway, wa } from "./gateway.js"
import { log } from "./log.js"
import { runnerState, startRunner } from "./runner.js"

// Un solo servicio en Railway: gateway de WhatsApp + runner de agentes +
// un servidor HTTP mínimo:
//   GET /health          → estado (Railway lo usa como health check)
//   GET /qr?token=…      → QR para vincular el número (protegido)

function tokenOk(given: string | null): boolean {
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(config.adminToken)
  return a.length === b.length && timingSafeEqual(a, b)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost")
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true, whatsapp: wa.status, me: wa.me, runner: runnerState() }))
    return
  }
  if (url.pathname === "/qr") {
    if (!tokenOk(url.searchParams.get("token"))) { res.writeHead(401).end("No autorizado"); return }
    if (!wa.qr) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(`Sin QR pendiente. Estado de WhatsApp: ${wa.status}`); return }
    const png = await QRCode.toBuffer(wa.qr, { width: 360, margin: 2 })
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" })
    res.end(png)
    return
  }
  res.writeHead(404).end()
})

server.listen(config.port, () => log.info({ port: config.port }, "agent-runtime escuchando"))
await startGateway()
startRunner()

// Railway apaga la versión vieja con SIGTERM en cada deploy. Sin esto, el
// proceso moría con error y Railway mandaba un correo de «Deployment
// crashed» aunque todo estuviera bien. Se cierra WhatsApp (sin desvincular)
// y el servidor, y se sale con 0.
let shuttingDown = false
function shutdown(signal: string): void {
  if (shuttingDown) return
  shuttingDown = true
  log.info({ signal }, "apagando agent-runtime")
  stopGateway()
  server.close()
  setTimeout(() => process.exit(0), 1_500).unref()
}
process.on("SIGTERM", () => shutdown("SIGTERM"))
process.on("SIGINT", () => shutdown("SIGINT"))
