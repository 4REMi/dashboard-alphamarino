// Piloto de WhatsApp Web: escucha notas de voz y lee mensajes del chat
// abierto, y según el modo elegido para ESE chat crea tareas / notas de
// bitácora en el dashboard (lo seguro solo, lo dudoso para aprobar aquí).
// Backend: /api/extension/inbox (lib/inbox/whatsapp.ts).
// Guía: docs/agent-guides/piloto-whatsapp.md
//
// WhatsApp no tiene API para esto: se lee el DOM. Lo que depende de su
// estructura está junto en SEL y en readRow(); si WhatsApp cambia algo, se
// ajusta ahí.

;(() => {
  if (window.__AMX_WA) return
  window.__AMX_WA = true
  const { send, toast } = window.__AMX

  // ── Lo que depende del DOM de WhatsApp ─────────────────────────
  const SEL = {
    header: "#main header",
    row: "#main [data-id]",
    text: ".copyable-text[data-pre-plain-text]",
    body: ".selectable-text",
    composer: '#main footer [contenteditable="true"]',
    play: [
      'button[aria-label*="eproducir" i]',
      'button[aria-label*="play" i]',
      '[data-icon="audio-play"]',
      '[data-icon="ptt-play"]',
      '[data-icon*="audio-play"]',
    ].join(","),
  }
  const MAX_BATCH = 15
  const MAX_DONE = 400

  const chatName = () => {
    const h = document.querySelector(SEL.header)
    if (!h) return ""
    const span = [...h.querySelectorAll('span[dir="auto"]')].find((s) => s.textContent.trim())
    return (span?.textContent || h.querySelector("[title]")?.getAttribute("title") || "").trim()
  }

  // Filas de mensajes de nivel superior (las citas internas no cuentan).
  const rows = () =>
    [...document.querySelectorAll(SEL.row)].filter((el) => /^(true|false)_/.test(el.dataset.id) && !el.parentElement?.closest("[data-id]"))

  function readRow(el) {
    const id = el.dataset.id
    const mine = id.startsWith("true_")
    const meta = el.querySelector(SEL.text)?.getAttribute("data-pre-plain-text") || "" // "[10:32, 4/12/2026] Juan: "
    const m = meta.match(/^\[([^\]]+)\]\s*(.*?):\s*$/)
    const text = el.querySelector(SEL.body)?.innerText?.trim() || ""
    const voice = !!el.querySelector(SEL.play)
    const at = m?.[1] || (el.innerText.match(/\b\d{1,2}:\d{2}(?:\s?[ap]\.?\s?m\.?)?/i) || [null])[0]
    return { id, el, mine, sender: m?.[2] || (mine ? "Yo" : chatName()), at, text, voice }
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
      const btn = row.el.querySelector(SEL.play)
      if (!btn) return reject(new Error("No encontré el botón de reproducir"))
      const click = () => (btn.closest("button,[role=button]") || btn).click()
      waiting.set(row.id, { resolve, reject, armed: click })
      window.postMessage({ __amxWa: "arm", id: row.id }, "*")
    })
  }

  // ── Configuración por chat (chrome.storage.local) ──────────────
  const store = {
    async all() { return (await chrome.storage.local.get("waChats")).waChats || {} },
    async get(name) { return (await this.all())[name] || null },
    async set(name, patch) {
      const all = await this.all()
      all[name] = { ...(all[name] || { done: [] }), ...patch }
      await chrome.storage.local.set({ waChats: all })
      return all[name]
    },
    async markDone(name, ids) {
      const cur = (await this.get(name)) || { done: [] }
      const done = [...new Set([...(cur.done || []), ...ids])].slice(-MAX_DONE)
      return this.set(name, { done })
    },
  }

  let options = null // { me, projects, people }
  async function loadOptions() {
    if (!options) options = await send({ type: "api", path: "/api/extension/inbox" })
    return options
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

  let lastResult = null // { chat, result }

  async function render() {
    const chat = chatName()
    panel.replaceChildren()
    if (!chat) return panel.append(h("div", { class: "muted" }, "Abre un chat para usar el piloto."))
    let opts
    try {
      opts = await loadOptions()
    } catch (e) {
      return panel.append(h("h3", {}, "Piloto de WhatsApp"), h("div", { class: "duda" }, e.message))
    }
    const cfg = await store.get(chat)
    panel.append(h("h3", {}, chat), h("div", { class: "muted" }, cfg?.mode ? describe(cfg, opts) : "Chat sin configurar"))
    if (!cfg?.mode) return panel.append(configForm(chat, cfg, opts))

    const pending = rows().filter((r) => !(cfg.done || []).includes(r.dataset.id))
    const batch = pending.slice(-MAX_BATCH)
    panel.append(
      h("div", { class: "row" },
        h("button", { class: "btn", disabled: !batch.length, onclick: () => run(chat, batch.map(readRow)) },
          batch.length ? `Procesar ${batch.length} mensaje${batch.length === 1 ? "" : "s"} nuevo${batch.length === 1 ? "" : "s"}` : "Sin mensajes nuevos"),
        h("button", { class: "btn ghost", onclick: async () => { await store.markDone(chat, rows().map((r) => r.dataset.id)); render() } }, "Marcar todo como visto"),
        h("button", { class: "btn ghost", onclick: () => { panel.replaceChildren(h("h3", {}, chat), configForm(chat, cfg, opts)) } }, "Ajustes"),
      ),
    )
    if (pending.length > MAX_BATCH) panel.append(h("div", { class: "muted" }, `Hay ${pending.length} sin procesar; se toman los últimos ${MAX_BATCH}.`))
    if (lastResult?.chat === chat) panel.append(h("div", { class: "sep" }), resultView(chat, lastResult.result, opts))
  }

  function describe(cfg, opts) {
    const p = opts.projects.find((x) => x.id === cfg.projectId)?.name || "sin proyecto"
    const who = opts.people.find((x) => x.id === cfg.defaultAssigneeId)?.name
    const mode = MODES.find((m) => m.id === cfg.mode)?.name
    return `${p} · ${mode}${who ? ` · tareas a ${who}` : ""} · ${cfg.autoCreate === false ? "todo se aprueba a mano" : "lo seguro se crea solo"}`
  }

  function configForm(chat, cfg, opts) {
    const project = select(opts.projects, cfg?.projectId, "Sin proyecto")
    const mode = select(MODES, cfg?.mode || "auto")
    const who = select(opts.people, cfg?.defaultAssigneeId, "Nadie (preguntar)")
    const auto = h("input", { type: "checkbox", checked: cfg?.autoCreate !== false })
    return h("div", {},
      h("label", {}, "Proyecto de este chat"), project,
      h("label", {}, "Qué hacer con lo que llegue"), mode,
      h("label", {}, "Tareas sin responsable van a"), who,
      h("label", { class: "check" }, auto, "Crear lo seguro sin preguntar (lo dudoso queda para aprobar)"),
      h("div", { class: "row" },
        h("button", {
          class: "btn",
          onclick: async () => {
            const first = !cfg?.mode
            await store.set(chat, { projectId: project.value || null, mode: mode.value, defaultAssigneeId: who.value || null, autoCreate: auto.checked })
            // Chat nuevo: lo ya cargado cuenta como visto salvo los últimos 5, para no procesar todo el historial.
            if (first) await store.markDone(chat, rows().slice(0, -5).map((r) => r.dataset.id))
            render()
          },
        }, "Guardar"),
      ),
    )
  }

  // ── Procesar ───────────────────────────────────────────────────
  let busy = false
  async function run(chat, list) {
    if (busy) return
    busy = true
    const cfg = await store.get(chat)
    const status = toast("Preparando mensajes…", "", { ms: 0 })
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
      const result = await send({
        type: "api",
        path: "/api/extension/inbox",
        method: "POST",
        body: { chat, config: { projectId: cfg.projectId, mode: cfg.mode, defaultAssigneeId: cfg.defaultAssigneeId, autoCreate: cfg.autoCreate !== false }, messages },
      })
      await store.markDone(chat, list.map((r) => r.id))
      lastResult = { chat, result }
      const n = result.created.length, p = result.pending.length
      toast(`Listo: ${n} creado${n === 1 ? "" : "s"}${p ? `, ${p} para aprobar` : ""}.`, p ? "warn" : "ok")
      panel.classList.add("open")
      render()
    } catch (e) {
      toast(e.message, "err")
    } finally {
      status.remove()
      busy = false
    }
  }

  function resultView(chat, r, opts) {
    const name = (list, id) => list.find((x) => x.id === id)?.name
    const box = h("div", {})
    if (r.resumen) box.append(h("div", {}, r.resumen))
    for (const err of r.errors || []) box.append(h("div", { class: "duda" }, err))
    for (const c of r.created) {
      box.append(h("div", { class: "card ok" },
        h("div", {}, `✓ ${c.label}: ${c.tipo === "tarea" ? c.titulo : (c.descripcion || "").slice(0, 120)}`),
        h("div", { class: "muted" }, [name(opts.projects, c.projectId), c.tipo === "tarea" ? name(opts.people, c.assigneeId) : null, c.fecha].filter(Boolean).join(" · ")),
      ))
    }
    r.pending.forEach((item) => box.append(pendingCard(chat, item, opts)))
    if (!r.created.length && !r.pending.length) box.append(h("div", { class: "muted" }, "No hay nada que hacer con estos mensajes."))
    if (r.respuestaSugerida) {
      const ta = h("textarea", { value: r.respuestaSugerida })
      box.append(h("div", { class: "card" },
        h("div", { class: "muted" }, "Respuesta sugerida (no se envía sola)"), ta,
        h("div", { class: "row" },
          h("button", { class: "btn ghost", onclick: () => navigator.clipboard.writeText(ta.value).then(() => toast("Copiada", "ok", { ms: 1500 })) }, "Copiar"),
          h("button", { class: "btn ghost", onclick: () => pasteInChat(ta.value) }, "Pegar en el chat"),
        )))
    }
    if (r.transcripts?.length) {
      box.append(h("details", {}, h("summary", {}, `Transcripciones (${r.transcripts.length})`), r.transcripts.map((t) => h("pre", {}, t.text))))
    }
    return box
  }

  function pendingCard(chat, item, opts) {
    const tipo = select([{ id: "tarea", name: "Tarea" }, { id: "nota_proyecto", name: "Nota de bitácora" }], item.tipo)
    const titulo = h("input", { value: item.titulo || "", placeholder: "Título de la tarea" })
    const desc = h("textarea", { value: item.descripcion || "" })
    const project = select(opts.projects, item.projectId, "Sin proyecto")
    const who = select(opts.people, item.assigneeId, "Sin responsable")
    const fecha = h("input", { type: "date", value: item.fecha || "" })
    const card = h("div", { class: "card warn" },
      item.duda ? h("div", { class: "duda" }, `⚠ ${item.duda}`) : null,
      h("label", {}, "Tipo"), tipo, h("label", {}, "Título"), titulo, h("label", {}, "Detalle"), desc,
      h("label", {}, "Proyecto"), project, h("label", {}, "Responsable"), who, h("label", {}, "Fecha límite"), fecha,
    )
    const approve = h("button", {
      class: "btn",
      onclick: async () => {
        approve.disabled = true
        try {
          const { results } = await send({
            type: "api", path: "/api/extension/inbox/commit", method: "POST",
            body: { chat, items: [{ tipo: tipo.value, titulo: titulo.value, descripcion: desc.value, projectId: project.value || null, assigneeId: who.value || null, fecha: fecha.value || null }] },
          })
          if (!results[0]?.ok) throw new Error(results[0]?.label || "No se pudo crear")
          card.replaceChildren(h("div", {}, `✓ ${results[0].label}`))
          card.className = "card ok"
        } catch (e) {
          toast(e.message, "err")
          approve.disabled = false
        }
      },
    }, "Aprobar")
    card.append(h("div", { class: "row" }, approve, h("button", { class: "btn ghost", onclick: () => card.remove() }, "Descartar")))
    return card
  }

  function pasteInChat(text) {
    const box = document.querySelector(SEL.composer)
    if (!box) return toast("No encontré la caja de texto del chat", "err")
    box.focus()
    document.execCommand("insertText", false, text)
  }

  // ── Botón 🤖 junto a cada nota de voz ──────────────────────────
  const minis = root.querySelector(".minis")
  let scheduled = false
  function placeMinis() {
    scheduled = false
    minis.replaceChildren()
    if (!chatName()) return
    for (const el of rows()) {
      if (!el.querySelector(SEL.play)) continue
      const b = el.getBoundingClientRect()
      if (b.bottom < 60 || b.top > window.innerHeight - 60) continue
      const mine = el.dataset.id.startsWith("true_")
      const btn = h("button", {
        class: "mini",
        title: "Procesar esta nota de voz con el piloto",
        onclick: async () => {
          const chat = chatName()
          if (!(await store.get(chat))?.mode) {
            panel.classList.add("open")
            render()
            return toast("Primero configura este chat en el piloto.", "warn")
          }
          run(chat, [readRow(el)])
        },
      }, "🤖")
      btn.style.top = `${b.top + b.height / 2 - 12}px`
      btn.style.left = mine ? `${b.left - 44}px` : `${b.right + 8}px`
      minis.append(btn)
    }
  }
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(placeMinis) } }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
  document.addEventListener("scroll", schedule, true)
  window.addEventListener("resize", schedule)
  schedule()

  // Al cambiar de chat, refrescar el panel si está abierto.
  let lastChat = ""
  setInterval(() => {
    const c = chatName()
    schedule()
    if (c !== lastChat) {
      lastChat = c
      if (panel.classList.contains("open")) render()
    }
  }, 1000)
})()
