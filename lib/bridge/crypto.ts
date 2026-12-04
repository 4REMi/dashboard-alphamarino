import { createHash, createHmac, createPrivateKey, createPublicKey, sign, timingSafeEqual, type KeyObject } from "crypto"

// Criptografía de la compuerta del WP Bridge. SIN "use server" a propósito.
//
// - El Dashboard FIRMA (Ed25519) lo que le dice al plugin: quién tiene acceso y
//   qué zip puede instalar. El plugin trae grabada la llave pública y rechaza
//   cualquier respuesta sin firma válida: nadie puede fingir ser el Dashboard.
// - El plugin AUTENTICA (HMAC-SHA256) lo que le manda al Dashboard con la llave
//   secreta que generó al registrarse (bridge_sites.secret).
//
// La llave privada sale de BRIDGE_SIGNING_SEED (32 bytes en base64, variable de
// entorno en Vercel). Nunca se guarda en la base ni en el repo.

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")
export const MAX_CLOCK_SKEW_S = 300

let cached: { seed: string; priv: KeyObject; pub: Buffer } | null = null

function keys() {
  const seedB64 = process.env.BRIDGE_SIGNING_SEED
  if (!seedB64) throw new Error("BRIDGE_SIGNING_SEED no está configurado")
  if (cached?.seed === seedB64) return cached
  const seed = Buffer.from(seedB64, "base64")
  if (seed.length !== 32) throw new Error("BRIDGE_SIGNING_SEED debe ser de 32 bytes en base64")
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" })
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32)
  cached = { seed: seedB64, priv, pub }
  return cached
}

/** Llave pública en base64 (32 bytes): la que se graba en el plugin. */
export function bridgePublicKey(): string {
  return keys().pub.toString("base64")
}

/** Firma Ed25519 en base64 sobre el texto exacto. */
export function bridgeSign(message: string): string {
  return sign(null, Buffer.from(message, "utf8"), keys().priv).toString("base64")
}

/** Respuesta firmada: el plugin verifica la firma sobre `payload` tal cual. */
export function signedPayload(data: unknown): { payload: string; signature: string } {
  const payload = JSON.stringify(data)
  return { payload, signature: bridgeSign(payload) }
}

/** Texto que firma el Dashboard para autorizar un zip del plugin. */
export function releaseMessage(version: string, sha256: string): string {
  return `amd-bridge-release:${version}:${sha256}`
}

export const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")

/** Texto canónico que firma el plugin en cada petición al Dashboard. */
export function canonicalRequest(ts: string, nonce: string, method: string, path: string, body: string): string {
  return [ts, nonce, method.toUpperCase(), path, sha256Hex(body)].join("\n")
}

export function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message).digest("hex")
}

/** Compara dos textos hex sin filtrar tiempo. */
export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex")
  const bb = Buffer.from(b, "hex")
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb)
}
