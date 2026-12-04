// Piloto de WhatsApp Web: escucha notas de voz y lee mensajes del chat
// abierto y, según la configuración de ESE chat (guardada en el dashboard),
// propone tareas / notas de bitácora, actualizar o completar tareas que ya
// existen y una respuesta; todo se aprueba o edita (salvo con el autopiloto
// encendido, que crea lo seguro solo). Avisa cuando una tarea del chat se
// terminó para decírselo al cliente.
// Backend: /api/extension/inbox* (lib/inbox/*). Guía: docs/agent-guides/piloto-whatsapp.md
//
// Interfaz: una barra sobre la caja de texto («N nuevos · Procesar · Elegir
// mensajes», el progreso, lo pendiente), una tarjeta encima (configuración,
// resultado, por aprobar, avisos) y marcas en las burbujas: 🤖✓ en lo ya usado
// (al pasar el mouse: qué generó) y la transcripción bajo las notas de voz
// usadas. «Elegir mensajes» pone casillas (Shift+clic = rango); lo elegido se
// procesa y lo ya usado alrededor va como contexto. Lo usado vive en el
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
  // Una barra sobre la caja de texto (cambia según el momento), una tarjeta
  // encima para configurar / ver el resultado / aprobar, y una capa con las
  // marcas de cada burbuja (🤖✓ usado, casillas al elegir mensajes).
  const host = document.createElement("div")
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646; inset: 0 auto auto 0;"
  const root = host.attachShadow({ mode: "open" })
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .bar { position: fixed; display: none; align-items: center; gap: 6px; flex-wrap: wrap; background: #0b0b0f; color: #f4f4f5;
             border: 1px solid #27272a; border-radius: 12px; padding: 6px 8px 6px 12px; font-size: 13px; box-shadow: 0 8px 24px rgba(0,0,0,.4); }
      .bar .lbl { margin-right: 4px; } .bar .lbl b { color: #a5b4fc; font-weight: 600; }
      .bar .hint { color: #71717a; font-size: 11px; }
      .chip { border: 1px solid #3f3f46; background: #18181b; color: #e4e4e7; border-radius: 999px; padding: 3px 9px; font-size: 12px; cursor: pointer; }
      .chip.warn { border-color: #b45309; color: #fde68a; } .chip.ok { border-color: #166534; color: #bbf7d0; } .chip.ap { border-color: #4f46e5; color: #c7d2fe; cursor: default; }
      .sheet { position: fixed; display: none; overflow-y: auto; background: #0b0b0f; color: #f4f4f5; border: 1px solid #27272a; border-radius: 14px;
               box-shadow: 0 16px 40px rgba(0,0,0,.5); padding: 14px; font-size: 13px; }
      .sheet .top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
      .x { background: none; border: 0; color: #a1a1aa; font-size: 18px; cursor: pointer; line-height: 1; }
      h3 { margin: 0; font-size: 14px; } .muted { color: #a1a1aa; font-size: 12px; }
      label { display: block; margin: 8px 0 3px; color: #a1a1aa; font-size: 12px; }
      select, input, textarea { width: 100%; padding: 7px 9px; border-radius: 8px; border: 1px solid #27272a; background: #18181b; color: #f4f4f5; font-size: 13px; outline: none; }
      textarea { min-height: 64px; resize: vertical; }
      .check { display: flex; gap: 8px; align-items: center; color: #e4e4e7; margin-top: 10px; } .check input { width: auto; }
      .row { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; align-items: center; }
      button.btn { border: 0; border-radius: 8px; padding: 6px 11px; font-size: 13px; cursor: pointer; background: #4f46e5; color: white; }
      button.btn.ghost { background: #27272a; color: #e4e4e7; } button.btn:disabled { opacity: .5; cursor: default; }
      button.btn.sm { padding: 4px 9px; font-size: 12px; }
      .card { border: 1px solid #27272a; border-radius: 10px; padding: 10px; margin-top: 8px; }
      .card.ok { border-color: #166534; } .card.warn { border-color: #b45309; }
      .what { font-weight: 600; } .duda { color: #fbbf24; font-size: 12px; margin-top: 4px; }
      .sep { border-top: 1px solid #27272a; margin: 12px 0; }
      .badge { position: absolute; font-size: 11px; background: #0b0b0f; color: #a5b4fc; border: 1px solid #27272a; border-radius: 999px; padding: 1px 5px; pointer-events: none; }
      .badge.hot { border-color: #6366f1; color: #fff; background: #4f46e5; }
      .used { position: absolute; font-size: 11px; background: #0b0b0f; color: #86efac; border: 1px solid #166534; border-radius: 999px; padding: 1px 6px; cursor: help; }
      .pick { position: absolute; width: 22px; height: 22px; border-radius: 6px; border: 2px solid #a1a1aa; background: #0b0b0f; cursor: pointer; display: flex; align-items: center; justify-content: center; color: white; font-size: 14px; }
      .pick.on { background: #4f46e5; border-color: #4f46e5; }
      .hl { position: absolute; border: 2px solid #6366f1; border-radius: 10px; background: rgba(99,102,241,.12); pointer-events: none; }
    </style>
    <div class="marks"></div>
    <div class="sheet"></div>
    <div class="bar"></div>`
  document.documentElement.appendChild(host)
  const bar = root.querySelector(".bar")
  const sheet = root.querySelector(".sheet")
  const marks = root.querySelector(".marks")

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
  const KIND_LABEL = { tarea: "Tarea nueva", nota_proyecto: "Nota de bitácora", actualizar_tarea: "Actualizar tarea", completar_tarea: "Marcar tarea como hecha" }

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
    sheet: null,       // { kind, data }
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
    barSig = ""
    schedule()
  }

  // ── Barra ──────────────────────────────────────────────────────
  let barSig = ""
  function renderBar() {
    const cfg = ui.st?.config
    const fresh = newRows()
    const audios = fresh.filter(isVoice).length
    const selAudios = ui.mode === "select" ? rows().filter((el) => ui.selected.has(el.dataset.id) && isVoice(el)).length : 0
    const sig = JSON.stringify([ui.jid, ui.error, !!ui.st, !!cfg, cfg?.autoCreate, ui.mode, ui.status, fresh.length, audios, ui.selected.size, selAudios, ui.st?.pending.length, ui.st?.notices.length, !!ui.review])
    if (sig === barSig) return
    barSig = sig
    bar.replaceChildren()
    const btn = (text, onclick, cls = "btn sm") => h("button", { class: cls, onclick }, text)

    if (ui.error) return bar.append(h("span", { class: "lbl" }, "🤖 ", h("span", { class: "duda" }, ui.error)), btn("Reintentar", () => refreshState(), "btn ghost sm"))
    if (!ui.st) return bar.append(h("span", { class: "lbl" }, "🤖 …"))
    if (!cfg) return bar.append(h("span", { class: "lbl" }, "🤖 Piloto"), btn("Configurar este chat", () => openSheet("config")))
    if (ui.mode === "busy") return bar.append(h("span", { class: "lbl" }, "🤖 ", ui.status))

    if (ui.mode === "select") {
      bar.append(
        h("span", { class: "lbl" }, "🤖 ", h("b", {}, plural(ui.selected.size, "seleccionado", "seleccionados")), selAudios ? ` · ${plural(selAudios, "audio", "audios")}` : ""),
        h("button", { class: "btn sm", disabled: !ui.selected.size, onclick: () => processSelection() }, "Procesar"),
        btn("Últimos días…", () => openSheet("days"), "btn ghost sm"),
        btn("Cancelar", () => { ui.mode = "idle"; ui.selected.clear(); ui.review = null; schedule() }, "btn ghost sm"),
        h("span", { class: "hint" }, "Clic en las casillas · Shift+clic para un rango"),
      )
      return
    }

    bar.append(h("span", { class: "lbl" }, "🤖 ",
      fresh.length ? h("b", {}, plural(fresh.length, "nuevo", "nuevos")) : "Sin mensajes nuevos",
      audios ? ` (${plural(audios, "audio", "audios")})` : ""))
    if (fresh.length) bar.append(btn(fresh.length > MAX_BATCH ? `Procesar últimos ${MAX_BATCH}` : "Procesar", () => processNew()))
    bar.append(btn("Elegir mensajes", () => { ui.mode = "select"; ui.selected.clear(); ui.lastPick = null; schedule() }, "btn ghost sm"))
    if (fresh.length) bar.append(btn("Ignorar", async () => { await ignored.add(ui.jid, fresh.map((el) => el.dataset.id)); ui.ign = await ignored.get(ui.jid); schedule() }, "btn ghost sm"))
    if (ui.st.pending.length) bar.append(h("button", { class: "chip warn", onclick: () => openSheet("pending") }, `⏳ ${ui.st.pending.length} por aprobar`))
    if (ui.st.notices.length) bar.append(h("button", { class: "chip ok", onclick: () => openSheet("notices") }, `📣 ${ui.st.notices.length} por avisar`))
    if (cfg.autoCreate) bar.append(h("span", { class: "chip ap", title: "Lo seguro se crea sin preguntar" }, "Autopiloto"))
    bar.append(h("button", { class: "chip", title: "Configuración del chat", onclick: () => openSheet("config") }, "⚙️"))
  }

  // ── Tarjeta ────────────────────────────────────────────────────
  function openSheet(kind, data) {
    ui.sheet = { kind, data }
    renderSheet()
  }
  function closeSheet() {
    ui.sheet = null
    sheet.style.display = "none"
    sheet.replaceChildren()
  }
  function renderSheet() {
    if (!ui.sheet || !ui.st) return closeSheet()
    const { kind, data } = ui.sheet
    const titles = { config: "Piloto · " + chatName(), result: "Resultado", pending: "Por aprobar", notices: "Terminadas: ¿avisar al cliente?", days: "Elegir los últimos días" }
    sheet.replaceChildren(h("div", { class: "top" }, h("h3", {}, titles[kind]), h("button", { class: "x", title: "Cerrar", onclick: closeSheet }, "×")))
    if (kind === "config") sheet.append(configForm(ui.jid, chatName(), ui.st.config, options))
    if (kind === "result") sheet.append(resultView(data))
    if (kind === "pending") sheet.append(ui.st.pending.length ? itemsView(ui.st.pending) : muted("No hay nada por aprobar."))
    if (kind === "notices") sheet.append(ui.st.notices.length ? noticesView(ui.jid, ui.st.notices) : muted("No hay tareas terminadas por avisar."))
    if (kind === "days") sheet.append(daysForm())
    sheet.style.display = "block"
    positionUi()
  }

  function configForm(jid, name, cfg, opts) {
    const project = select(opts.projects, cfg?.projectId, "Sin proyecto")
    const mode = select(MODES, cfg?.mode || "auto")
    const who = select(opts.people, cfg?.defaultAssigneeId, "Nadie (preguntar)")
    const ctx = h("textarea", {
      value: cfg?.clientContext || "",
      rows: 5,
      placeholder: "Ej.: Lessly es la dueña, no es técnica; suele describir como urgente o como falla cosas que son normales. Los pedidos se revisan en Shopify. Las decisiones de diseño las toma Fernando.",
    })
    const auto = h("input", { type: "checkbox", checked: !!cfg?.autoCreate })
    const save = h("button", {
      class: "btn",
      onclick: async () => {
        save.disabled = true
        try {
          await saveChat({ jid, name, isGroup: isGroupChat(), projectId: project.value || null, mode: mode.value, defaultAssigneeId: who.value || null, autoCreate: auto.checked, clientContext: ctx.value })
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
      h("label", {}, "Proyecto de este chat"), project,
      h("label", {}, "Qué sacar de los mensajes"), mode,
      h("label", {}, "Tareas sin responsable van a"), who,
      h("label", {}, "Contexto del cliente"), ctx,
      muted("Quién es quién en este chat, qué tanto sabe de lo técnico, cómo se expresa y cómo funcionan de verdad las cosas. El piloto lo usa para matizar lo que dice el cliente."),
      h("label", { class: "check" }, auto, "Autopiloto: crear lo seguro sin preguntar"),
      muted("Apagado, todo llega como propuesta para que lo apruebes o lo edites."),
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
      const what = c.tipo === "tarea" ? c.titulo : (c.descripcion || c.taskTitle || "").slice(0, 120)
      box.append(h("div", { class: "card ok" },
        h("div", {}, `✓ ${c.label}${what ? `: ${what}` : ""}`),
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

  function itemCard(item) {
    const onTask = item.tipo === "actualizar_tarea" || item.tipo === "completar_tarea"
    const head = item.tipo === "tarea"
      ? [item.titulo, nameIn(options.people, item.assigneeId) && `→ ${nameIn(options.people, item.assigneeId)}`, item.fecha].filter(Boolean).join(" · ")
      : onTask ? item.taskTitle || "(tarea)" : (item.descripcion || "").slice(0, 160)
    const card = h("div", { class: "card warn" },
      h("div", {}, h("span", { class: "muted" }, KIND_LABEL[item.tipo] + " · "), h("span", { class: "what" }, head)),
      item.duda ? h("div", { class: "duda" }, `⚠ ${item.duda}`) : null,
    )
    // Campos de edición (ocultos hasta «Editar»).
    const tipo = onTask ? null : select([{ id: "tarea", name: "Tarea nueva" }, { id: "nota_proyecto", name: "Nota de bitácora" }], item.tipo)
    const titulo = h("input", { value: item.titulo || "", placeholder: "Título de la tarea" })
    const desc = h("textarea", { value: item.descripcion || "" })
    const cita = h("textarea", { value: item.cita || "", placeholder: "Lo que dijo el contacto, textual" })
    const project = select(options.projects, item.projectId, "Sin proyecto")
    const who = select(options.people, item.assigneeId, "Sin responsable")
    const fecha = h("input", { type: "date", value: item.fecha || "" })
    const form = onTask
      ? h("div", { style: "display:none" }, item.tipo === "actualizar_tarea" ? [h("label", {}, "Qué agregarle"), desc, h("label", {}, "Lo que se dijo"), cita] : muted("Se marcará como hecha."))
      : h("div", { style: "display:none" },
          h("label", {}, "Tipo"), tipo, h("label", {}, "Título"), titulo, h("label", {}, "Detalle"), desc,
          h("label", {}, "Lo que se dijo (va en la tarea)"), cita,
          h("label", {}, "Proyecto"), project, h("label", {}, "Responsable"), who,
          h("label", {}, "Fecha (tarea: límite · nota: cuándo pasó)"), fecha)
    card.append(form)

    const done = (text, ok) => {
      card.replaceChildren(h("div", {}, text))
      card.className = `card${ok ? " ok" : ""}`
      card.approve = card.discard = null
    }
    const approve = h("button", { class: "btn sm", onclick: () => card.approve() }, "Aprobar")
    const edit = h("button", { class: "btn ghost sm", onclick: () => { form.style.display = form.style.display === "none" ? "block" : "none" } }, "Editar")
    const discard = h("button", { class: "btn ghost sm", onclick: () => card.discard() }, "Descartar")
    card.approve = async (silent) => {
      if (approve.disabled) return
      approve.disabled = true
      try {
        const res = await commit(item.id, {
          action: "approve",
          item: {
            tipo: tipo ? tipo.value : item.tipo, titulo: titulo.value, descripcion: desc.value, cita: cita.value,
            projectId: onTask ? item.projectId : project.value || null, assigneeId: onTask ? null : who.value || null,
            fecha: onTask ? null : fecha.value || null, taskId: item.taskId, taskTitle: item.taskTitle,
          },
        })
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
    positionUi()
    renderBar()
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

  function positionUi() {
    const footer = document.querySelector("#main footer")
    if (!footer || !chatName()) {
      bar.style.display = "none"
      sheet.style.display = "none"
      return
    }
    const f = footer.getBoundingClientRect()
    bar.style.display = "flex"
    bar.style.left = `${f.left + 12}px`
    bar.style.bottom = `${window.innerHeight - f.top + 8}px`
    bar.style.maxWidth = `${Math.max(280, f.width - 24)}px`
    if (ui.sheet) {
      sheet.style.display = "block"
      sheet.style.right = `${window.innerWidth - f.right + 12}px`
      sheet.style.bottom = `${window.innerHeight - f.top + 8 + bar.offsetHeight + 8}px`
      sheet.style.width = `${Math.min(440, f.width - 24)}px`
      sheet.style.maxHeight = `${Math.max(200, f.top - bar.offsetHeight - 110)}px`
    }
  }

  // Lista de chats: 🤖 en los configurados; 🤖• si además tienen mensajes sin leer.
  // La lista no expone el jid, así que se compara por nombre.
  function placeBadges() {
    const names = new Set((options?.chats || []).map((c) => c.name))
    if (!names.size) return
    for (const item of document.querySelectorAll(SEL.listItem)) {
      const title = item.querySelector("span[title]")?.getAttribute("title")
      if (!title || !names.has(title)) continue
      const b = item.getBoundingClientRect()
      if (!b.height || b.bottom < 0 || b.top > window.innerHeight) continue
      const unread = [...item.querySelectorAll("[aria-label]")].some((e) => SEL.unread.test(e.getAttribute("aria-label") || ""))
      const tag = h("span", { class: `badge${unread ? " hot" : ""}`, title: unread ? "Piloto: tiene mensajes sin leer" : "Configurado en el piloto" }, unread ? "🤖•" : "🤖")
      tag.style.top = `${b.top + 4}px`
      tag.style.left = `${b.left + 4}px`
      marks.append(tag)
    }
  }

  let scheduled = false
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(placeMarks) } }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
  document.addEventListener("scroll", schedule, true)
  window.addEventListener("resize", schedule)
  loadOptions().then(schedule).catch(() => {}) // para las marcas de la lista (sin conexión configurada, no pasa nada)
  schedule()

  // ── Cambio de chat: limpiar y cargar su estado ─────────────────
  setInterval(() => {
    schedule()
    const jid = chatJid()
    if (jid === ui.jid) return
    if (ui.mode === "busy") return // termina lo que está haciendo; luego se actualiza
    Object.assign(ui, { jid, st: null, error: "", mode: "idle", status: "", selected: new Set(), lastPick: null, review: null })
    closeSheet()
    barSig = ""
    if (jid) refreshState(jid)
  }, 1000)
})()
