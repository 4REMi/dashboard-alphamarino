// Corre en el MUNDO DE LA PÁGINA de WhatsApp Web (world: "MAIN",
// document_start). WhatsApp descarga y descifra cada nota de voz en el
// navegador y la reproduce desde un blob: — solo aquí se puede leer ese audio.
//
// Cómo se captura una nota de voz (lo pide content/whatsapp.js):
//   1. El content script manda { __amxWa: "arm", id }, espera { __amxWa:
//      "armed" } y entonces da clic al botón de reproducir de ese mensaje.
//   2. Mientras está "armado", el siguiente play() de un <audio>/<video> se
//      silencia, se lee su src (blob:) y se pausa enseguida.
//   3. Se regresa { __amxWa: "audio", id, base64, mime } (o { error }).
// El audio solo sale del navegador hacia el dashboard propio, para transcribirlo.

;(() => {
  if (window.__amxWaMain) return
  window.__amxWaMain = true

  let armed = null // { id, timer }

  const reply = (msg) => window.postMessage({ __amxWa: "audio", ...msg }, "*")

  const toBase64 = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).split(",")[1] || "")
      r.onerror = () => reject(r.error)
      r.readAsDataURL(blob)
    })

  async function grab(el, id) {
    try {
      let src = el.currentSrc || el.src
      if (!src) {
        await new Promise((r) => { el.addEventListener("loadstart", r, { once: true }); setTimeout(r, 3000) })
        src = el.currentSrc || el.src
      }
      if (!src) throw new Error("WhatsApp no expuso el audio")
      const blob = await (await fetch(src)).blob()
      if (!blob.size) throw new Error("El audio llegó vacío")
      reply({ id, base64: await toBase64(blob), mime: blob.type || "audio/ogg" })
    } catch (e) {
      reply({ id, error: e?.message || String(e) })
    }
  }

  const origPlay = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (...args) {
    if (!armed) return origPlay.apply(this, args)
    const { id, timer } = armed
    armed = null
    clearTimeout(timer)
    const wasMuted = this.muted
    this.muted = true
    const p = origPlay.apply(this, args)
    // Pausar en cuanto arranca: WhatsApp ve un play/pause normal y su UI queda bien.
    Promise.resolve(p).catch(() => {}).finally(() => setTimeout(() => {
      try { this.pause(); this.currentTime = 0 } catch {}
      this.muted = wasMuted
    }, 60))
    grab(this, id)
    return p
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.data?.__amxWa !== "arm") return
    const id = String(e.data.id || "")
    if (armed) clearTimeout(armed.timer)
    armed = {
      id,
      // Si en 25 s no hubo play (audio sin descargar, botón no encontrado…), se desarma.
      timer: setTimeout(() => {
        if (armed?.id === id) { armed = null; reply({ id, error: "No se pudo reproducir la nota de voz (¿sigue descargándose?)" }) }
      }, 25_000),
    }
    // postMessage es asíncrono: el content script espera este aviso antes de dar clic a reproducir.
    window.postMessage({ __amxWa: "armed", id }, "*")
  })
})()
