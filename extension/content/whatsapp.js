// Piloto de WhatsApp Web: escucha notas de voz y lee mensajes del chat
// abierto y, según el TIPO de ese chat (cliente, prospecto, equipo,
// proveedor u otro; guardado en el dashboard), propone pasos: tareas / notas
// de bitácora / actualizar o completar tareas (clientes, equipo, proveedores)
// o su venta en el dashboard (prospectos: un clic, sin formulario), más una
// respuesta. En ventas los datos y el próximo paso se guardan solos (con
// Deshacer) y etapa, precio y cierre se aprueban; lo demás se aprueba o edita
// (salvo con el autopiloto encendido, que crea lo seguro solo). Avisa cuando una
// tarea del chat se terminó para decírselo al cliente. Un chat nuevo pregunta
// «¿Qué es este chat?» con una sugerencia. La 📥 Bandeja (sobre la lista de
// chats) junta lo que te toca en todo el número.
// Backend: /api/extension/inbox* (lib/inbox/*). Guía: docs/agent-guides/piloto-whatsapp.md
//
// Interfaz (v0.12): un panel acoplado a la derecha (WhatsApp se encoge para
// dejarle lugar; no tapa chats ni mensajes) que se pliega a un riel con
// contadores. Sin chat abierto muestra la 📥 Bandeja; con un chat, lo que toca
// ahora (mensajes nuevos → Procesar, por aprobar, avisos al cliente, ficha de
// ventas, lo que sabe el piloto). Configuración, resultado, aprobar, avisos y
// «últimos días» se abren dentro del panel con «←». En las burbujas: 🤖✓ en lo
// ya usado (al pasar el mouse: qué generó) y la transcripción bajo las notas de
// voz usadas. «Elegir mensajes» pone casillas (Shift+clic = rango); lo elegido
// se procesa y lo ya usado alrededor va como contexto. Lo usado vive en el
// dashboard (whatsapp_messages), no en el navegador.
//
// WhatsApp no tiene API para esto: se lee el DOM. Lo que depende de su
// estructura está junto en SEL, rows(), senderLabel(), isMine(), playBtn(),
// chatJid(), metaOf(), parseDate(), readRows() y placeBadges(); si WhatsApp
// cambia algo, se ajusta ahí.
//
// Dos formatos de WhatsApp Web conviven:
//  - Viejo: data-id = "true|false_<jid>_<mensaje>[_<participante>]" (trae chat,
//    dirección y autor).
//  - Nuevo (dic 2026): data-id = solo el id del mensaje. El autor sale de la
//    etiqueta oculta de cada burbuja (<span aria-label="Calixto Serna:"> o
//    "You:"/"Tú:"), y como el chat no expone su número, se identifica por su
//    nombre ("name:<nombre>").

;(() => {
  if (window.__AMX_WA) return
  window.__AMX_WA = true
  const { send, toast } = window.__AMX

  // ── Lo que depende del DOM de WhatsApp ─────────────────────────
  const SEL = {
    header: "#main header",
    title: '#main [data-testid="conversation-info-header-chat-title"]',
    row: "#main [data-id]",
    text: ".copyable-text[data-pre-plain-text]",
    body: ".selectable-text",
    composer: '#main footer [contenteditable="true"]',
    listItem: '#pane-side [role="listitem"], #pane-side [role="row"]',
    unread: /no le[ií]do|unread/i,
    play: [
      'button[aria-label*="play voice" i]',
      'button[aria-label*="reproducir" i]',
      'button[aria-label^="play" i]',
      '[data-icon="audio-play"]',
      '[data-icon="ptt-play"]',
      '[data-icon*="audio-play"]',
    ].join(","),
    voice: '[data-testid="ptt_audio_body"], [data-testid="audio-play"]',
    // Etiqueta oculta con el autor de cada burbuja ("Calixto Serna:", "You:").
    sender: 'span[aria-label$=":"]',
    self: /^(you|tú|tu|usted|yo|você|vous)$/i,
  }
  const MAX_BATCH = 15
  const MAX_DONE = 2000
  const MAX_REVIEW_MESSAGES = 800 // igual que el servidor
  const MAX_REVIEW_AUDIOS = 60    // cada nota se reproduce en silencio para leerla: ~1-3 s c/u
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  const chatName = () => {
    const t = document.querySelector(SEL.title)?.textContent?.trim()
    if (t) return t
    const h = document.querySelector(SEL.header)
    if (!h) return ""
    const span = [...h.querySelectorAll('span[dir="auto"]')].find((s) => s.textContent.trim())
    return (span?.textContent || h.querySelector("[title]")?.getAttribute("title") || "").trim()
  }

  // Filas de mensajes de nivel superior (las citas internas no cuentan).
  const OLD_ID = /^(true|false)_/
  const rows = () =>
    [...document.querySelectorAll(SEL.row)].filter((el) =>
      el.dataset.id && !el.parentElement?.closest("[data-id]") &&
      (OLD_ID.test(el.dataset.id) || /^conv-msg-/.test(el.dataset.testid || "") || el.querySelector('[data-testid="msg-container"]')))

  // Autor según la etiqueta oculta de la burbuja ("" si no la tiene).
  const senderLabel = (el) => (el.querySelector(SEL.sender)?.getAttribute("aria-label") || "").replace(/:\s*$/, "").trim()

  // ¿Lo mandé yo? Formato viejo por el prefijo; nuevo por la etiqueta "You:",
  // la colita de salida o, al final, de qué lado de la pantalla está la burbuja.
  function isMine(el) {
    const id = el.dataset.id
    if (OLD_ID.test(id)) return id.startsWith("true_")
    const label = senderLabel(el)
    if (label) return SEL.self.test(label)
    if (el.querySelector('[data-testid="tail-out"]')) return true
    if (el.querySelector('[data-testid="tail-in"]')) return false
    const main = document.querySelector("#main")?.getBoundingClientRect()
    const b = (el.querySelector('[data-testid="msg-container"]') || el).getBoundingClientRect()
    return !!main && b.left + b.width / 2 > main.left + main.width / 2
  }

  // Botón de reproducir de una nota de voz (no el de velocidad).
  function playBtn(el) {
    const hit = [...el.querySelectorAll(SEL.play)].find((b) => !/speed|velocidad/i.test(b.getAttribute("aria-label") || ""))
    if (hit) return hit
    const icon = [...el.querySelectorAll("svg title")].find((t) => /play-arrow|audio-play|ptt-play/i.test(t.textContent || ""))
    return icon?.closest("button,[role=button]") || null
  }
  const isVoice = (el) => !!(el.querySelector(SEL.voice) || playBtn(el))

  // "[10:32, 4/12/2026] Juan: " (solo lo tienen los mensajes con texto).
  function metaOf(el) {
    const meta = el.querySelector(SEL.text)?.getAttribute("data-pre-plain-text") || ""
    const m = meta.match(/^\[([^\]]+)\]\s*(.*?):\s*$/)
    return m ? { at: m[1], sender: m[2] } : null
  }

  // Grupos: el data-id es "false_<grupo>@g.us_<mensaje>_<participante>@c.us" (o @lid).
  // Formato nuevo: grupo si hablan dos o más personas que no soy yo.
  const isGroupChat = () => {
    const all = rows()
    if (all.some((el) => el.dataset.id.includes("@g.us"))) return true
    if (all.some((el) => OLD_ID.test(el.dataset.id))) return false
    const others = new Set(all.filter((el) => !isMine(el)).map(senderLabel).filter(Boolean))
    return others.size > 1
  }
  const participantOf = (id) => {
    const last = id.split("_").pop() || ""
    return last.includes("@") && !last.endsWith("@g.us") ? last : null
  }

  // "10:32, 4/12/2026" → [4, 12, 2026]. El orden día/mes depende del idioma
  // de WhatsApp (no del de Chrome), así que se deduce de las fechas del chat.
  const dateParts = (at) => {
    const m = at && at.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
    return m ? [+m[1], +m[2], +m[3] < 100 ? +m[3] + 2000 : +m[3]] : null
  }
  function detectDayFirst(ats) {
    const all = ats.map(dateParts).filter(Boolean)
    if (all.some((p) => p[0] > 12)) return true
    if (all.some((p) => p[1] > 12)) return false
    const last = all[all.length - 1]
    if (!last) return !/^en-US/i.test(navigator.language)
    // Ambiguo (p. ej. 4/12): la lectura que no queda en el futuro y está más cerca de hoy.
    const now = Date.now() + 86_400_000
    const df = new Date(last[2], last[1] - 1, last[0]).getTime()
    const mf = new Date(last[2], last[0] - 1, last[1]).getTime()
    if (df <= now && mf > now) return true
    if (mf <= now && df > now) return false
    return Math.abs(now - df) <= Math.abs(now - mf)
  }
  function parseDate(at, dayFirst) {
    const p = dateParts(at)
    if (!p) return null
    return dayFirst ? new Date(p[2], p[1] - 1, p[0]) : new Date(p[2], p[0] - 1, p[1])
  }

  // Lee filas con el contexto de todo lo cargado: el nombre de cada
  // participante (en grupos, las notas de voz no traen autor) y la fecha
  // (los mensajes sin texto toman la del mensaje anterior).
  function readRows(els) {
    const all = rows()
    const names = new Map()
    const dates = new Map()
    let lastDate = null
    const metas = all.map(metaOf)
    const dayFirst = detectDayFirst(metas.map((m) => m?.at))
    for (const [i, el] of all.entries()) {
      const meta = metas[i]
      const p = participantOf(el.dataset.id)
      if (meta?.sender && p) names.set(p, meta.sender)
      lastDate = parseDate(meta?.at, dayFirst) || lastDate
      dates.set(el.dataset.id, lastDate)
    }
    const group = isGroupChat()
    return els.map((el) => {
      const id = el.dataset.id
      const mine = isMine(el)
      const label = mine ? "" : senderLabel(el)
      const meta = metaOf(el)
      const p = participantOf(id)
      const date = dates.get(id) || null
      // La hora de envío es la ÚLTIMA hora de la burbuja (la primera puede ser la duración del audio).
      const time = [...el.innerText.matchAll(/\b\d{1,2}:\d{2}(?:\s?[ap]\.?\s?m\.?)?/gi)].pop()?.[0] || ""
      // Fecha sin ambigüedad (AAAA-MM-DD): WhatsApp la escribe d/m o m/d según su idioma.
      const day = date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : ""
      const hour = meta?.at?.split(",")[0]?.trim() || time
      const at = [hour, day].filter(Boolean).join(", ") || meta?.at || null
      const sender = mine ? "Yo" : meta?.sender || label || (group ? names.get(p) || (p && /@c\.us$/.test(p) ? `+${p.split("@")[0]}` : "Alguien del grupo") : chatName())
      return { id, el, mine, sender, at, date, text: el.querySelector(SEL.body)?.innerText?.trim() || "", voice: isVoice(el) }
    })
  }

  // ── Captura de audio (con content/whatsapp-main.js) ────────────
  const waiting = new Map()
  window.addEventListener("message", (e) => {
    if (e.source !== window || !["audio", "armed"].includes(e.data?.__amxWa)) return
    const w = waiting.get(e.data.id)
    if (!w) return
    if (e.data.__amxWa === "armed") return w.armed()
    waiting.delete(e.data.id)
    if (e.data.error) w.reject(new Error(e.data.error))
    else w.resolve({ base64: e.data.base64, mime: e.data.mime })
  })

  function captureAudio(row) {
    return new Promise((resolve, reject) => {
      const btn = playBtn(row.el)
      if (!btn) return reject(new Error("No encontré el botón de reproducir"))
      const click = () => (btn.closest("button,[role=button]") || btn).click()
      waiting.set(row.id, { resolve, reject, armed: click })
      window.postMessage({ __amxWa: "arm", id: row.id }, "*")
    })
  }

  // Identidad del chat abierto. Formato viejo: el jid (2ª parte del data-id,
  // "false_<jid>_<mensaje>…"), que no cambia aunque cambie el nombre. Formato
  // nuevo: WhatsApp ya no lo expone, así que se usa "name:<nombre del chat>".
  const chatJid = () => {
    const all = rows()
    if (!all.length) return ""
    const old = all.find((el) => OLD_ID.test(el.dataset.id))
    if (old) return old.dataset.id.split("_")[1] || ""
    const name = chatName()
    return name ? `name:${name}` : ""
  }

  // ── Estado ─────────────────────────────────────────────────────
  // En el dashboard: configuración del chat, mensajes ya usados (con la
  // transcripción de las notas de voz y qué generó cada corrida), lo pendiente
  // de aprobar y los avisos. En el navegador solo quedan los mensajes que
  // decidiste ignorar (waDone[jid]), para no contarlos como "nuevos".
  const ignored = {
    async get(jid) {
      return new Set(((await chrome.storage.local.get("waDone")).waDone || {})[jid] || [])
    },
    async add(jid, ids) {
      const all = (await chrome.storage.local.get("waDone")).waDone || {}
      all[jid] = [...new Set([...(all[jid] || []), ...ids])].slice(-MAX_DONE)
      await chrome.storage.local.set({ waDone: all })
    },
  }

  let options = null // { me, projects, people, chats }
  async function loadOptions(force) {
    if (!options || force) options = await send({ type: "api", path: "/api/extension/inbox" })
    return options
  }
  async function loadState(jid) {
    const st = await send({ type: "api", path: `/api/extension/inbox/chat?jid=${encodeURIComponent(jid)}` })
    st.used = st.used || []
    st.runs = st.runs || {}
    st.usedMap = new Map(st.used.map((u) => [u.id, u]))
    return st
  }
  const saveChat = (body) => send({ type: "api", path: "/api/extension/inbox/chat", method: "POST", body })

  // v0.8 guardaba la configuración en el navegador, por nombre de chat: se sube una vez al dashboard.
  async function migrateLocal(jid, name) {
    const { waChats } = await chrome.storage.local.get("waChats")
    const old = waChats?.[name]
    if (!old?.mode) return false
    await saveChat({ jid, name, isGroup: isGroupChat(), projectId: old.projectId, mode: old.mode, defaultAssigneeId: old.defaultAssigneeId, autoCreate: false })
    if (old.done?.length) await ignored.add(jid, old.done)
    delete waChats[name]
    await chrome.storage.local.set({ waChats })
    options = null
    return true
  }

  // ── UI (Shadow DOM propio) ─────────────────────────────────────
  // Un panel acoplado a la derecha: WhatsApp se encoge para dejarle lugar,
  // así no tapa la lista de chats ni la conversación. Se pliega a un riel
  // delgado con los contadores. Todo pasa dentro del panel (bandeja, chat,
  // configuración, por aprobar, resultado…), con «←» para regresar. Aparte,
  // una capa con las marcas de cada burbuja (🤖✓ usado, casillas al elegir
  // mensajes) y de la lista de chats. Toma los colores del tema de WhatsApp.
  const PANEL_W = 360
  const RAIL_W = 56
  const host = document.createElement("div")
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646; inset: 0 auto auto 0;"
  const root = host.attachShadow({ mode: "open" })
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif; }
      .ui { --bg: #111b21; --bg2: #202c33; --bg3: #2a3942; --line: #2a3942; --text: #e9edef; --muted: #8696a0;
            --accent: #6366f1; --accent2: #4f46e5; --accentbg: rgba(99,102,241,.16); --accenttx: #c7d2fe;
            --ok: #22c55e; --okbg: rgba(34,197,94,.12); --warn: #f59e0b; --warnbg: rgba(245,158,11,.12); --err: #f87171;
            --shadow: 0 12px 32px rgba(0,0,0,.45); color: var(--text); font-size: 14px; }
      .ui.light { --bg: #ffffff; --bg2: #f0f2f5; --bg3: #e9edef; --line: #e2e6ea; --text: #111b21; --muted: #667781;
            --accentbg: rgba(99,102,241,.10); --accenttx: #3730a3; --okbg: rgba(34,197,94,.10); --warnbg: rgba(245,158,11,.12); --err: #dc2626;
            --shadow: 0 12px 32px rgba(0,0,0,.18); }

      /* Panel acoplado */
      .panel { position: fixed; top: 0; right: 0; bottom: 0; width: ${PANEL_W}px; display: none; flex-direction: column;
               background: var(--bg); border-left: 1px solid var(--line); }
      .phead { padding: 14px 14px 12px 16px; border-bottom: 1px solid var(--line); background: var(--bg2); display: flex; gap: 10px; align-items: flex-start; }
      .phead .tt { flex: 1; min-width: 0; }
      .eyebrow { font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); display: flex; gap: 6px; align-items: center; }
      .eyebrow .brand { color: var(--accent); text-transform: none; letter-spacing: 0; font-weight: 800; }
      .phead h2 { margin: 3px 0 0; font-size: 17px; font-weight: 600; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .phead .sub { margin-top: 3px; color: var(--muted); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ibtn { flex: none; width: 32px; height: 32px; border-radius: 50%; border: 0; background: transparent; color: var(--muted); font-size: 17px;
              cursor: pointer; display: flex; align-items: center; justify-content: center; }
      .ibtn:hover { background: var(--bg3); color: var(--text); }
      .pbody { flex: 1; overflow-y: auto; padding: 14px 16px 18px; display: flex; flex-direction: column; gap: 12px; }
      .pfoot { border-top: 1px solid var(--line); padding: 10px 12px; display: flex; gap: 8px; align-items: center; background: var(--bg2); }
      .pfoot:empty { display: none; }

      /* Riel (panel plegado) */
      .rail { position: fixed; top: 0; right: 0; bottom: 0; width: ${RAIL_W}px; display: none; flex-direction: column; align-items: center; gap: 8px;
              padding: 12px 0; background: var(--bg2); border-left: 1px solid var(--line); }
      .rail .logo { width: 38px; height: 38px; border-radius: 12px; border: 0; background: var(--accent2); color: #fff; font-weight: 800; font-size: 14px; cursor: pointer; }
      .rail .rb { position: relative; width: 40px; height: 40px; border-radius: 12px; border: 0; background: transparent; color: var(--text); font-size: 18px; cursor: pointer; }
      .rail .rb:hover { background: var(--bg3); }
      .rail .rb b { position: absolute; top: 1px; right: 0; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; font-size: 11px; line-height: 18px;
                    background: var(--accent2); color: #fff; }
      .rail .rb.warn b { background: var(--warn); color: #111; } .rail .rb.ok b { background: var(--ok); color: #052e16; }
      .rail .grow { flex: 1; }

      /* Bloques */
      .card { border: 1px solid var(--line); background: var(--bg); border-radius: 14px; padding: 14px; }
      .card.soft { background: var(--bg2); border-color: transparent; }
      .card.warn { border-color: rgba(245,158,11,.55); background: var(--warnbg); }
      .card.ok { border-color: rgba(34,197,94,.5); background: var(--okbg); }
      .card.hero { border-color: rgba(99,102,241,.55); background: var(--accentbg); }
      .card.err { border-color: rgba(248,113,113,.6); }
      .ctitle { font-weight: 600; font-size: 14.5px; display: flex; align-items: center; gap: 8px; }
      .ctitle .n { font-size: 26px; font-weight: 700; color: var(--accent); line-height: 1; }
      .ui.light .ctitle .n { color: var(--accent2); }
      .ctext { margin-top: 4px; color: var(--muted); font-size: 13px; line-height: 1.4; }
      .ctext.body { color: var(--text); white-space: pre-wrap; }
      .clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
      .sectitle { font-size: 11.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); margin: 4px 0 -4px; }
      h3 { margin: 0; font-size: 15px; } .muted { color: var(--muted); font-size: 12.5px; line-height: 1.4; }
      label { display: block; margin: 10px 0 4px; color: var(--muted); font-size: 12.5px; font-weight: 600; }
      select, input, textarea { width: 100%; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--bg2); color: var(--text); font-size: 13.5px; outline: none; }
      select:focus, input:focus, textarea:focus { border-color: var(--accent); }
      textarea { min-height: 70px; resize: vertical; line-height: 1.4; }
      .check { display: flex; gap: 8px; align-items: center; color: var(--text); margin-top: 12px; font-weight: 400; } .check input { width: auto; }
      .row { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; align-items: center; }
      .row.tight { margin-top: 8px; flex-wrap: nowrap; } .row.tight > button { flex: 1; white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      button.btn { border: 0; border-radius: 10px; padding: 8px 14px; font-size: 13.5px; font-weight: 600; cursor: pointer; background: var(--accent2); color: #fff; }
      button.btn:hover { background: var(--accent); }
      button.btn.ghost { background: var(--bg3); color: var(--text); font-weight: 500; } button.btn.ghost:hover { filter: brightness(1.12); }
      .ui.light button.btn.ghost:hover { filter: brightness(.96); }
      button.btn.block { width: 100%; } button.btn.lg { padding: 11px 16px; font-size: 14.5px; }
      button.btn.sm { padding: 6px 10px; font-size: 12.5px; }
      button.btn:disabled { opacity: .5; cursor: default; }
      button.link { border: 0; background: none; color: var(--accent); cursor: pointer; padding: 0; font-size: 13px; font-weight: 600; }
      .ui.light button.link { color: var(--accent2); }
      .chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--line); background: var(--bg2); color: var(--text); border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
      .chip.warn { border-color: rgba(245,158,11,.6); color: var(--warn); } .chip.ok { border-color: rgba(34,197,94,.6); color: var(--ok); }
      .chip.ap { border-color: var(--accent); color: var(--accenttx); cursor: default; }
      .what { font-weight: 600; } .duda { color: var(--warn); font-size: 12.5px; margin-top: 6px; }
      .err { color: var(--err); }
      .inline { display: flex; gap: 8px; } .inline > * { flex: 1; min-width: 0; }
      .pbody div .card + .card, .pbody div .row + .card { margin-top: 10px; }
      .row.tight > button.link { flex: none; }
      .sep { border-top: 1px solid var(--line); margin: 4px 0; }
      .spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--accentbg); border-top-color: var(--accent); animation: spin .8s linear infinite; flex: none; }
      @keyframes spin { to { transform: rotate(360deg) } }
      .kinds { display: flex; gap: 6px; flex-wrap: wrap; margin: 4px 0 2px; }
      .kbtn { border: 1px solid var(--line); background: var(--bg2); color: var(--text); border-radius: 10px; padding: 7px 10px; font-size: 13px; cursor: pointer; }
      .kbtn.on { border-color: var(--accent); background: var(--accentbg); }
      /* Opciones grandes («¿Qué es este chat?») */
      .opt { width: 100%; display: flex; gap: 12px; align-items: center; text-align: left; border: 1px solid var(--line); background: var(--bg); color: var(--text);
             border-radius: 14px; padding: 11px 12px; cursor: pointer; }
      .opt:hover { border-color: var(--accent); }
      .opt.sug { border-color: var(--accent); background: var(--accentbg); }
      .opt .dot { font-size: 20px; } .opt .tx { flex: 1; min-width: 0; } .opt b { display: block; font-size: 14px; } .opt small { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
      .tag { font-size: 11px; font-weight: 700; color: #fff; background: var(--accent2); border-radius: 999px; padding: 2px 8px; }
      /* Bandeja */
      .sec h4 { margin: 0 0 6px; font-size: 11.5px; color: var(--muted); font-weight: 700; text-transform: uppercase; letter-spacing: .05em; }
      .it { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 11px; border: 1px solid var(--line); border-radius: 12px; margin-top: 6px; cursor: pointer; background: var(--bg); }
      .it:hover { border-color: var(--accent); } .it.hot { border-color: rgba(245,158,11,.6); }
      .it .nm { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .it .ln { color: var(--muted); font-size: 12px; text-align: right; flex: none; max-width: 48%; }
      .navbtn { flex: 1; display: flex; justify-content: space-between; align-items: center; border: 0; border-radius: 10px; background: var(--bg3); color: var(--text);
                padding: 9px 12px; font-size: 13.5px; font-weight: 600; cursor: pointer; }
      .navbtn b { background: var(--accent2); color: #fff; border-radius: 999px; padding: 1px 8px; font-size: 12px; }
      .ver { color: var(--muted); font-size: 11px; }

      /* Marcas sobre WhatsApp */
      .badge { position: absolute; font-size: 11px; background: var(--bg); color: var(--accenttx); border: 1px solid var(--line); border-radius: 999px; padding: 1px 5px; pointer-events: none; }
      .badge.hot { border-color: var(--accent); color: #fff; background: var(--accent2); }
      .used { position: absolute; font-size: 11px; background: var(--bg); color: var(--ok); border: 1px solid rgba(34,197,94,.55); border-radius: 999px; padding: 1px 6px; cursor: help; }
      .pick { position: absolute; width: 22px; height: 22px; border-radius: 6px; border: 2px solid var(--muted); background: var(--bg); cursor: pointer; display: flex; align-items: center; justify-content: center; color: white; font-size: 14px; }
      .pick.on { background: var(--accent2); border-color: var(--accent2); }
      .hl { position: absolute; border: 2px solid var(--accent); border-radius: 10px; background: rgba(99,102,241,.12); pointer-events: none; }
    </style>
    <div class="ui">
      <div class="marks"></div>
      <aside class="panel"><header class="phead"></header><div class="pbody"></div><footer class="pfoot"></footer></aside>
      <aside class="rail"></aside>
    </div>`
  document.documentElement.appendChild(host)
  const uiRoot = root.querySelector(".ui")
  const marks = root.querySelector(".marks")
  const panel = root.querySelector(".panel")
  const phead = root.querySelector(".phead")
  const pbody = root.querySelector(".pbody")
  const pfoot = root.querySelector(".pfoot")
  const rail = root.querySelector(".rail")

  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") el.className = v
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v)
      else if (k in el) el[k] = v
      else el.setAttribute(k, v)
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid))
    return el
  }
  const select = (list, value, empty) =>
    h("select", {}, empty ? h("option", { value: "" }, empty) : null, list.map((o) => h("option", { value: o.id, selected: o.id === value }, o.name)))
  const muted = (text) => h("div", { class: "muted" }, text)
  // replaceChildren sin los null / false (que si no se pintan como texto).
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false))
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
  const nameIn = (list, id) => list.find((x) => x.id === id)?.name

  const MODES = [
    { id: "auto", name: "Decidir (tareas y bitácora)" },
    { id: "bitacora", name: "Todo a la bitácora del proyecto" },
    { id: "tareas", name: "Solo tareas" },
  ]
  const OUTPUTS = [
    { id: "ambos", name: "Bitácora y tareas" },
    { id: "bitacora", name: "Solo bitácora" },
    { id: "tareas", name: "Solo tareas" },
  ]
  const KIND_LABEL = { tarea: "Tarea nueva", nota_proyecto: "Nota de bitácora", actualizar_tarea: "Actualizar tarea", completar_tarea: "Marcar tarea como hecha", prospecto: "Venta", propuesta: "Pasar a por cotizar" }

  // Qué es el chat para el negocio (decide qué propone el piloto).
  const KINDS = [
    { id: "cliente", name: "Cliente", dot: "🟢", hint: "Proyecto: tareas, bitácora y avisos al cliente." },
    { id: "prospecto", name: "Prospecto", dot: "🟡", hint: "Un clic y entra a Ventas." },
    { id: "equipo", name: "Equipo", dot: "🔵", hint: "Tareas internas, sin avisos al cliente." },
    { id: "proveedor", name: "Proveedor", dot: "🟣", hint: "Encargos con fecha (freelance o proveedor externo)." },
    { id: "otro", name: "Otro", dot: "⚪", hint: "Personal o nada del negocio: el piloto lo ignora." },
  ]
  const kindOf = (id) => KINDS.find((k) => k.id === id) || KINDS[0]
  const CTX_HINT = {
    cliente: "Ej.: Lessly es la dueña, no es técnica; suele describir como urgente o como falla cosas que son normales. Los pedidos se revisan en Shopify. Las decisiones de diseño las toma Fernando.",
    prospecto: "Ej.: Llegó por recomendación de Calixto. Tiene 2 sucursales y decide con su socio. Le preocupa el precio; lo que más le interesa es vender en línea.",
    equipo: "Ej.: Leandro ve diseño y la parte técnica de Shopify; lo urgente de clientes va primero.",
    proveedor: "Ej.: Fotógrafo freelance; entrega en 5 días hábiles; los pagos los ve administración.",
  }
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
  const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
  const shortDate = (ymd) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("es-MX", { day: "numeric", month: "short" }) }
  async function openDashboard(path) {
    const { dashboardUrl } = await chrome.storage.local.get("dashboardUrl")
    if (dashboardUrl) window.open(new URL(dashboardUrl).origin + path, "_blank")
  }
  // ¿Hay una versión más nueva de la extensión en el dashboard?
  const newer = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) } return false }
  const updateAvailable = () => !!options?.extVersion && newer(options.extVersion, chrome.runtime.getManifest().version)
  const updateChip = () => h("span", { class: "chip warn", title: `Tienes la v${chrome.runtime.getManifest().version}; ya existe la v${options.extVersion}. Descarga la nueva y reemplaza la carpeta (o instálala desde la Chrome Web Store para que se actualice sola).` }, `⬆ v${options.extVersion}`)

  // Sugerencia de tipo para chats sin clasificar (una por chat).
  const suggestions = new Map()
  async function requestSuggestion(jid) {
    suggestions.set(jid, "loading")
    try {
      const msgs = readRows(rows().slice(-15)).map((r) => ({ mine: r.mine, sender: r.sender, text: r.text || (r.voice ? "[nota de voz]" : "") }))
      suggestions.set(jid, await send({ type: "api", path: "/api/extension/inbox/suggest", method: "POST", body: { name: chatName(), isGroup: isGroupChat(), messages: msgs } }))
    } catch {
      suggestions.set(jid, { kind: null, reason: "" })
    }
    panelSig = ""
    schedule()
  }
  // Un clic y listo. Prospecto: entra a Ventas con lo que el piloto ya leyó.
  let saving = false
  async function quickSave(kind, hint) {
    if (saving) return
    saving = true
    panelSig = ""
    schedule()
    const jid = ui.jid
    try {
      const sales = {}
      if (kind === "prospecto") {
        const seen = readRows(rows())
        sales.talk = seen.some((r) => !r.mine) ? "in" : seen.length ? "out" : null
        if (hint?.kind === "prospecto") Object.assign(sales, { dealId: hint.dealId, negocio: hint.negocio, necesidad: hint.necesidad })
      }
      await saveChat({ jid, name: chatName(), isGroup: isGroupChat(), kind, ...sales })
      if (kind === "prospecto") {
        // Lo ya cargado se ignora salvo los últimos 5, para no contar todo el historial como «nuevo».
        await ignored.add(jid, rows().slice(0, -5).map((r) => r.dataset.id))
        toast("Listo: ya está en Ventas", "ok", { ms: 2500 })
      }
      options = null
      await refreshState(jid)
    } catch (e) {
      toast(e.message, "err")
    } finally {
      saving = false
      panelSig = ""
      schedule()
    }
  }
  // Cambios a mano en la venta de este chat.
  async function saveSale(sale) {
    const jid = ui.jid
    try {
      const res = await saveChat({ jid, sale })
      if (res?.notice) toast(res.notice, "warn")
      await refreshState(jid)
      panelSig = ""
      schedule()
    } catch (e) {
      toast(e.message, "err")
    }
  }

  // Estado de la interfaz para el chat abierto.
  const ui = {
    jid: "",
    st: null,          // { config, pending, notices, used, runs, usedMap }
    ign: new Set(),    // ignorados (navegador)
    error: "",
    mode: "idle",      // idle | busy | select
    status: "",
    selected: new Set(),
    lastPick: null,    // índice del último clic (para Shift+clic)
    review: null,      // { days, output } si la selección vino de «Últimos días»
    sheet: null,       // subvista abierta en el panel: { kind, data }
    last: null,        // último resultado procesado: { jid, result }
  }

  const newRows = () => (ui.st ? rows().filter((el) => !ui.st.usedMap.has(el.dataset.id) && !ui.ign.has(el.dataset.id)) : [])

  async function refreshState(jid = ui.jid) {
    try {
      await loadOptions()
      let st = await loadState(jid)
      if (!st.config && (await migrateLocal(jid, chatName()))) st = await loadState(jid)
      if (jid !== ui.jid) return
      ui.st = st
      ui.ign = await ignored.get(jid)
      ui.error = ""
    } catch (e) {
      if (jid === ui.jid) ui.error = e.message
    }
    panelSig = ""
    schedule()
  }

  // ── Diagnóstico (cuando no se reconocen los mensajes) ──────────
  let blindSince = 0
  function copyDiagnostic() {
    const main = document.querySelector("#main")
    const ids = [...document.querySelectorAll("#main [data-id]")]
    const attrs = (sel) => [...new Set([...(main?.querySelectorAll(sel) || [])].map((e) => e.getAttribute(sel.slice(1, -1))))].slice(0, 25)
    const info = {
      ext: chrome.runtime.getManifest().version,
      ua: navigator.userAgent,
      title: !!document.querySelector(SEL.title), header: !!document.querySelector(SEL.header), footer: !!document.querySelector("#main footer"),
      dataIdCount: ids.length,
      dataIdShapes: [...new Set(ids.map((e) => e.dataset.id.replace(/\d/g, "9").replace(/[A-F0-9]{12,}/gi, "X").slice(0, 60)))].slice(0, 10),
      topLevel: ids.filter((el) => !el.parentElement?.closest("[data-id]")).length,
      rows: rows().length,
      roleRow: main?.querySelectorAll('[role="row"]').length || 0,
      prePlain: main?.querySelectorAll("[data-pre-plain-text]").length || 0,
      msgContainer: main?.querySelectorAll('[data-testid="msg-container"]').length || 0,
      testids: attrs("[data-testid]"),
    }
    navigator.clipboard.writeText(JSON.stringify(info, null, 1))
      .then(() => toast("Diagnóstico copiado. Pégalo en el chat con Claude.", "ok"))
      .catch(() => toast("No pude copiarlo al portapapeles.", "err"))
  }

  // ── Panel: acomodo junto a WhatsApp ────────────────────────────
  const layout = { collapsed: false, theme: "" }
  chrome.storage.local.get("waPanelCollapsed").then((v) => { layout.collapsed = !!v.waPanelCollapsed; panelSig = ""; schedule() })
  function setCollapsed(v) {
    layout.collapsed = v
    chrome.storage.local.set({ waPanelCollapsed: v })
    panelSig = ""
    if (!v && ui.sheet) renderSheet()
    schedule()
  }

  // WhatsApp se encoge (CSS en la página) para que el panel quede al lado y
  // no encima. Si WhatsApp cambia su contenedor raíz, se ajusta aquí.
  const layoutStyle = document.createElement("style")
  layoutStyle.id = "amx-wa-layout"
  let appliedW = -1
  function applyLayout(w) {
    if (w === appliedW) return
    appliedW = w
    layoutStyle.textContent = w ? `#app { width: calc(100% - ${w}px) !important; min-width: 0 !important; }` : ""
    if (!layoutStyle.isConnected) (document.head || document.documentElement).appendChild(layoutStyle)
    const toasts = document.getElementById("amx-root")?.shadowRoot?.querySelector(".toasts")
    if (toasts) toasts.style.right = `${w + 16}px`
    window.dispatchEvent(new Event("resize")) // WhatsApp recalcula sus medidas
  }

  // Tema de WhatsApp (claro u oscuro) según el fondo de la lista de chats.
  let themeAt = 0
  function syncTheme() {
    if (Date.now() - themeAt < 2000) return
    themeAt = Date.now()
    let el = document.querySelector("#pane-side")
    let rgb = null
    while (el && el !== document.documentElement) {
      const m = getComputedStyle(el).backgroundColor.match(/\d+(\.\d+)?/g)
      if (m && (m.length < 4 || +m[3] > 0.5)) { rgb = m.slice(0, 3).map(Number); break }
      el = el.parentElement
    }
    const light = rgb ? (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 > 0.6 : false
    const theme = light ? "light" : "dark"
    if (theme !== layout.theme) {
      layout.theme = theme
      uiRoot.classList.toggle("light", light)
      panelSig = ""
    }
  }

  // Se llama en cada cambio de la página (placeMarks): solo repinta si algo cambió.
  function renderPanel() {
    const ready = !!document.querySelector("#pane-side") // sesión iniciada (no en el QR)
    if (!ready) {
      applyLayout(0)
      panel.style.display = rail.style.display = "none"
      return
    }
    syncTheme()
    applyLayout(layout.collapsed ? RAIL_W : PANEL_W)
    if (layout.collapsed) {
      panel.style.display = "none"
      rail.style.display = "flex"
      return renderRail()
    }
    rail.style.display = "none"
    panel.style.display = "flex"
    if (!ui.sheet) renderMain()
  }

  const btn = (text, onclick, cls = "btn") => h("button", { class: cls, onclick }, text)
  const card = (cls, ...kids) => h("div", { class: `card${cls ? ` ${cls}` : ""}` }, ...kids)
  const ctitle = (...kids) => h("div", { class: "ctitle" }, ...kids)
  const ctext = (t, cls = "") => h("div", { class: `ctext${cls ? ` ${cls}` : ""}` }, t)
  const collapseBtn = () => h("button", { class: "ibtn", title: "Plegar el panel (deja WhatsApp a lo ancho)", onclick: () => setCollapsed(true) }, "⟩")
  function setHead({ eyebrow, title, sub, back, actions = [] }) {
    fill(phead,
      back ? h("button", { class: "ibtn", title: "Regresar", onclick: back }, "←") : null,
      h("div", { class: "tt" },
        h("div", { class: "eyebrow" }, h("span", { class: "brand" }, "aM"), eyebrow || "Piloto de WhatsApp"),
        h("h2", { title }, title),
        sub ? h("div", { class: "sub", title: sub }, sub) : null),
      ...actions,
      collapseBtn())
  }
  function inboxButton(count) {
    return h("button", { class: "navbtn", title: "Lo que te toca en todo el número", onclick: () => openSheet("inbox") },
      h("span", {}, "📥 Bandeja"), count ? h("b", {}, String(count)) : h("span", { class: "ver" }, "al día"))
  }
  const versionTag = () => updateAvailable()
    ? updateChip()
    : h("span", { class: "ver", title: "Versión de la extensión" }, `v${chrome.runtime.getManifest().version}`)

  // ── Vista principal (según el momento) ─────────────────────────
  let panelSig = ""
  let optError = ""
  function renderMain() {
    const name = chatName()
    const cfg = ui.st?.config
    const fresh = cfg && cfg.kind !== "otro" && ui.mode !== "busy" ? newRows() : []
    const audios = fresh.filter(isVoice).length
    const selAudios = ui.mode === "select" ? rows().filter((el) => ui.selected.has(el.dataset.id) && isVoice(el)).length : 0
    const sg = suggestions.get(ui.jid)
    const blind = !ui.jid && blindSince && Date.now() - blindSince > 5000
    const count = options ? boardCount() : 0
    const home = !name
    const sig = JSON.stringify([name, saving, optError, !!options, ui.jid, blind, ui.error, !!ui.st, cfg, ui.mode, ui.status, fresh.length, audios,
      ui.selected.size, selAudios, ui.st?.pending.length, ui.st?.notices.length, !!ui.review, ui.st?.lead, ui.st?.stageLabel, sg,
      updateAvailable(), count, ui.last?.jid === ui.jid ? ui.last.result.runId : null, layout.theme,
      home ? [inbox.at, inbox.loading, unreadSig()] : null])
    if (sig === panelSig) return
    // Escribiendo en el panel (teléfono, próximo paso): no se repinta encima.
    const typing = root.activeElement
    if (panelSig && /^(INPUT|TEXTAREA)$/.test(typing?.tagName || "") && pbody.contains(typing)) return
    panelSig = sig

    // Sin conexión con el dashboard.
    if (!options) {
      setHead({ title: "Piloto de WhatsApp", sub: optError ? "Sin conexión con el dashboard" : "Conectando…" })
      fill(pbody, optError
        ? card("warn", ctitle("No está conectado"), ctext(optError),
            ctext("Abre el ícono de la extensión → «Conexión con el dashboard»: URL del dashboard (solo el dominio) y tu API key."),
            h("div", { class: "row" }, btn("Reintentar", () => { optError = ""; panelSig = ""; loadOptions(true).then(() => loadBoard()).catch((e) => { optError = e.message; panelSig = ""; schedule() }) })))
        : card("soft", h("div", { class: "ctitle" }, h("span", { class: "spin" }), "Conectando con el dashboard…")))
      return fill(pfoot, versionTag())
    }

    // Ningún chat abierto: la bandeja es la portada.
    if (home) {
      setHead({ eyebrow: "Bandeja", title: "Lo que te toca hoy", sub: count ? plural(count, "chat necesita atención", "chats necesitan atención") : "Todo al día",
        actions: [h("button", { class: "ibtn", title: "Actualizar", onclick: () => loadBoard() }, "↻")] })
      fill(pbody, boardContent())
      return fill(pfoot, h("span", { class: "muted", style: "flex:1" }, "Abre un chat para procesar sus mensajes."), versionTag())
    }

    const k = cfg ? kindOf(cfg.kind) : null
    const projectName = cfg?.projectId ? nameIn(options.projects, cfg.projectId) : null
    const assignee = cfg?.defaultAssigneeId ? nameIn(options.people, cfg.defaultAssigneeId) : null
    const sub = !cfg ? "Sin clasificar"
      : cfg.kind === "prospecto" ? [ui.st.stageLabel || "Prospecto", cfg.prospect?.negocio].filter(Boolean).join(" · ")
      : cfg.kind === "otro" ? "El piloto ignora este chat"
      : [projectName ? `📁 ${projectName}` : "📁 Sin proyecto", assignee && `👤 ${assignee}`].filter(Boolean).join("  ·  ")
    setHead({
      eyebrow: k ? `${k.dot} ${k.name}` : "Chat",
      title: name,
      sub,
      actions: cfg ? [h("button", { class: "ibtn", title: "Configurar este chat", onclick: () => openSheet("config") }, "⚙️")] : [],
    })
    fill(pfoot, inboxButton(count), versionTag())

    if (ui.error) {
      return fill(pbody, card("err", ctitle("No pude cargar este chat"), ctext(ui.error), h("div", { class: "row" }, btn("Reintentar", () => refreshState()))))
    }
    if (blind) {
      return fill(pbody, card("warn", ctitle("No reconozco los mensajes"),
        ctext("Recarga la pestaña (después de actualizar la extensión, la página sigue con la versión vieja). Si sigue igual, WhatsApp cambió su página."),
        h("div", { class: "row" }, btn("Recargar", () => location.reload()), btn("Copiar diagnóstico", copyDiagnostic, "btn ghost"))))
    }
    if (!ui.st) return fill(pbody, card("soft", h("div", { class: "ctitle" }, h("span", { class: "spin" }), "Cargando el chat…")))

    // Chat nuevo: ¿qué es?
    if (!cfg) {
      if (sg === undefined) requestSuggestion(ui.jid)
      const s = sg && sg !== "loading" ? sg : null
      return fill(pbody,
        h("div", {}, h("h3", {}, "¿Qué es este chat?"),
          h("div", { class: "muted", style: "margin-top:4px" }, "Según lo que elijas, el piloto saca tareas, notas de bitácora o su venta.")),
        sg === "loading" ? card("soft", h("div", { class: "ctitle" }, h("span", { class: "spin" }), "Leyendo el chat para sugerirte…")) : null,
        s?.kind && s.reason ? h("div", { class: "muted" }, `💡 ${s.reason}`) : null,
        KINDS.map((kk) => h("button", {
          class: `opt${s?.kind === kk.id ? " sug" : ""}`, disabled: saving,
          onclick: () => (kk.id === "otro" || kk.id === "prospecto" ? quickSave(kk.id, s) : openSheet("config", { kind: kk.id, ...(s?.kind === kk.id ? s : {}) })),
        }, h("span", { class: "dot" }, kk.dot), h("span", { class: "tx" }, h("b", {}, kk.name), h("small", {}, kk.hint)), s?.kind === kk.id ? h("span", { class: "tag" }, "Sugerido") : null)))
    }

    if (ui.mode === "busy") {
      return fill(pbody, card("hero", h("div", { class: "ctitle" }, h("span", { class: "spin" }), ui.status || "Trabajando…"),
        ctext("Puedes seguir usando WhatsApp; no cambies de chat hasta que termine.")))
    }

    if (cfg.kind === "otro") {
      return fill(pbody, card("soft", ctitle("⚪ El piloto ignora este chat"), ctext("Lo marcaste como «Otro» (personal o nada del negocio)."),
        h("div", { class: "row" }, btn("Cambiar tipo", () => openSheet("config"), "btn ghost"))))
    }

    if (ui.mode === "select") {
      return fill(pbody, card("hero",
        ctitle(h("span", { class: "n" }, String(ui.selected.size)), plural(ui.selected.size, "mensaje elegido", "mensajes elegidos").replace(/^\d+ /, "")),
        ctext(selAudios ? `Incluye ${plural(selAudios, "nota de voz", "notas de voz")}: se escuchan y se transcriben.` : "Marca las casillas junto a los mensajes. Shift+clic elige un rango."),
        ui.review ? ctext(`Revisión de los últimos ${plural(ui.review.days, "día", "días")} · ${OUTPUTS.find((o) => o.id === ui.review.output)?.name}`) : null,
        h("div", { class: "row" }, h("button", { class: "btn lg block", disabled: !ui.selected.size, onclick: () => processSelection() }, "Procesar lo elegido")),
        h("div", { class: "row tight" },
          btn("Últimos días…", () => openSheet("days"), "btn ghost"),
          btn("Cancelar", () => { ui.mode = "idle"; ui.selected.clear(); ui.review = null; schedule() }, "btn ghost"))))
    }

    // Chat configurado, en espera.
    const blocks = []
    blocks.push(fresh.length
      ? card("hero",
          ctitle(h("span", { class: "n" }, String(fresh.length)), fresh.length === 1 ? "mensaje nuevo" : "mensajes nuevos"),
          ctext(audios ? `Incluye ${plural(audios, "nota de voz", "notas de voz")}: se escuchan y se transcriben.` : "Sin procesar todavía."),
          h("div", { class: "row" }, btn(fresh.length > MAX_BATCH ? `Procesar los últimos ${MAX_BATCH}` : `Procesar ${fresh.length === 1 ? "el mensaje" : `los ${fresh.length}`}`, () => processNew(), "btn lg block")),
          h("div", { class: "row tight" },
            btn("Elegir mensajes", () => { ui.mode = "select"; ui.selected.clear(); ui.lastPick = null; schedule() }, "btn ghost sm"),
            btn("Últimos días…", () => openSheet("days"), "btn ghost sm")),
          h("div", { class: "row tight" },
            h("button", { class: "link", title: "No sacar nada de estos mensajes (dejan de contar como nuevos)",
              onclick: async () => { await ignored.add(ui.jid, fresh.map((el) => el.dataset.id)); ui.ign = await ignored.get(ui.jid); schedule() } }, "Ignorar estos mensajes")))
      : card("soft",
          ctitle("✓ Al día"),
          ctext("No hay mensajes nuevos sin procesar en este chat."),
          h("div", { class: "row tight" },
            btn("Elegir mensajes", () => { ui.mode = "select"; ui.selected.clear(); ui.lastPick = null; schedule() }, "btn ghost sm"),
            btn("Últimos días…", () => openSheet("days"), "btn ghost sm"))))

    if (ui.st.pending.length) {
      blocks.push(card("warn", ctitle(`⏳ ${plural(ui.st.pending.length, "paso espera", "pasos esperan")} tu visto bueno`),
        ctext("Tareas, notas o cambios que el piloto propuso y nadie ha aprobado."),
        h("div", { class: "row" }, btn("Revisar y aprobar", () => openSheet("pending")))))
    }
    if (ui.st.notices.length) {
      blocks.push(card("ok", ctitle(`📣 ${plural(ui.st.notices.length, "tarea terminada", "tareas terminadas")} sin avisar`),
        ctext("El cliente aún no sabe que ya quedó. Te redacto el aviso; tú lo mandas."),
        h("div", { class: "row" }, btn("Avisar al cliente", () => openSheet("notices")))))
    }
    if (ui.last?.jid === ui.jid) {
      const r = ui.last.result
      blocks.push(card("soft", ctitle("Último resultado"), r.resumen ? ctext(r.resumen, "body clamp") : null,
        h("div", { class: "row tight" }, btn("Ver resultado", () => openSheet("result", r), "btn ghost sm"))))
    }

    if (cfg.kind === "prospecto") {
      blocks.push(h("div", { class: "sectitle" }, "Venta"), saleCard(cfg))
    }

    blocks.push(h("div", { class: "sectitle" }, "Lo que sabe el piloto"))
    blocks.push(card("",
      cfg.clientContext
        ? ctext(cfg.clientContext, "body clamp")
        : ctext("Sin contexto. Cuéntale quién es quién y cómo funcionan las cosas: entiende mejor y redacta mejor las tareas."),
      h("div", { class: "row tight" },
        btn(cfg.clientContext ? "Editar" : "Agregar contexto", () => openSheet("config"), "btn ghost sm"),
        cfg.autoCreate ? h("span", { class: "chip ap", title: "Lo seguro se crea sin preguntar" }, "Autopiloto") : null)))

    fill(pbody, blocks)
  }

  // La venta de este chat: lo mínimo para no perderla. Lo demás, en Ventas.
  function saleCard(cfg) {
    if (!cfg.dealId) return card("", ctext("Este chat es de antes: todavía no está en Ventas."), h("div", { class: "row" }, btn("Pasar a Ventas", () => saveSale({ link: true }), "btn sm")))
    const fu = cfg.followUpAt
    const step = h("input", { value: cfg.nextStep || "", placeholder: "Próximo paso", onchange: () => saveSale({ nextStep: step.value }) })
    const when = !fu ? "Sin fecha" : fu < today() ? `Vencido (${shortDate(fu)})` : fu === today() ? "Hoy" : shortDate(fu)
    const phone = h("input", { type: "tel", placeholder: "Teléfono (para ligarlo a GHL)", onchange: () => phone.value.trim() && saveSale({ phone: phone.value }) })
    const lead = ui.st.lead
    return card("",
      h("div", { class: "inline" },
        h("div", {}, h("div", { class: "muted" }, "Etapa"), h("div", { class: "what" }, ui.st.stageLabel || "Nuevo")),
        h("div", {}, h("div", { class: "muted" }, "Seguimiento"), h("div", { class: `what${!fu || fu <= today() ? " duda" : ""}`, style: "margin-top:0" }, when))),
      h("div", { style: "margin-top:10px" }, step),
      h("div", { class: "row tight" }, [["Mañana", 1], ["3 días", 3], ["1 semana", 7]].map(([label, n]) => btn(label, () => saveSale({ followUpAt: plusDays(n) }), "btn ghost sm"))),
      cfg.sale?.phone || isGroupChat() ? null : h("div", { style: "margin-top:10px" }, phone),
      lead ? ctext(`📄 ${lead.label}`) : null,
      h("div", { class: "row" }, btn("Abrir venta", () => openDashboard(`/ventas?venta=${cfg.dealId}`), "btn sm"),
        h("button", { class: "link", title: "Este chat es de otra persona o de otro negocio: hacerle su propia venta", onclick: () => saveSale({ separate: true }) }, "¿No es esta venta? Separar")))
  }

  // ── Riel (panel plegado) ───────────────────────────────────────
  let railSig = ""
  function renderRail() {
    const cfg = ui.st?.config
    const fresh = cfg && cfg.kind !== "otro" && ui.mode !== "busy" ? newRows().length : 0
    const pending = ui.st?.pending.length || 0
    const notices = ui.st?.notices.length || 0
    const count = options ? boardCount() : 0
    const sig = JSON.stringify([fresh, pending, notices, count, ui.mode, !!options, layout.theme])
    if (sig === railSig) return
    railSig = sig
    const rb = (icon, n, title, onclick, cls = "") => h("button", { class: `rb${cls ? ` ${cls}` : ""}`, title, onclick }, icon, n ? h("b", {}, String(n)) : null)
    const open = (view) => () => { setCollapsed(false); if (view) openSheet(view) }
    fill(rail,
      h("button", { class: "logo", title: "Abrir el piloto", onclick: open() }, "aM"),
      ui.mode === "busy" ? h("span", { class: "spin", title: ui.status }) : null,
      fresh ? rb("💬", fresh, plural(fresh, "mensaje nuevo", "mensajes nuevos"), open()) : null,
      pending ? rb("⏳", pending, `${pending} por aprobar`, open("pending"), "warn") : null,
      notices ? rb("📣", notices, `${notices} por avisar al cliente`, open("notices"), "ok") : null,
      h("div", { class: "grow" }),
      rb("📥", count, "Bandeja", open("inbox")),
      h("button", { class: "rb", title: "Abrir el panel", onclick: open() }, "⟨"))
  }

  // ── Subvistas (se pintan al abrirlas: tienen formularios) ──────
  function openSheet(kind, data) {
    ui.sheet = { kind, data }
    if (layout.collapsed) setCollapsed(false)
    renderSheet()
  }
  function closeSheet() {
    ui.sheet = null
    panelSig = ""
    schedule()
  }
  function renderSheet() {
    if (!ui.sheet) return closeSheet()
    const { kind, data } = ui.sheet
    if (kind !== "inbox" && !ui.st) return closeSheet()
    panelSig = ""
    const name = chatName()
    const titles = {
      config: ui.st?.config ? "Configurar este chat" : "Configurar chat nuevo",
      result: "Resultado",
      pending: "Por aprobar",
      notices: "Avisar al cliente",
      days: "Revisar los últimos días",
      inbox: "Bandeja",
    }
    setHead({
      eyebrow: kind === "inbox" ? "Todo el número" : name,
      title: titles[kind],
      back: closeSheet,
      actions: kind === "inbox" ? [h("button", { class: "ibtn", title: "Actualizar", onclick: () => loadBoard() }, "↻")] : [],
    })
    fill(pfoot)
    if (kind === "config") fill(pbody, configForm(ui.jid, name, ui.st.config, options, data || {}))
    if (kind === "result") fill(pbody, resultView(data))
    if (kind === "pending") fill(pbody, ui.st.pending.length ? itemsView(ui.st.pending) : muted("No hay nada por aprobar."))
    if (kind === "notices") fill(pbody, ui.st.notices.length ? noticesView(ui.jid, ui.st.notices) : muted("No hay tareas terminadas por avisar."))
    if (kind === "days") fill(pbody, daysForm())
    if (kind === "inbox") fill(pbody, boardContent())
    pbody.scrollTop = 0
  }

  // Configuración del chat según su tipo. `preset` = lo que sugirió el piloto
  // para un chat nuevo (tipo y proyecto).
  function configForm(jid, name, cfg, opts, preset = {}) {
    let kind = preset.kind || cfg?.kind || "cliente"
    const project = select(opts.projects, cfg?.projectId ?? preset.projectId, "Sin proyecto")
    const mode = select(MODES, cfg?.mode || "auto")
    const who = select(opts.people, cfg?.defaultAssigneeId, "Nadie (preguntar)")
    const ctx = h("textarea", { value: cfg?.clientContext || "", rows: 4 })
    const auto = h("input", { type: "checkbox", checked: !!cfg?.autoCreate })
    const kinds = h("div", { class: "kinds" })
    const body = h("div", {})
    const draw = () => {
      kinds.replaceChildren(...KINDS.map((k) => h("button", { class: `kbtn${k.id === kind ? " on" : ""}`, title: k.hint, onclick: () => { kind = k.id; draw() } }, `${k.dot} ${k.name}`)))
      ctx.placeholder = CTX_HINT[kind] || ""
      const common = [
        h("label", {}, kind === "prospecto" ? "Contexto del prospecto" : "Contexto"), ctx,
        muted(kind === "prospecto"
          ? "Quién es, cómo llegó, quién decide, qué le preocupa. El piloto lo usa para entender y para las respuestas."
          : "Quién es quién en este chat, qué tanto sabe de lo técnico, cómo se expresa y cómo funcionan de verdad las cosas. El piloto lo usa para matizar lo que dicen."),
        h("label", { class: "check" }, auto, "Autopiloto: crear lo seguro sin preguntar"),
        muted("Apagado, todo llega como propuesta para que lo apruebes o lo edites."),
      ]
      if (kind === "otro") return fill(body, muted(kindOf("otro").hint + " Puedes cambiarlo cuando quieras."))
      if (kind === "prospecto") return fill(body, h("label", {}, "Tareas internas sin responsable van a"), who, ...common)
      fill(body,
        h("label", {}, kind === "cliente" ? "Proyecto de este chat" : "Proyecto (opcional)"), project,
        h("label", {}, "Qué sacar de los mensajes"), mode,
        h("label", {}, "Tareas sin responsable van a"), who,
        ...common,
      )
    }
    draw()

    const save = h("button", {
      class: "btn",
      onclick: async () => {
        save.disabled = true
        try {
          const base = { jid, name, isGroup: isGroupChat(), kind, projectId: project.value || null, mode: mode.value, defaultAssigneeId: who.value || null, autoCreate: kind !== "otro" && auto.checked, clientContext: ctx.value }
          await saveChat(base)
          // Chat nuevo: lo ya cargado se ignora salvo los últimos 5, para no contar todo el historial como "nuevo".
          if (!cfg) await ignored.add(jid, rows().slice(0, -5).map((r) => r.dataset.id))
          options = null
          closeSheet()
          await refreshState(jid)
        } catch (e) {
          toast(e.message, "err")
          save.disabled = false
        }
      },
    }, "Guardar")
    return h("div", {},
      h("label", {}, "¿Qué es este chat?"), kinds,
      body,
      h("div", { class: "row" }, save),
    )
  }

  // ── Elegir mensajes ────────────────────────────────────────────
  function togglePick(index, shift) {
    const all = rows()
    const el = all[index]
    if (!el) return
    const on = !ui.selected.has(el.dataset.id)
    const range = shift && ui.lastPick != null ? [Math.min(ui.lastPick, index), Math.max(ui.lastPick, index)] : [index, index]
    for (let i = range[0]; i <= range[1]; i++) {
      const id = all[i]?.dataset.id
      if (!id || ui.st.usedMap.has(id)) continue
      if (on) ui.selected.add(id)
      else ui.selected.delete(id)
    }
    ui.lastPick = index
    schedule()
  }

  // Contenedor con scroll de la conversación (el ancestro de los mensajes que scrollea).
  function scroller() {
    let el = rows()[0]?.parentElement
    while (el && el !== document.body) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el
      el = el.parentElement
    }
    return null
  }

  // Sube hasta que el mensaje más viejo cargado sea anterior a `cutoff`, o
  // WhatsApp deje de cargar más (4 intentos sin mensajes nuevos).
  async function loadHistory(cutoff, onProgress) {
    const sc = scroller()
    if (!sc) return
    let stale = 0
    for (let i = 0; i < 120 && stale < 4; i++) {
      const oldest = readRows(rows().slice(0, 1))[0]
      if (oldest?.date && oldest.date < cutoff) break
      const before = rows().length
      sc.scrollTop = 0
      await sleep(1500 + Math.random() * 1000) // ritmo humano: WhatsApp carga por tandas
      const after = rows().length
      onProgress(after)
      stale = after > before ? 0 : stale + 1
    }
  }

  function daysForm() {
    const days = h("input", { type: "number", min: 1, max: 90, value: 7 })
    const cfg = ui.st.config
    const output = select(OUTPUTS, cfg.mode === "auto" ? "ambos" : cfg.mode)
    const go = h("button", {
      class: "btn",
      onclick: async () => {
        const n = Math.min(90, Math.max(1, Math.round(+days.value) || 7))
        closeSheet()
        await pickDays(n, output.value)
      },
    }, "Cargar y seleccionar")
    return h("div", {},
      h("label", {}, "Días hacia atrás (hoy cuenta como 1)"), days,
      h("label", {}, "Qué sacar"), output,
      h("div", { class: "row" }, go),
      muted("Sube por el chat hasta cargar esos días y marca todo lo que no se ha usado. Revisas la selección y le das Procesar. Las notas se consolidan por tema y solo quedan las tareas que siguen abiertas."),
    )
  }

  async function pickDays(days, output) {
    const jid = ui.jid
    ui.mode = "busy"
    ui.status = "Cargando historial…"
    schedule()
    const sc = scroller()
    try {
      const cutoff = new Date()
      cutoff.setHours(0, 0, 0, 0)
      cutoff.setDate(cutoff.getDate() - (days - 1))
      await loadHistory(cutoff, (n) => { ui.status = `Cargando historial… (${n} mensajes)`; schedule() })
      if (jid !== ui.jid) return
      let list = readRows(rows()).filter((r) => r.date && r.date >= cutoff && !ui.st.usedMap.has(r.id))
      if (list.length > MAX_REVIEW_MESSAGES) {
        toast(`Son ${list.length} mensajes; se seleccionan los últimos ${MAX_REVIEW_MESSAGES}.`, "warn")
        list = list.slice(-MAX_REVIEW_MESSAGES)
      }
      ui.selected = new Set(list.map((r) => r.id))
      ui.review = { days, output }
      if (!list.length) toast(`No hay mensajes sin usar en los últimos ${days} días.`, "warn")
    } finally {
      if (sc) sc.scrollTop = sc.scrollHeight
      ui.mode = "select"
      ui.status = ""
      schedule()
    }
  }

  // ── Procesar ───────────────────────────────────────────────────
  function processNew() {
    const fresh = newRows().slice(-MAX_BATCH)
    if (fresh.length) processRows(fresh, null)
  }
  function processSelection() {
    const els = rows().filter((el) => ui.selected.has(el.dataset.id))
    if (els.length) processRows(els, ui.review)
  }

  // Lo elegido se procesa; los mensajes ya usados alrededor van como contexto
  // (la IA los lee, pero no saca pasos de ahí). Los audios se escuchan y se
  // transcriben antes (por tandas), así el servidor recibe solo texto.
  async function processRows(els, review) {
    const jid = ui.jid
    const st = ui.st
    ui.mode = "busy"
    ui.status = "Preparando…"
    schedule()
    try {
      const all = rows()
      const idx = new Map(all.map((el, i) => [el.dataset.id, i]))
      const first = Math.min(...els.map((el) => idx.get(el.dataset.id)))
      const last = Math.max(...els.map((el) => idx.get(el.dataset.id)))
      const usedBefore = all.filter((el, i) => i < first && st.usedMap.has(el.dataset.id)).slice(-20)
      const usedInside = all.filter((el, i) => i > first && i < last && st.usedMap.has(el.dataset.id))
      const ctxEls = [...usedBefore, ...usedInside]

      const picked = readRows(els)
      const voices = picked.filter((r) => r.voice)
      const toHear = voices.slice(-MAX_REVIEW_AUDIOS)
      if (voices.length > toHear.length) toast(`Hay ${voices.length} notas de voz; se escuchan las últimas ${toHear.length}.`, "warn")

      const transcripts = new Map()
      let failed = 0
      let batch = []
      let size = 0
      const flush = async () => {
        if (!batch.length) return
        ui.status = `Transcribiendo ${plural(batch.length, "nota", "notas")} de voz…`
        schedule()
        const r = await send({ type: "api", path: "/api/extension/inbox/transcribe", method: "POST", body: { audios: batch } })
        for (const t of r.transcripts) transcripts.set(t.id, t.text)
        failed += r.errors.length
        batch = []
        size = 0
      }
      for (const [i, r] of toHear.entries()) {
        ui.status = `Escuchando nota de voz ${i + 1} de ${toHear.length}…`
        schedule()
        if (i) await sleep(800 + Math.random() * 1200) // pausas variables entre audios, como una persona
        try {
          const a = await captureAudio(r)
          if (batch.length >= 8 || size + a.base64.length > 2_500_000) await flush()
          batch.push({ id: r.id, ...a })
          size += a.base64.length
        } catch {
          failed++
        }
      }
      await flush()
      if (failed) toast(`${plural(failed, "nota de voz no se pudo", "notas de voz no se pudieron")} escuchar o transcribir.`, "warn")

      const ctx = readRows(ctxEls).map((r) => ({
        id: r.id, mine: r.mine, sender: r.sender, at: r.at, context: true,
        text: r.text || undefined, transcript: st.usedMap.get(r.id)?.transcript || undefined,
      }))
      const fresh = picked.map((r) => ({
        id: r.id, mine: r.mine, sender: r.sender, at: r.at,
        text: r.text || (r.voice && !transcripts.has(r.id) ? "[nota de voz no disponible]" : undefined),
        transcript: transcripts.get(r.id),
      }))
      const messages = [...ctx, ...fresh]
        .filter((m) => m.text || m.transcript)
        .sort((a, b) => idx.get(a.id) - idx.get(b.id))
      if (!messages.some((m) => !m.context)) throw new Error("Esos mensajes no tienen texto ni audio que procesar.")

      ui.status = "Decidiendo pasos…"
      schedule()
      const result = await send({
        type: "api",
        path: "/api/extension/inbox",
        method: "POST",
        body: { jid, isGroup: isGroupChat(), messages, review },
      })
      ui.selected.clear()
      ui.review = null
      await refreshState(jid)
      ui.last = { jid, result }
      if (jid === ui.jid) openSheet("result", result)
    } catch (e) {
      toast(e.message, "err")
    } finally {
      ui.mode = "idle"
      ui.status = ""
      schedule()
    }
  }

  // ── Resultado y aprobación ─────────────────────────────────────
  function resultView(r) {
    const box = h("div", {})
    if (r.resumen) box.append(h("div", {}, r.resumen))
    for (const err of r.errors || []) box.append(h("div", { class: "duda" }, err))
    for (const c of r.created) {
      const what = c.tipo === "tarea" ? c.titulo : c.tipo === "prospecto" || c.tipo === "propuesta" ? "" : (c.descripcion || c.taskTitle || "").slice(0, 120)
      const undo = c.undo?.length ? h("button", { class: "link", onclick: async () => {
        undo.disabled = true
        try {
          const res = await send({ type: "api", path: "/api/extension/inbox/commit", method: "POST", body: { action: "undo", events: c.undo } })
          c.undo = null
          undo.replaceWith(muted(res.label || "Deshecho"))
          await refreshState()
        } catch (e) { toast(e.message, "err"); undo.disabled = false }
      } }, "Deshacer") : null
      box.append(h("div", { class: "card ok" },
        h("div", {}, `✓ ${c.label}${what ? `: ${what}` : ""}`), undo || "",
        muted([nameIn(options.projects, c.projectId), c.tipo === "tarea" ? nameIn(options.people, c.assigneeId) : null, c.fecha].filter(Boolean).join(" · ")),
      ))
    }
    // Lo propuesto de esta corrida que sigue pendiente (puede haberse aprobado ya desde otra vista).
    const still = r.pending.filter((p) => ui.st.pending.some((q) => q.id === p.id)).map((p) => ui.st.pending.find((q) => q.id === p.id))
    if (still.length) box.append(itemsView(still))
    if (!r.created.length && !r.pending.length) box.append(muted("No hay nada que hacer con estos mensajes."))
    if (r.respuestaSugerida) box.append(replyCard("Respuesta sugerida (no se envía sola)", r.respuestaSugerida))
    return box
  }

  const commit = (id, body) => send({ type: "api", path: "/api/extension/inbox/commit", method: "POST", body: { id, ...body } })

  function itemsView(items) {
    const box = h("div", {})
    const cards = items.map((item) => itemCard(item))
    if (cards.length > 1) {
      const all = h("button", {
        class: "btn",
        onclick: async () => {
          all.disabled = true
          none.disabled = true
          for (const c of cards) if (c.isConnected && c.approve) await c.approve(true)
          await afterResolve()
        },
      }, `Aprobar todo (${cards.length})`)
      const none = h("button", {
        class: "btn ghost",
        onclick: async () => {
          all.disabled = true
          none.disabled = true
          for (const c of cards) if (c.isConnected && c.discard) await c.discard(true)
          await afterResolve()
        },
      }, "Descartar todo")
      box.append(h("div", { class: "row" }, all, none))
    }
    box.append(...cards)
    return box
  }

  async function afterResolve() {
    const keep = ui.sheet
    await refreshState()
    if (keep?.kind === "pending" && !ui.st.pending.length) return closeSheet()
    if (keep?.kind === "pending") renderSheet()
  }

  // Resumen de una propuesta de cambio a la ficha del prospecto.
  function salesHead(item) {
    const v = item.ventas || {}
    if (item.tipo === "propuesta") return `${v.empresa || v.negocio || v.nombre || chatName()}${v.necesidad ? ` · ${v.necesidad}` : ""}`
    const stage = (options.stages || []).find((x) => x.key === v.etapa)?.label
    return [stage && `Etapa: ${stage}`, v.precio && `Precio: $${Number(v.precio).toLocaleString("es-MX")}`, v.motivo, v.siguientePaso, v.fechaSeguimiento && `📅 ${shortDate(v.fechaSeguimiento)}`,
      !stage && !v.siguientePaso ? [v.negocio, v.necesidad, v.presupuesto].filter(Boolean).join(" · ") : null].filter(Boolean).join(" · ") || "Datos de la venta"
  }

  function itemCard(item) {
    const onTask = item.tipo === "actualizar_tarea" || item.tipo === "completar_tarea"
    const sales = item.tipo === "prospecto" || item.tipo === "propuesta"
    const head = sales ? salesHead(item)
      : item.tipo === "tarea"
        ? [item.titulo, nameIn(options.people, item.assigneeId) && `→ ${nameIn(options.people, item.assigneeId)}`, item.fecha && `📅 ${shortDate(item.fecha)}`].filter(Boolean).join(" · ")
        : onTask ? item.taskTitle || "(tarea)" : (item.descripcion || "").slice(0, 160)
    const card = h("div", { class: "card warn" },
      h("div", {}, h("span", { class: "muted" }, KIND_LABEL[item.tipo] + " · "), h("span", { class: "what" }, head)),
      item.duda ? h("div", { class: "duda" }, `⚠ ${item.duda}`) : null,
    )
    // Campos de edición (ocultos hasta «Editar»).
    const tipo = onTask || sales ? null : select([{ id: "tarea", name: "Tarea nueva" }, { id: "nota_proyecto", name: "Nota de bitácora" }], item.tipo)
    const titulo = h("input", { value: item.titulo || "", placeholder: "Título de la tarea" })
    const desc = h("textarea", { value: item.descripcion || "" })
    const cita = h("textarea", { value: item.cita || "", placeholder: "Lo que dijo el contacto, textual" })
    const project = select(options.projects, item.projectId, "Sin proyecto")
    const who = select(options.people, item.assigneeId, "Sin responsable")
    const fecha = h("input", { type: "date", value: item.fecha || "" })
    const v = item.ventas || {}
    const vf = {}
    const vin = (key, label, attrs = {}) => { vf[key] = h("input", { value: v[key] || "", ...attrs }); return [h("label", {}, label), vf[key]] }
    let form
    if (item.tipo === "prospecto") {
      vf.etapa = select((options.stages || []).map((x) => ({ id: x.key, name: x.label })), v.etapa, "(sin cambio)")
      const decision = v.etapa || v.precio // los datos ya se guardaron solos: aquí solo se decide
      form = h("div", { style: "display:none" },
        h("label", {}, "Etapa"), vf.etapa, ...vin("precio", "Precio acordado (pesos)", { type: "number" }), ...vin("motivo", "Motivo (si se perdió)"),
        ...(decision ? [] : [...vin("negocio", "Negocio"), ...vin("necesidad", "Qué necesita"), ...vin("presupuesto", "Presupuesto"),
          ...vin("siguientePaso", "Próximo paso"), ...vin("fechaSeguimiento", "Fecha", { type: "date" })]))
    } else if (item.tipo === "propuesta") {
      form = h("div", { style: "display:none" },
        ...vin("nombre", "Nombre"), ...vin("empresa", "Negocio / empresa"), ...vin("giro", "Giro"), ...vin("necesidad", "Qué necesita"), ...vin("presupuesto", "Presupuesto"),
        h("label", {}, "Notas para la propuesta"), desc, h("label", {}, "Lo que se dijo"), cita)
    } else if (onTask) {
      form = h("div", { style: "display:none" }, item.tipo === "actualizar_tarea" ? [h("label", {}, "Qué agregarle"), desc, h("label", {}, "Lo que se dijo"), cita] : muted("Se marcará como hecha."))
    } else {
      form = h("div", { style: "display:none" },
        h("label", {}, "Tipo"), tipo, h("label", {}, "Título"), titulo, h("label", {}, "Detalle"), desc,
        h("label", {}, "Lo que se dijo (va en la tarea)"), cita,
        h("label", {}, "Proyecto"), project, h("label", {}, "Responsable"), who,
        h("label", {}, "Fecha (tarea: límite · nota: cuándo pasó)"), fecha)
    }
    card.append(form)

    const done = (text, ok) => {
      card.replaceChildren(h("div", {}, text))
      card.className = `card${ok ? " ok" : ""}`
      card.approve = card.discard = null
    }
    const collect = () => sales
      ? { tipo: item.tipo, descripcion: desc.value, cita: cita.value, ventas: { ...v, ...Object.fromEntries(Object.entries(vf).map(([k, el]) => [k, el.value || null])) } }
      : {
          tipo: tipo ? tipo.value : item.tipo, titulo: titulo.value, descripcion: desc.value, cita: cita.value,
          projectId: onTask ? item.projectId : project.value || null, assigneeId: onTask ? null : who.value || null,
          fecha: onTask ? null : fecha.value || null, taskId: item.taskId, taskTitle: item.taskTitle,
        }
    const approve = h("button", { class: "btn sm", onclick: () => card.approve() }, "Aprobar")
    const edit = h("button", { class: "btn ghost sm", onclick: () => { form.style.display = form.style.display === "none" ? "block" : "none" } }, "Editar")
    const discard = h("button", { class: "btn ghost sm", onclick: () => card.discard() }, "Descartar")
    card.approve = async (silent) => {
      if (approve.disabled) return
      approve.disabled = true
      try {
        const res = await commit(item.id, { action: "approve", item: collect() })
        if (!res.ok) throw new Error(res.label || "No se pudo")
        done(`✓ ${res.label}`, true)
        if (!silent) await afterResolve()
      } catch (e) {
        toast(e.message, "err")
        approve.disabled = false
        form.style.display = "block"
      }
    }
    card.discard = async (silent) => {
      try {
        await commit(item.id, { action: "discard" })
        done("Descartado", false)
        if (!silent) await afterResolve()
      } catch (e) {
        toast(e.message, "err")
      }
    }
    card.append(h("div", { class: "row" }, approve, edit, discard))
    return card
  }

  function replyCard(title, text, onPasted) {
    const ta = h("textarea", { value: text })
    return h("div", { class: "card" },
      muted(title), ta,
      h("div", { class: "row" },
        h("button", { class: "btn sm", onclick: () => { if (pasteInChat(ta.value)) onPasted?.() } }, "Pegar en el chat"),
        h("button", { class: "btn ghost sm", onclick: () => navigator.clipboard.writeText(ta.value).then(() => toast("Copiada", "ok", { ms: 1500 })) }, "Copiar"),
      ))
  }

  // ── Tareas terminadas: avisar al cliente ───────────────────────
  function noticesView(jid, notices) {
    const box = h("div", {})
    const act = (taskId, action) => send({ type: "api", path: "/api/extension/inbox/notice", method: "POST", body: { jid, taskId, action } })
    for (const n of notices) {
      const card = h("div", { class: "card ok" })
      const close = async (action) => {
        try {
          await act(n.taskId, action)
          card.remove()
          await refreshState(jid)
          if (!ui.st.notices.length) closeSheet()
        } catch (e) {
          toast(e.message, "err")
        }
      }
      const draft = h("button", {
        class: "btn sm",
        onclick: async () => {
          draft.disabled = true
          try {
            const { text } = await act(n.taskId, "draft")
            draft.replaceWith(replyCard("Aviso para el cliente (no se envía solo)", text, () => close("sent")))
          } catch (e) {
            toast(e.message, "err")
            draft.disabled = false
          }
        },
      }, "Redactar aviso")
      card.append(
        h("div", {}, `✅ ${n.assignee ? `${n.assignee} terminó` : "Terminada"}: ${n.title}`),
        h("div", { class: "row" }, draft,
          h("button", { class: "btn ghost sm", onclick: () => close("sent") }, "Ya avisé"),
          h("button", { class: "btn ghost sm", onclick: () => close("skipped") }, "No avisar")),
      )
      box.append(card)
    }
    return box
  }

  function pasteInChat(text) {
    const box = document.querySelector(SEL.composer)
    if (!box) {
      toast("No encontré la caja de texto del chat", "err")
      return false
    }
    box.focus()
    document.execCommand("insertText", false, text)
    return true
  }

  // ── Marcas en las burbujas, transcripciones y lista de chats ───
  const bubble = (el) => el.querySelector('[data-testid="msg-container"]') || el

  function usedTitle(u) {
    const when = new Date(u.at).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
    const steps = (u.run && ui.st.runs[u.run]) || []
    return [`Usado por el piloto el ${when}`, ...(steps.length ? steps.map((s) => `• ${s}`) : ["• No generó pasos"])].join("\n")
  }

  // Transcripción bajo una nota de voz ya procesada (dentro de la fila de WhatsApp).
  function injectTranscript(el, text, mine) {
    const row = el.parentElement?.closest('[role="row"]') || el.parentElement
    if (!row) return
    let tr = row.querySelector(":scope > .amx-tr")
    if (!tr) {
      tr = document.createElement("div")
      tr.className = "amx-tr"
      tr.title = "Transcripción del piloto (clic para ver completa)"
      tr.addEventListener("click", () => {
        tr.dataset.open = tr.dataset.open ? "" : "1"
        tr.style.webkitLineClamp = tr.dataset.open ? "unset" : "2"
      })
      tr.style.cssText = "display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:pre-wrap;cursor:pointer;" +
        "font-size:12.5px;line-height:1.35;color:#c7c9cc;background:rgba(79,70,229,.14);border-left:2px solid #6366f1;border-radius:6px;padding:4px 8px;margin:2px 0 6px;"
      row.appendChild(tr)
    }
    if (tr.dataset.text !== text) {
      tr.dataset.text = text
      tr.textContent = `📝 ${text}`
    }
    const b = bubble(el).getBoundingClientRect()
    const r = row.getBoundingClientRect()
    const ml = mine ? "auto" : `${Math.max(0, Math.round(b.left - r.left))}px`
    const mr = mine ? `${Math.max(0, Math.round(r.right - b.right))}px` : "0px"
    const mw = `${Math.round(Math.max(b.width, 260))}px`
    if (tr.style.marginLeft !== ml) tr.style.marginLeft = ml
    if (tr.style.marginRight !== mr) tr.style.marginRight = mr
    if (tr.style.maxWidth !== mw) tr.style.maxWidth = mw
  }

  function placeMarks() {
    scheduled = false
    marks.replaceChildren()
    placeBadges()
    renderPanel()
    const st = ui.st
    if (!st?.config || !ui.jid || chatJid() !== ui.jid) return
    const all = rows()
    // Solo lo que se ve dentro del área de mensajes (no encima del encabezado ni de la caja de texto).
    const view = scroller()?.getBoundingClientRect() || { top: 70, bottom: window.innerHeight - 70 }
    for (const [i, el] of all.entries()) {
      const id = el.dataset.id
      const used = st.usedMap.get(id)
      const mine = isMine(el)
      if (used?.transcript && isVoice(el)) injectTranscript(el, used.transcript, mine)
      const b = bubble(el).getBoundingClientRect()
      if (b.top < view.top || b.top + 24 > view.bottom) continue
      const x = mine ? b.left - 34 : b.right + 8
      if (ui.mode === "select" && !used) {
        const on = ui.selected.has(id)
        const pick = h("div", { class: `pick${on ? " on" : ""}`, title: "Elegir (Shift+clic: rango)", onclick: (e) => togglePick(i, e.shiftKey) }, on ? "✓" : "")
        pick.style.left = `${x}px`
        pick.style.top = `${b.top + 4}px`
        marks.append(pick)
        if (on) {
          const hl = h("div", { class: "hl" })
          Object.assign(hl.style, { left: `${b.left - 3}px`, top: `${b.top - 3}px`, width: `${b.width + 6}px`, height: `${b.height + 6}px` })
          marks.append(hl)
        }
      } else if (used) {
        const chip = h("div", { class: "used", title: usedTitle(used) }, "🤖✓")
        chip.style.left = `${mine ? b.left - 42 : b.right + 6}px`
        chip.style.top = `${b.top + 4}px`
        marks.append(chip)
      }
    }
  }

  // Lista de chats: el tipo de cada chat configurado (🟢 cliente, 🟡 prospecto,
  // 🔵 equipo, 🟣 proveedor; los «otro» sin marca) y • si tiene mensajes sin
  // leer; «?» en los que tienen mensajes sin leer y nadie ha clasificado.
  // La lista no expone el jid, así que se compara por nombre.
  const listTitle = (item) => item.querySelector("span[title]")?.getAttribute("title") || ""
  const isUnread = (item) => [...item.querySelectorAll("[aria-label]")].some((e) => SEL.unread.test(e.getAttribute("aria-label") || ""))
  const kindByName = () => new Map((options?.chats || []).map((c) => [c.name, c.kind || "cliente"]))
  function placeBadges() {
    if (!options) return
    const kinds = kindByName()
    for (const item of document.querySelectorAll(SEL.listItem)) {
      const title = listTitle(item)
      if (!title) continue
      const kind = kinds.get(title)
      const unread = isUnread(item)
      if (kind === "otro" || (!kind && !unread)) continue
      const b = item.getBoundingClientRect()
      if (!b.height || b.bottom < 0 || b.top > window.innerHeight) continue
      const k = kind ? kindOf(kind) : null
      const tag = h("span", { class: `badge${unread ? " hot" : ""}`, title: k ? `${k.name}${unread ? " · mensajes sin leer" : ""}` : "Sin clasificar en el piloto" }, k ? `${k.dot}${unread ? "•" : ""}` : "?")
      tag.style.top = `${b.top + 4}px`
      tag.style.left = `${b.left + 4}px`
      marks.append(tag)
    }
  }

  // ── Actividad del chat (para la bandeja) ───────────────────────
  // Al tener un chat abierto se manda cuándo fue el último mensaje del
  // contacto y el último mío: así la bandeja sabe quién espera respuesta.
  const activitySent = new Map()
  function rowTime(r) {
    if (!r?.date) return null
    const m = (r.at || "").match(/(\d{1,2}):(\d{2})\s*([ap])?\.?\s*m?/i)
    if (!m) return null
    let hh = +m[1]
    if (m[3]) hh = (hh % 12) + (/p/i.test(m[3]) ? 12 : 0)
    const d = new Date(r.date)
    d.setHours(hh, +m[2], 0, 0)
    return d.toISOString()
  }
  async function reportActivity() {
    const cfg = ui.st?.config
    if (!cfg || cfg.kind === "otro" || ui.mode === "busy" || chatJid() !== ui.jid) return
    const list = readRows(rows().slice(-40))
    const lastIn = rowTime([...list].reverse().find((r) => !r.mine))
    const lastOut = rowTime([...list].reverse().find((r) => r.mine))
    const sig = `${lastIn}|${lastOut}`
    if ((!lastIn && !lastOut) || activitySent.get(ui.jid) === sig) return
    activitySent.set(ui.jid, sig)
    send({ type: "api", path: "/api/extension/inbox/chat", method: "POST", body: { jid: ui.jid, activity: { lastIn, lastOut } } }).catch(() => activitySent.delete(ui.jid))
  }

  // ── Bandeja: lo que te toca en todo el número ──────────────────
  const inbox = { data: null, loading: false, at: 0 }
  async function loadBoard() {
    if (inbox.loading) return
    inbox.loading = true
    try {
      await loadOptions()
      inbox.data = await send({ type: "api", path: "/api/extension/inbox/board" })
      inbox.at = Date.now()
      if (inbox.data.chats) options.chats = inbox.data.chats.map((c) => ({ ...c, jid: "" }))
    } catch (e) {
      inbox.data = { error: e.message, sections: [] }
    } finally {
      inbox.loading = false
      panelSig = ""
      if (ui.sheet?.kind === "inbox") renderSheet()
      schedule()
    }
  }
  // Chats de la lista con mensajes sin leer (se ven en vivo, sin esperar al servidor).
  function unreadFromList() {
    const kinds = kindByName()
    const out = { configured: [], unclassified: [] }
    for (const item of document.querySelectorAll(SEL.listItem)) {
      const title = listTitle(item)
      if (!title || !isUnread(item)) continue
      const kind = kinds.get(title)
      if (kind === "otro") continue
      ;(kind ? out.configured : out.unclassified).push({ name: title, kind, line: "Mensajes sin leer" })
    }
    return out
  }
  const unreadSig = () => { const l = unreadFromList(); return [...l.configured, ...l.unclassified].map((i) => i.name).join("|") }
  function boardCount() {
    const secs = inbox.data?.sections || []
    const n = (key) => secs.find((x) => x.key === key)?.items.length || 0
    const live = unreadFromList()
    const waiting = new Set([...(secs.find((x) => x.key === "esperando")?.items || []).map((i) => i.name), ...live.configured.map((i) => i.name)])
    return n("hoy") + waiting.size + n("propuestas") + live.unclassified.length
  }
  // Contenido de la bandeja (portada del panel y subvista «Bandeja»).
  function boardContent() {
    const secs = inbox.data?.sections || []
    const live = unreadFromList()
    const merged = secs.map((sec) => {
      if (sec.key !== "esperando") return sec
      const have = new Set(sec.items.map((i) => i.name))
      return { ...sec, items: [...sec.items, ...live.configured.filter((i) => !have.has(i.name))] }
    })
    const known = new Set(merged.flatMap((sec) => sec.items.map((i) => i.name)))
    merged.push({ key: "nuevos", title: "🆕 Sin clasificar (mensajes sin leer)", items: live.unclassified.filter((i) => !known.has(i.name)) })
    const out = []
    if (inbox.data?.error) out.push(card("err", ctitle("No pude cargar la bandeja"), ctext(inbox.data.error)))
    if (!inbox.data && inbox.loading) out.push(card("soft", h("div", { class: "ctitle" }, h("span", { class: "spin" }), "Cargando la bandeja…")))
    for (const sec of merged) {
      if (!sec.items.length) continue
      out.push(h("div", { class: "sec" }, h("h4", {}, `${sec.title} · ${sec.items.length}`),
        sec.items.map((it) => h("div", { class: `it${it.hot ? " hot" : ""}`, title: "Abrir el chat", onclick: () => openChat(it.name) },
          h("span", { class: "nm" }, `${it.kind ? kindOf(it.kind).dot + " " : ""}${it.name}`), h("span", { class: "ln" }, it.line)))))
    }
    if (!out.length && inbox.data) out.push(card("ok", ctitle("🎉 Nada pendiente"), ctext("Ningún chat espera respuesta ni seguimiento.")))
    out.push(muted("«Esperan tu respuesta» y «se enfrían» se actualizan cada vez que abres un chat con el piloto."))
    return out
  }

  // Abre un chat de la lista por su nombre (si no está a la vista, lo busca).
  async function openChat(name) {
    const find = () => [...document.querySelectorAll(SEL.listItem)].find((it) => listTitle(it) === name)
    let it = find()
    if (!it) {
      const search = document.querySelector('#side [contenteditable="true"], [data-testid="chat-list-search"] [contenteditable="true"], #side input[type="text"]')
      if (search) {
        search.focus()
        if (search.isContentEditable) {
          document.execCommand("selectAll")
          document.execCommand("insertText", false, name)
        } else {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(search, name)
          search.dispatchEvent(new Event("input", { bubbles: true }))
        }
        for (let i = 0; i < 12 && !it; i++) {
          await sleep(300)
          it = find()
        }
      }
    }
    if (!it) {
      navigator.clipboard.writeText(name).catch(() => {})
      toast(`No encontré «${name}» en la lista; copié el nombre para que lo busques.`, "warn")
      return
    }
    const target = it.querySelector('[role="gridcell"]') || it.querySelector("[tabindex]") || it
    for (const type of ["mousedown", "mouseup", "click"]) target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }))
    if (ui.sheet?.kind === "inbox") closeSheet()
  }

  let scheduled = false
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(placeMarks) } }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
  document.addEventListener("scroll", schedule, true)
  window.addEventListener("resize", schedule)
  loadOptions().then(() => loadBoard()).catch((e) => { optError = e.message; panelSig = ""; schedule() }) // marcas de la lista y bandeja
  setInterval(() => { if (options && !inbox.loading && Date.now() - inbox.at > 120_000) loadBoard() }, 30_000)
  setInterval(reportActivity, 5000)
  schedule()

  // ── Cambio de chat: limpiar y cargar su estado ─────────────────
  setInterval(() => {
    schedule()
    const jid = chatJid()
    blindSince = !jid && chatName() ? blindSince || Date.now() : 0
    if (jid === ui.jid) return
    if (ui.mode === "busy") return // termina lo que está haciendo; luego se actualiza
    Object.assign(ui, { jid, st: null, error: "", mode: "idle", status: "", selected: new Set(), lastPick: null, review: null })
    closeSheet()
    panelSig = ""
    if (jid) refreshState(jid)
  }, 1000)
})()
