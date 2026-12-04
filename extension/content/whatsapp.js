// Piloto de WhatsApp Web: escucha notas de voz y lee mensajes del chat
// abierto y, según la configuración de ESE chat (guardada en el dashboard),
// crea tareas / notas de bitácora, actualiza o completa tareas que ya existen
// (lo seguro solo, lo dudoso queda para aprobar) y avisa cuando una tarea del
// chat se terminó para decírselo al cliente.
// Backend: /api/extension/inbox* (lib/inbox/*). Guía: docs/agent-guides/piloto-whatsapp.md
//
// Funciona en chats individuales y en grupos. «Revisar historial» sube por la
// conversación para cargar los últimos N días y genera bitácora y/o tareas de
// lo que ya pasó. Un chat con «procesar al abrir» se procesa solo al abrirlo,
// y en la lista de chats se marcan los configurados (🤖) y si tienen mensajes
// sin leer (🤖•).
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
  // La configuración, lo pendiente de aprobar y los avisos viven en el
  // dashboard (whatsapp_chats / whatsapp_items). En el navegador solo quedan
  // los ids de mensajes ya procesados (waDone[jid]).
  const done = {
    async get(jid) {
      return ((await chrome.storage.local.get("waDone")).waDone || {})[jid] || []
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
  const states = new Map() // jid → { config, pending, notices }
  async function loadState(jid, force) {
    if (!force && states.has(jid)) return states.get(jid)
    const st = await send({ type: "api", path: `/api/extension/inbox/chat?jid=${encodeURIComponent(jid)}` })
    states.set(jid, st)
    return st
  }
  const saveChat = (body) => send({ type: "api", path: "/api/extension/inbox/chat", method: "POST", body })

  // v0.8 guardaba la configuración en el navegador, por nombre de chat: se sube una vez al dashboard.
  async function migrateLocal(jid, name) {
    const { waChats } = await chrome.storage.local.get("waChats")
    const old = waChats?.[name]
    if (!old?.mode) return false
    await saveChat({ jid, name, isGroup: isGroupChat(), projectId: old.projectId, mode: old.mode, defaultAssigneeId: old.defaultAssigneeId, autoCreate: old.autoCreate !== false, autoProcess: false })
    if (old.done?.length) await done.add(jid, old.done)
    delete waChats[name]
    await chrome.storage.local.set({ waChats })
    options = null
    return true
  }

  // ── UI (Shadow DOM propio) ─────────────────────────────────────
  const host = document.createElement("div")
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646; inset: 0 auto auto 0;"
  const root = host.attachShadow({ mode: "open" })
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .fab { position: fixed; right: 18px; bottom: 86px; border: 1px solid #27272a; background: #0b0b0f; color: #f4f4f5; border-radius: 999px;
             padding: 8px 14px; font-size: 13px; cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
      .fab b { color: #a5b4fc; }
      .panel { position: fixed; right: 18px; bottom: 130px; width: 380px; max-height: calc(100vh - 160px); overflow-y: auto; background: #0b0b0f; color: #f4f4f5;
               border: 1px solid #27272a; border-radius: 14px; box-shadow: 0 16px 40px rgba(0,0,0,.5); padding: 14px; font-size: 13px; display: none; }
      .panel.open { display: block; }
      h3 { margin: 0 0 2px; font-size: 14px; } .muted { color: #a1a1aa; font-size: 12px; }
      label { display: block; margin: 8px 0 3px; color: #a1a1aa; font-size: 12px; }
      select, input, textarea { width: 100%; padding: 7px 9px; border-radius: 8px; border: 1px solid #27272a; background: #18181b; color: #f4f4f5; font-size: 13px; outline: none; }
      textarea { min-height: 64px; resize: vertical; }
      .check { display: flex; gap: 8px; align-items: center; color: #e4e4e7; margin-top: 10px; } .check input { width: auto; }
      .row { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
      button.btn { border: 0; border-radius: 8px; padding: 8px 12px; font-size: 13px; cursor: pointer; background: #4f46e5; color: white; }
      button.btn.ghost { background: #27272a; color: #e4e4e7; } button.btn:disabled { opacity: .5; cursor: default; }
      .card { border: 1px solid #27272a; border-radius: 10px; padding: 10px; margin-top: 10px; }
      .card.ok { border-color: #166534; } .card.warn { border-color: #b45309; }
      .duda { color: #fbbf24; font-size: 12px; margin-top: 4px; }
      .sep { border-top: 1px solid #27272a; margin: 12px 0; }
      details summary { cursor: pointer; color: #a1a1aa; font-size: 12px; margin-top: 8px; }
      pre { white-space: pre-wrap; font-size: 12px; color: #d4d4d8; margin: 6px 0 0; }
      .badge { position: absolute; font-size: 11px; background: #0b0b0f; color: #a5b4fc; border: 1px solid #27272a; border-radius: 999px; padding: 1px 5px; pointer-events: none; }
      .badge.hot { border-color: #6366f1; color: #fff; background: #4f46e5; }
      .mini { position: absolute; font-size: 12px; border: 1px solid #27272a; background: #0b0b0f; color: #a5b4fc; border-radius: 999px; padding: 3px 8px; cursor: pointer; }
    </style>
    <button class="fab">🤖 <b>Piloto</b></button>
    <div class="panel"></div>
    <div class="minis"></div>`
  document.documentElement.appendChild(host)
  const panel = root.querySelector(".panel")
  const fab = root.querySelector(".fab")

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

  const MODES = [
    { id: "auto", name: "Decidir solo (tareas y bitácora)" },
    { id: "bitacora", name: "Todo a la bitácora del proyecto" },
    { id: "tareas", name: "Solo tareas" },
  ]

  fab.addEventListener("click", () => {
    panel.classList.toggle("open")
    if (panel.classList.contains("open")) render()
  })

  const muted = (text) => h("div", { class: "muted" }, text)
  const KIND_LABEL = { tarea: "Tarea nueva", nota_proyecto: "Nota de bitácora", actualizar_tarea: "Actualizar tarea", completar_tarea: "Marcar tarea como hecha" }
  let lastResult = null // { jid, result }

  async function render() {
    const name = chatName()
    const jid = chatJid()
    panel.replaceChildren()
    if (!name) return panel.append(muted("Abre un chat para usar el piloto."))
    if (!jid) return panel.append(h("h3", {}, name), muted("Este chat todavía no tiene mensajes cargados."))
    let opts, st
    try {
      opts = await loadOptions()
      st = await loadState(jid)
      if (!st.config && (await migrateLocal(jid, name))) st = await loadState(jid, true)
    } catch (e) {
      return panel.append(h("h3", {}, "Piloto de WhatsApp"), h("div", { class: "duda" }, e.message))
    }
    if (chatJid() !== jid) return // cambió de chat mientras cargaba
    const cfg = st.config
    panel.append(h("h3", {}, name), muted(cfg ? describe(cfg, opts) : "Chat sin configurar"))
    if (!cfg) return panel.append(configForm(jid, name, null, opts))

    const seen = await done.get(jid)
    const pending = rows().filter((r) => !seen.includes(r.dataset.id))
    const batch = pending.slice(-MAX_BATCH)
    panel.append(
      h("div", { class: "row" },
        h("button", { class: "btn", disabled: !batch.length, onclick: () => run(jid, readRows(batch)) },
          batch.length ? `Procesar ${batch.length} mensaje${batch.length === 1 ? "" : "s"} nuevo${batch.length === 1 ? "" : "s"}` : "Sin mensajes nuevos"),
        h("button", { class: "btn ghost", onclick: async () => { await done.add(jid, rows().map((r) => r.dataset.id)); render() } }, "Marcar todo como visto"),
        h("button", { class: "btn ghost", onclick: () => panel.replaceChildren(h("h3", {}, name), configForm(jid, name, cfg, opts)) }, "Ajustes"),
      ),
    )
    if (pending.length > MAX_BATCH) panel.append(muted(`Hay ${pending.length} sin procesar; se toman los últimos ${MAX_BATCH}. Para más, usa «Revisar historial».`))
    panel.append(reviewForm(jid, cfg))
    if (st.notices.length) panel.append(h("div", { class: "sep" }), noticesView(jid, st.notices))
    if (lastResult?.jid === jid) panel.append(h("div", { class: "sep" }), resultView(lastResult.result, opts))
    if (st.pending.length) panel.append(h("div", { class: "sep" }), pendingView(jid, st.pending, opts))
  }

  function describe(cfg, opts) {
    const p = opts.projects.find((x) => x.id === cfg.projectId)?.name || "sin proyecto"
    const who = opts.people.find((x) => x.id === cfg.defaultAssigneeId)?.name
    const mode = MODES.find((m) => m.id === cfg.mode)?.name
    return [p, mode, who && `tareas a ${who}`, cfg.autoCreate ? "lo seguro se crea solo" : "todo se aprueba a mano", cfg.autoProcess && "procesa al abrir", cfg.clientContext && "con contexto del cliente"].filter(Boolean).join(" · ")
  }

  const OUTPUTS = [
    { id: "ambos", name: "Bitácora y tareas" },
    { id: "bitacora", name: "Solo bitácora" },
    { id: "tareas", name: "Solo tareas" },
  ]

  function reviewForm(jid, cfg) {
    const days = h("input", { type: "number", min: 1, max: 90, value: 7 })
    const output = select(OUTPUTS, cfg.mode === "auto" ? "ambos" : cfg.mode)
    const auto = h("input", { type: "checkbox", checked: false })
    return h("details", {},
      h("summary", {}, "Revisar historial (conversación ya empezada)"),
      h("label", {}, "Días hacia atrás (hoy cuenta como 1)"), days,
      h("label", {}, "Qué generar"), output,
      h("label", { class: "check" }, auto, "Crear lo seguro sin preguntar (si no, todo queda para aprobar)"),
      h("div", { class: "row" },
        h("button", {
          class: "btn",
          onclick: () => reviewHistory(jid, Math.min(90, Math.max(1, Math.round(+days.value) || 7)), output.value, auto.checked),
        }, "Revisar"),
      ),
      muted("Sube por el chat para cargar esos días, escucha las notas de voz (en silencio) y propone notas consolidadas y los pendientes que siguen abiertos. Déjalo trabajar con el chat abierto."),
    )
  }

  function configForm(jid, name, cfg, opts) {
    const project = select(opts.projects, cfg?.projectId, "Sin proyecto")
    const mode = select(MODES, cfg?.mode || "auto")
    const who = select(opts.people, cfg?.defaultAssigneeId, "Nadie (preguntar)")
    const auto = h("input", { type: "checkbox", checked: cfg ? cfg.autoCreate : true })
    const onOpen = h("input", { type: "checkbox", checked: !!cfg?.autoProcess })
    const ctx = h("textarea", {
      value: cfg?.clientContext || "",
      rows: 5,
      placeholder: "Ej.: Lessly es la dueña, no es técnica; suele describir como urgente o como falla cosas que son normales. Los pedidos se revisan en Shopify. Las decisiones de diseño las toma Fernando.",
    })
    const save = h("button", {
      class: "btn",
      onclick: async () => {
        save.disabled = true
        try {
          await saveChat({ jid, name, isGroup: isGroupChat(), projectId: project.value || null, mode: mode.value, defaultAssigneeId: who.value || null, autoCreate: auto.checked, autoProcess: onOpen.checked, clientContext: ctx.value })
          // Chat nuevo: lo ya cargado cuenta como visto salvo los últimos 5, para no procesar todo el historial.
          if (!cfg) await done.add(jid, rows().slice(0, -5).map((r) => r.dataset.id))
          states.delete(jid)
          options = null
          render()
        } catch (e) {
          toast(e.message, "err")
          save.disabled = false
        }
      },
    }, "Guardar")
    return h("div", {},
      h("label", {}, "Proyecto de este chat"), project,
      h("label", {}, "Qué hacer con lo que llegue"), mode,
      h("label", {}, "Tareas sin responsable van a"), who,
      h("label", {}, "Contexto del cliente"), ctx,
      muted("Quién es quién en este chat, qué tanto sabe de lo técnico, cómo se expresa y cómo funcionan de verdad las cosas. El piloto lo usa para matizar lo que dice el cliente en tareas, notas y respuestas."),
      h("label", { class: "check" }, auto, "Crear lo seguro sin preguntar (lo dudoso queda para aprobar)"),
      h("label", { class: "check" }, onOpen, "Procesar solo al abrir este chat"),
      h("div", { class: "row" }, save),
      muted("Se guarda en el dashboard: sirve en cualquier computadora y el proyecto muestra sus chats ligados."),
    )
  }

  // ── Procesar mensajes nuevos ───────────────────────────────────
  let busy = false
  async function run(jid, list, { auto = false } = {}) {
    if (busy) return
    busy = true
    const status = toast(auto ? "🤖 Procesando mensajes nuevos…" : "Preparando mensajes…", "", { ms: 0 })
    try {
      const messages = []
      for (const r of list) {
        const msg = { id: r.id, mine: r.mine, sender: r.sender, at: r.at, text: r.text || undefined }
        if (r.voice) {
          status.textContent = `Escuchando nota de voz ${messages.filter((m) => m.audio).length + 1}…`
          try {
            msg.audio = await captureAudio(r)
          } catch (e) {
            toast(`Una nota de voz no se pudo leer: ${e.message}`, "warn")
          }
        }
        if (msg.text || msg.audio) messages.push(msg)
      }
      if (!messages.length) throw new Error("No hay texto ni audio que procesar en esos mensajes")
      status.textContent = "Transcribiendo y decidiendo pasos…"
      const result = await send({ type: "api", path: "/api/extension/inbox", method: "POST", body: { jid, isGroup: isGroupChat(), messages } })
      await done.add(jid, list.map((r) => r.id))
      finish(jid, result, "Listo")
    } catch (e) {
      toast(e.message, "err")
    } finally {
      status.remove()
      busy = false
    }
  }

  function finish(jid, result, word) {
    lastResult = { jid, result }
    states.delete(jid)
    const n = result.created.length, p = result.pending.length
    toast(`${word}: ${n} hecho${n === 1 ? "" : "s"}${p ? `, ${p} para aprobar` : ""}.`, p ? "warn" : "ok")
    if (n || p || result.respuestaSugerida) panel.classList.add("open")
    if (panel.classList.contains("open")) render()
  }

  // ── Revisar historial ──────────────────────────────────────────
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

  async function reviewHistory(jid, days, output, autoCreate) {
    if (busy) return
    busy = true
    const status = toast("Cargando historial…", "", { ms: 0 })
    const sc = scroller()
    try {
      const cutoff = new Date()
      cutoff.setHours(0, 0, 0, 0)
      cutoff.setDate(cutoff.getDate() - (days - 1))
      await loadHistory(cutoff, (n) => { status.textContent = `Cargando historial… (${n} mensajes cargados)` })

      let list = readRows(rows()).filter((r) => r.date && r.date >= cutoff)
      if (!list.length) throw new Error(`No encontré mensajes de los últimos ${days} días en este chat.`)
      if (list.length > MAX_REVIEW_MESSAGES) {
        toast(`Son ${list.length} mensajes; se revisan los últimos ${MAX_REVIEW_MESSAGES}.`, "warn")
        list = list.slice(-MAX_REVIEW_MESSAGES)
      }
      const voices = list.filter((r) => r.voice)
      const toHear = voices.slice(-MAX_REVIEW_AUDIOS)
      if (voices.length > toHear.length) toast(`Hay ${voices.length} notas de voz; se escuchan las últimas ${toHear.length}.`, "warn")

      // Escuchar y transcribir por tandas (máx. 8 audios / ~2.5 MB por llamada).
      const transcripts = new Map()
      let failed = 0
      let batch = []
      let size = 0
      const flush = async () => {
        if (!batch.length) return
        status.textContent = `Transcribiendo notas de voz… (${transcripts.size + batch.length}/${toHear.length})`
        const r = await send({ type: "api", path: "/api/extension/inbox/transcribe", method: "POST", body: { audios: batch } })
        for (const t of r.transcripts) transcripts.set(t.id, t.text)
        failed += r.errors.length
        batch = []
        size = 0
      }
      for (const [i, r] of toHear.entries()) {
        status.textContent = `Escuchando nota de voz ${i + 1} de ${toHear.length}…`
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
      if (failed) toast(`${failed} nota${failed === 1 ? "" : "s"} de voz no se pudo${failed === 1 ? "" : "ieron"} escuchar o transcribir.`, "warn")

      const messages = list
        .map((r) => ({
          id: r.id, mine: r.mine, sender: r.sender, at: r.at,
          text: r.text || (r.voice && !transcripts.has(r.id) ? "[nota de voz no disponible]" : undefined),
          transcript: transcripts.get(r.id),
        }))
        .filter((m) => m.text || m.transcript)
      status.textContent = `Revisando ${messages.length} mensajes de ${days} día${days === 1 ? "" : "s"}…`
      const result = await send({
        type: "api",
        path: "/api/extension/inbox",
        method: "POST",
        body: { jid, isGroup: isGroupChat(), messages, review: { days, output }, autoCreate },
      })
      // Lo revisado y lo más viejo que se cargó al subir ya no cuenta como "nuevo".
      await done.add(jid, rows().map((el) => el.dataset.id))
      panel.classList.add("open")
      finish(jid, result, "Revisión lista")
    } catch (e) {
      toast(e.message, "err")
    } finally {
      if (sc) sc.scrollTop = sc.scrollHeight
      status.remove()
      busy = false
    }
  }

  const nameIn = (list, id) => list.find((x) => x.id === id)?.name

  function resultView(r, opts) {
    const box = h("div", {})
    if (r.resumen) box.append(h("div", {}, r.resumen))
    for (const err of r.errors || []) box.append(h("div", { class: "duda" }, err))
    for (const c of r.created) {
      const what = c.tipo === "tarea" ? c.titulo : c.tipo === "nota_proyecto" ? (c.descripcion || "").slice(0, 120) : c.tipo === "actualizar_tarea" ? (c.descripcion || "").slice(0, 120) : ""
      box.append(h("div", { class: "card ok" },
        h("div", {}, `✓ ${c.label}${what ? `: ${what}` : ""}`),
        muted([nameIn(opts.projects, c.projectId), c.tipo === "tarea" ? nameIn(opts.people, c.assigneeId) : null, c.fecha].filter(Boolean).join(" · ")),
      ))
    }
    if (r.pending.length) box.append(muted(`${r.pending.length} paso${r.pending.length === 1 ? " quedó" : "s quedaron"} para aprobar (abajo).`))
    if (!r.created.length && !r.pending.length) box.append(muted("No hay nada que hacer con estos mensajes."))
    if (r.respuestaSugerida) box.append(replyCard("Respuesta sugerida (no se envía sola)", r.respuestaSugerida))
    if (r.transcripts?.length) {
      box.append(h("details", {}, h("summary", {}, `Transcripciones (${r.transcripts.length})`), r.transcripts.map((t) => h("pre", {}, t.text))))
    }
    return box
  }

  function replyCard(title, text, onPasted) {
    const ta = h("textarea", { value: text })
    return h("div", { class: "card" },
      muted(title), ta,
      h("div", { class: "row" },
        h("button", { class: "btn ghost", onclick: () => navigator.clipboard.writeText(ta.value).then(() => toast("Copiada", "ok", { ms: 1500 })) }, "Copiar"),
        h("button", { class: "btn ghost", onclick: () => { if (pasteInChat(ta.value)) onPasted?.() } }, "Pegar en el chat"),
      ))
  }

  // ── Tareas terminadas: avisar al cliente ───────────────────────
  function noticesView(jid, notices) {
    const box = h("div", {}, h("div", {}, `📣 Terminadas — ¿avisar al cliente? (${notices.length})`))
    const act = (taskId, action) => send({ type: "api", path: "/api/extension/inbox/notice", method: "POST", body: { jid, taskId, action } })
    for (const n of notices) {
      const card = h("div", { class: "card ok" })
      const close = async (action) => {
        try {
          await act(n.taskId, action)
          card.remove()
          states.delete(jid)
        } catch (e) {
          toast(e.message, "err")
        }
      }
      const draft = h("button", {
        class: "btn",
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
          h("button", { class: "btn ghost", onclick: () => close("sent") }, "Ya avisé"),
          h("button", { class: "btn ghost", onclick: () => close("skipped") }, "No avisar")),
      )
      box.append(card)
    }
    return box
  }

  // ── Por aprobar (guardado en el dashboard) ─────────────────────
  function pendingView(jid, items, opts) {
    const box = h("div", {}, h("div", {}, `⏳ Por aprobar (${items.length})`))
    const cards = items.map((item) => pendingCard(jid, item, opts))
    if (cards.length > 1) {
      const all = h("button", {
        class: "btn",
        onclick: async () => {
          all.disabled = true
          for (const c of cards) if (c.isConnected && c.approve) await c.approve()
          all.remove()
        },
      }, `Aprobar todo (${cards.length})`)
      box.append(h("div", { class: "row" }, all))
    }
    box.append(...cards)
    return box
  }

  function pendingCard(jid, item, opts) {
    const onTask = item.tipo === "actualizar_tarea" || item.tipo === "completar_tarea"
    const tipo = onTask ? null : select([{ id: "tarea", name: "Tarea nueva" }, { id: "nota_proyecto", name: "Nota de bitácora" }], item.tipo)
    const titulo = h("input", { value: item.titulo || "", placeholder: "Título de la tarea" })
    const desc = h("textarea", { value: item.descripcion || "" })
    const cita = h("textarea", { value: item.cita || "", placeholder: "Lo que dijo el contacto, textual" })
    const project = select(opts.projects, item.projectId, "Sin proyecto")
    const who = select(opts.people, item.assigneeId, "Sin responsable")
    const fecha = h("input", { type: "date", value: item.fecha || "" })
    const card = h("div", { class: "card warn" }, item.duda ? h("div", { class: "duda" }, `⚠ ${item.duda}`) : null)
    if (onTask) {
      card.append(h("div", {}, `${KIND_LABEL[item.tipo]}: ${item.taskTitle || "(tarea)"}`))
      if (item.tipo === "actualizar_tarea") card.append(h("label", {}, "Qué agregarle"), desc, h("label", {}, "Lo que se dijo"), cita)
    } else {
      card.append(
        h("label", {}, "Tipo"), tipo, h("label", {}, "Título"), titulo, h("label", {}, "Detalle"), desc,
        h("label", {}, "Lo que se dijo (va en la tarea)"), cita,
        h("label", {}, "Proyecto"), project, h("label", {}, "Responsable"), who,
        h("label", {}, "Fecha (tarea: límite · nota: cuándo pasó)"), fecha,
      )
    }
    const commit = (body) => send({ type: "api", path: "/api/extension/inbox/commit", method: "POST", body: { id: item.id, ...body } })
    const approve = h("button", { class: "btn", onclick: () => card.approve() }, "Aprobar")
    card.approve = async () => {
      if (approve.disabled) return
      approve.disabled = true
      try {
        const res = await commit({
          action: "approve",
          item: {
            tipo: tipo ? tipo.value : item.tipo, titulo: titulo.value, descripcion: desc.value, cita: cita.value,
            projectId: onTask ? item.projectId : project.value || null, assigneeId: onTask ? null : who.value || null,
            fecha: onTask ? null : fecha.value || null, taskId: item.taskId, taskTitle: item.taskTitle,
          },
        })
        if (!res.ok) throw new Error(res.label || "No se pudo")
        card.replaceChildren(h("div", {}, `✓ ${res.label}`))
        card.className = "card ok"
        card.approve = null
        states.delete(jid)
      } catch (e) {
        toast(e.message, "err")
        approve.disabled = false
      }
    }
    const discard = h("button", {
      class: "btn ghost",
      onclick: async () => {
        try {
          await commit({ action: "discard" })
          card.remove()
          states.delete(jid)
        } catch (e) {
          toast(e.message, "err")
        }
      },
    }, "Descartar")
    card.append(h("div", { class: "row" }, approve, discard))
    return card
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

  // ── Botón 🤖 junto a cada nota de voz + marcas en la lista de chats ─
  const minis = root.querySelector(".minis")
  let scheduled = false
  function placeMinis() {
    scheduled = false
    minis.replaceChildren()
    placeBadges()
    if (!chatName()) return
    for (const el of rows()) {
      if (!isVoice(el)) continue
      // La burbuja (no la fila, que ocupa todo el ancho).
      const b = (el.querySelector('[data-testid="msg-container"]') || el).getBoundingClientRect()
      if (b.bottom < 60 || b.top > window.innerHeight - 60) continue
      const mine = isMine(el)
      const btn = h("button", {
        class: "mini",
        title: "Procesar esta nota de voz con el piloto",
        onclick: async () => {
          const jid = chatJid()
          const st = await loadState(jid).catch((e) => { toast(e.message, "err"); return null })
          if (!st) return
          if (!st.config) {
            panel.classList.add("open")
            render()
            return toast("Primero configura este chat en el piloto.", "warn")
          }
          run(jid, readRows([el]))
        },
      }, "🤖")
      btn.style.top = `${b.top + b.height / 2 - 12}px`
      btn.style.left = mine ? `${b.left - 44}px` : `${b.right + 8}px`
      minis.append(btn)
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
      const tag = h("span", { class: `badge${unread ? " hot" : ""}`, title: unread ? "Piloto: tiene mensajes sin procesar" : "Configurado en el piloto" }, unread ? "🤖•" : "🤖")
      tag.style.top = `${b.top + 4}px`
      tag.style.left = `${b.left + 4}px`
      minis.append(tag)
    }
  }

  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(placeMinis) } }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
  document.addEventListener("scroll", schedule, true)
  window.addEventListener("resize", schedule)
  loadOptions().then(schedule).catch(() => {}) // para las marcas de la lista (sin conexión configurada, no pasa nada)
  schedule()

  // ── Cambio de chat: refrescar el panel y, si el chat lo pide, procesar solo ─
  let lastJid = ""
  let autoTimer = null
  setInterval(() => {
    schedule()
    const jid = chatJid()
    if (jid === lastJid) return
    lastJid = jid
    if (panel.classList.contains("open")) render()
    clearTimeout(autoTimer)
    if (!jid) return
    // Espera a que WhatsApp termine de pintar los mensajes del chat.
    autoTimer = setTimeout(async () => {
      if (busy || chatJid() !== jid) return
      try {
        const st = await loadState(jid, true)
        if (!st.config?.autoProcess) return
        const seen = await done.get(jid)
        const batch = rows().filter((r) => !seen.includes(r.dataset.id)).slice(-MAX_BATCH)
        if (batch.length && chatJid() === jid) run(jid, readRows(batch), { auto: true })
      } catch {
        // sin conexión o sin permiso: el panel muestra el error al abrirlo
      }
    }, 2500)
  }, 1000)
})()
