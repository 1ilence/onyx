/* Onyx launcher UI */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const host = window.chrome && window.chrome.webview;
  const send = (cmd, data = {}) => host && host.postMessage(Object.assign({ cmd }, data));

  const S = {
    version: "0.0.0",
    args: [],
    catalog: null,
    state: { installed: {}, running: [], busy: [] },
    progress: {},          // id -> {phase, received, total, speed}
    selected: null,
    filter: "all",
    query: "",
    autoUpdated: new Set(),
    autoTarget: null,
    selfUpdating: false,
    preview: false,        // --portable --catalog: catalogo local, sin instalar ni actualizar nada
    historyKey: null,      // firma del historial dibujado (para no redibujar en cada mensaje)
    historyOpen: new Set(),// "id@version" de las versiones anteriores desplegadas
    olderOpen: new Set(),  // juegos con la lista "Versiones anteriores" abierta
  };

  // ---------- utilidades ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtBytes = (b) => {
    if (!b || b < 0) return "—";
    const u = ["B", "KB", "MB", "GB"]; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(b >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
  };
  const fmtDate = (iso) => {
    if (!iso) return "—";
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    const d = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString("es-AR", { day: "numeric", month: "short", year: "numeric" });
  };
  const cmpVer = (a, b) => {
    const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  };

  // Secciones de la biblioteca: juegos y herramientas (lo que no es un juego, como la base online).
  // Una entrada del catálogo es herramienta si trae "kind": "tool"; MP Framework se publicó antes de ese campo.
  const isTool = (g) => g.kind === "tool" || g.id === "mpframework";
  // Todo el catálogo, primero los juegos y después las herramientas (cada grupo en el orden del catálogo).
  const games = () => {
    const all = S.catalog && Array.isArray(S.catalog.games) ? S.catalog.games : [];
    return [...all.filter((g) => !isTool(g)), ...all.filter(isTool)];
  };
  const countText = () => {
    const tools = games().filter(isTool).length, n = games().length - tools;
    return `${n} ${n === 1 ? "juego" : "juegos"}` + (tools ? ` · ${tools} ${tools === 1 ? "herramienta" : "herramientas"}` : "");
  };
  const gameById = (id) => games().find((g) => g.id === id);
  const art = (g) => Object.assign({ from: "#2b2f45", to: "#0b0c10", glow: "#8ea2ff" }, g.art || {});

  function status(g) {
    const inst = S.state.installed[g.id];
    if (S.state.running.includes(g.id)) return "running";
    if (S.state.busy.includes(g.id)) return "working";
    if (!inst) return "available";
    if (cmpVer(g.version, inst.version) > 0) return "update";
    return "ready";
  }

  // ---------- historial de versiones (changelog del catalogo) ----------
  // Todo lo que viene del catalogo se valida aca y se muestra escapado (esc/textContent).
  const LIM = { entries: 100, items: 60, item: 600, stage: 80, notes: 4000, version: 32 };
  const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const strList = (v) => (Array.isArray(v) ? v : [])
    .map((x) => str(x, LIM.item)).filter(Boolean).slice(0, LIM.items);

  const newestFirst = (a, b) => cmpVer(b.version, a.version);

  // Una versión validada, o null si no sirve.
  function cleanEntry(e) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return null;
    const version = str(e.version, LIM.version);
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
    return {
      version,
      released: str(e.released, 40),
      stage: str(e.stage, LIM.stage),
      news: strList(e.news),
      fixes: strList(e.fixes),
      breaksOnline: e.breaksOnline === true,
      notes: str(e.notes, LIM.notes),
    };
  }

  function changelog(g) {
    if (!Array.isArray(g.changelog)) return null;
    const out = g.changelog.slice(0, LIM.entries).map(cleanEntry).filter(Boolean).sort(newestFirst);
    return out.length ? out : null;
  }

  // Versión de prueba instalada en esta PC, sin publicar (onyx.version.json, lo lee Library.cs). Null si no hay
  // archivo o si esa versión ya está en el catálogo: el archivo es lo único que la marca como de prueba.
  function testEntry(g) {
    const inst = S.state.installed[g.id];
    const e = inst && cleanEntry(inst.test);
    if (!e || e.version !== inst.version) return null;
    if (e.version === g.version || (changelog(g) || []).some((x) => x.version === e.version)) return null;
    return Object.assign(e, { test: true });
  }

  // Historial de un juego: el del catálogo más la versión de prueba instalada, si hay.
  function gameLog(g) {
    const log = changelog(g);
    const test = testEntry(g);
    if (!test) return log;
    // juego sin changelog: su versión publicada queda como una tarjeta con sus notas
    const published = log || [cleanEntry({ version: g.version, released: g.released, notes: g.notes })].filter(Boolean);
    return [test, ...published].sort(newestFirst);
  }

  // "KL-4: el bot atravesaba las cuerdas" -> chip "KL-4" + texto
  function fixHtml(t) {
    const m = /^([A-Za-z]{1,10}-\d{1,6})\s*[:\-–—]\s*(.+)$/.exec(t);
    return m ? `<span class="fix-code">${esc(m[1].toUpperCase())}</span><span>${esc(m[2])}</span>` : `<span>${esc(t)}</span>`;
  }

  const warnIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.2M12 17.2v.1"/></svg>`;
  const chevron = `<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4"/></svg>`;

  function releaseBody(e) {
    const parts = [];
    if (e.breaksOnline) parts.push(`<div class="rel-warn">${warnIcon}<span>No es compatible online con la versión anterior</span></div>`);
    if (e.news.length) parts.push(`<h4>Novedades</h4><ul class="rel-list news">${e.news.map((t) => `<li><span>${esc(t)}</span></li>`).join("")}</ul>`);
    if (e.fixes.length) parts.push(`<h4>Arreglos</h4><ul class="rel-list fixes">${e.fixes.map((t) => `<li>${fixHtml(t)}</li>`).join("")}</ul>`);
    if (e.notes) parts.push(`<p class="rel-notes">${esc(e.notes)}</p>`);
    if (!parts.length) parts.push(`<p class="rel-notes muted">Sin notas.</p>`);
    return parts.join("");
  }

  function renderHistory(g) {
    const box = $("history");
    const log = gameLog(g);
    const key = g.id + "|" + (log ? JSON.stringify(log) : "notes:" + (g.notes || ""));
    if (key === S.historyKey) return;
    S.historyKey = key;

    if (!log) { // juego sin changelog: como antes, solo "notes"
      box.innerHTML = `<p class="notes">${esc(g.notes || "—")}</p>`;
      return;
    }
    box.innerHTML = historyHtml(g.id, log);
  }

  // Dibujo del historial (lo usan el panel de cada juego y el "Historial de Onyx").
  // owner: id del juego (o "__onyx") para recordar qué está desplegado.
  function historyHtml(owner, log) {
    const [latest, ...older] = log;
    const head = (e, isLatest) => `
      <span class="rel-ver">v${esc(e.version)}</span>
      ${e.test ? `<span class="rel-badge test">De prueba, sin publicar</span>` : isLatest ? `<span class="rel-badge">Última</span>` : ""}
      ${e.stage ? `<span class="rel-stage">${esc(e.stage)}</span>` : ""}
      ${!isLatest && e.breaksOnline ? `<span class="rel-break" title="No es compatible online con la versión anterior">${warnIcon}</span>` : ""}
      <span class="rel-date">${esc(fmtDate(e.released))}</span>`;

    const olderOpen = S.olderOpen.has(owner);
    return `
      <article class="rel rel-latest">
        <header class="rel-head">${head(latest, true)}</header>
        <div class="rel-body">${releaseBody(latest)}</div>
      </article>
      ${older.length ? `
      <button class="rel-more${olderOpen ? " open" : ""}" data-older="${esc(owner)}">
        <span>Versiones anteriores</span><span class="rel-count">${older.length}</span>${chevron}
      </button>
      <div class="collapse${olderOpen ? " open" : ""}" data-older-list><div class="collapse-inner"><div class="rel-older">
        ${older.map((e) => {
          const k = owner + "@" + e.version;
          const open = S.historyOpen.has(k);
          return `<article class="rel rel-row${open ? " open" : ""}">
            <button class="rel-head rel-toggle" data-rel="${esc(k)}">${head(e, false)}${chevron}</button>
            <div class="collapse${open ? " open" : ""}"><div class="collapse-inner"><div class="rel-body">${releaseBody(e)}</div></div></div>
          </article>`;
        }).join("")}
      </div></div></div>` : ""}`;
  }

  // ---------- historial del propio launcher (web/historial-launcher.js) ----------
  function onyxLog() { return changelog({ changelog: window.ONYX_HISTORY }); }

  function openOnyxHistory() {
    const log = onyxLog();
    $("onyxHistorySub").textContent = `Tenés instalada la v${S.version}`;
    $("onyxHistoryBody").innerHTML = log ? historyHtml("__onyx", log) : `<p class="notes">Sin historial.</p>`;
    $("onyxHistory").classList.remove("hidden");
  }
  const closeOnyxHistory = () => $("onyxHistory").classList.add("hidden");

  function expandHistory() {
    const g = gameById(S.selected);
    if (!g) return;
    S.olderOpen.add(g.id);
    for (const e of gameLog(g) || []) S.historyOpen.add(g.id + "@" + e.version);
    S.historyKey = null;
    renderHistory(g);
    setTimeout(() => $("history").scrollIntoView({ block: "start" }), 450);
  }

  // ---------- toasts / modal ----------
  function toast(text, isErr = false, ms = 4200) {
    const el = document.createElement("div");
    el.className = "toast glass" + (isErr ? " err" : "");
    el.textContent = text;
    $("toasts").appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 320); }, ms);
  }

  function confirmModal(title, text, okLabel) {
    return new Promise((resolve) => {
      $("modalTitle").textContent = title;
      $("modalText").textContent = text;
      $("modalOk").textContent = okLabel;
      $("modal").classList.remove("hidden");
      const done = (v) => { $("modal").classList.add("hidden"); $("modalOk").onclick = $("modalCancel").onclick = null; resolve(v); };
      $("modalOk").onclick = () => done(true);
      $("modalCancel").onclick = () => done(false);
    });
  }

  // ---------- render ----------
  function artBackground(g, big) {
    const a = art(g);
    if (g.cover) {
      return `url("${encodeURI(g.cover)}") center/cover no-repeat, ${a.to}`;
    }
    return big
      ? `radial-gradient(1100px 600px at 18% 12%, ${a.glow}55, transparent 60%),
         radial-gradient(900px 700px at 92% 78%, ${a.from}, transparent 62%),
         radial-gradient(600px 400px at 60% 30%, ${a.glow}22, transparent 70%),
         linear-gradient(160deg, ${a.from} 0%, ${a.to} 75%)`
      : `radial-gradient(60px 50px at 20% 15%, ${a.glow}aa, transparent 70%), linear-gradient(150deg, ${a.from}, ${a.to})`;
  }

  function subText(g) {
    const st = status(g);
    const inst = S.state.installed[g.id];
    const p = S.progress[g.id];
    switch (st) {
      case "running": return ["En ejecución", "running"];
      case "working":
        if (p && p.phase === "download" && p.total > 0) return [`Descargando ${Math.floor((p.received / p.total) * 100)}%`, ""];
        if (p && p.phase === "extract") return ["Instalando…", ""];
        if (p && p.phase === "verify") return ["Verificando…", ""];
        return ["Preparando…", ""];
      case "update": return [`Actualización · v${g.version}`, "update"];
      case "ready": return [`Instalado · v${inst.version}`, ""];
      default: return [g.genre || "No instalado", ""];
    }
  }

  function renderList() {
    const list = $("gameList");
    const q = S.query.trim().toLowerCase();
    const items = games().filter((g) => {
      if (S.filter === "installed" && !S.state.installed[g.id]) return false;
      if (q && !`${g.title} ${g.subtitle || ""} ${g.genre || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!items.length) {
      list.innerHTML = `<li class="list-empty">${S.catalog ? (S.filter === "installed" ? "Todavía no instalaste nada." : "Sin resultados.") : ""}</li>`;
      return;
    }

    const row = (g, i) => {
      const [sub, cls] = subText(g);
      const p = S.progress[g.id];
      const pct = status(g) === "working" && p && p.total > 0 ? Math.floor((p.received / p.total) * 100) : null;
      return `<li class="game-item${g.id === S.selected ? " selected" : ""}" data-id="${esc(g.id)}" style="animation-delay:${i * 40}ms">
        <div class="tile" style="background:${artBackground(g, false)}">${g.cover ? "" : esc((g.title || "?").trim()[0] || "?")}</div>
        <div class="gi-text">
          <div class="gi-title">${esc(g.title)}</div>
          <div class="gi-sub ${cls}">${esc(sub)}</div>
        </div>
        ${pct !== null ? `<div class="gi-bar"><span style="width:${pct}%"></span></div>` : ""}
      </li>`;
    };
    // items ya viene ordenado por sección: el título va antes del primero de cada una
    list.innerHTML = items.map((g, i) => {
      const starts = i === 0 || isTool(g) !== isTool(items[i - 1]);
      return (starts ? `<li class="list-section">${isTool(g) ? "Herramientas" : "Juegos"}</li>` : "") + row(g, i);
    }).join("");
  }

  function renderDetail() {
    const g = gameById(S.selected);
    if (!g) {
      $("content").classList.add("hidden");
      $("empty").classList.toggle("hidden", !!S.catalog && games().length > 0);
      return;
    }
    $("empty").classList.add("hidden");
    $("content").classList.remove("hidden");

    const a = art(g);
    document.documentElement.style.setProperty("--accent", a.glow);
    document.documentElement.style.setProperty("--accent-2", a.from);

    $("heroArt").style.background = artBackground(g, true);
    $("heroTitle").textContent = g.title;
    $("heroSubtitle").textContent = g.subtitle || "";
    $("heroChips").innerHTML = (g.tags || [g.genre]).filter(Boolean).map((t) => `<span class="chip">${esc(t)}</span>`).join("");

    const inst = S.state.installed[g.id];
    $("meta").innerHTML = [
      ["Versión", inst ? `v${inst.version}` + (cmpVer(g.version, inst.version) > 0 ? ` → v${g.version}` : "") : `v${g.version}`],
      ["Descarga", fmtBytes(g.size)],
      ["En disco", inst ? fmtBytes(inst.sizeOnDisk) : "—"],
      ["Publicado", testEntry(g) ? "Sin publicar" : fmtDate(g.released)],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("");

    $("aboutTitle").textContent = isTool(g) ? "Acerca de la herramienta" : "Acerca del juego";
    $("desc").textContent = g.description || "";
    renderHistory(g);
    renderAction();
  }

  function renderAction() {
    const g = gameById(S.selected);
    if (!g) return;
    const st = status(g);
    const btn = $("primary");
    const p = S.progress[g.id];
    btn.className = "primary";
    let label = "", fill = 0, meta = "";

    switch (st) {
      case "available": label = `Instalar`; meta = fmtBytes(g.size); break;
      case "update": label = `Actualizar`; meta = `v${S.state.installed[g.id].version} → v${g.version}`; break;
      case "ready": label = isTool(g) ? "Abrir" : "Jugar"; break;
      case "running": label = "En ejecución"; btn.classList.add("running"); break;
      case "working":
        btn.classList.add("working");
        if (p && p.phase === "download" && p.total > 0) {
          fill = (p.received / p.total) * 100;
          label = `${Math.floor(fill)}%`;
          meta = `${fmtBytes(p.received)} de ${fmtBytes(p.total)}` + (p.speed ? ` · ${fmtBytes(p.speed)}/s` : "");
        } else if (p && p.phase === "verify") { fill = 100; label = "Verificando"; }
        else if (p && p.phase === "extract") { fill = 100; label = "Instalando"; }
        else { label = "Preparando"; }
        break;
    }
    $("primaryLabel").textContent = label;
    $("primaryFill").style.width = `${fill}%`;
    $("progressMeta").textContent = meta;

    const installed = !!S.state.installed[g.id];
    $("btnCancel").classList.toggle("hidden", st !== "working" || !p || p.phase !== "download");
    $("btnFolder").classList.toggle("hidden", !installed || st === "working");
    $("btnUninstall").classList.toggle("hidden", !installed || st === "working" || st === "running");
  }

  function renderFooter(ok, text) {
    $("netDot").className = "dot " + (ok === true ? "ok" : ok === false ? "err" : "");
    $("footVersion").textContent = `Onyx v${S.version}`;
    $("footText").textContent = text ? `· ${text}` : "";
  }

  function renderLauncherUpdate() {
    const l = S.catalog && S.catalog.launcher;
    const pill = $("launcherUpdate");
    if (l && l.version && cmpVer(l.version, S.version) > 0 && !S.selfUpdating && !S.preview) {
      pill.textContent = `Actualizar Onyx · v${l.version}`;
      pill.classList.remove("hidden");
    } else {
      pill.classList.add("hidden");
    }
  }

  function renderAll() { renderList(); renderDetail(); renderLauncherUpdate(); }

  // ---------- acciones ----------
  function install(g) {
    send("install", { id: g.id, version: g.version, url: g.url, sha256: g.sha256, exe: g.exe });
  }

  async function primaryAction() {
    const g = gameById(S.selected);
    if (!g) return;
    switch (status(g)) {
      case "available": case "update": install(g); break;
      case "ready": send("play", { id: g.id }); break;
    }
  }

  function autoUpdateInstalled() {
    if (S.preview) return;
    for (const g of games()) {
      if (status(g) === "update" && !S.autoUpdated.has(g.id + "@" + g.version)) {
        S.autoUpdated.add(g.id + "@" + g.version);
        toast(`Actualizando ${g.title} a v${g.version}`);
        install(g);
      }
    }
  }

  function selfUpdate() {
    const l = S.catalog && S.catalog.launcher;
    if (!l || S.selfUpdating || S.preview) return;
    S.selfUpdating = true;
    renderLauncherUpdate();
    toast(`Actualizando Onyx a v${l.version}… se va a reiniciar solo.`, false, 8000);
    send("selfupdate", { version: l.version, url: l.url, sha256: l.sha256 });
  }

  function onCatalog(json) {
    let cat;
    try { cat = JSON.parse(json); } catch { renderFooter(false, "catálogo inválido"); return; }
    const first = !S.catalog;
    S.catalog = cat;
    renderFooter(true, `${countText()}${S.preview ? " · vista previa" : ""}`);
    if (!gameById(S.selected)) S.selected = games().length ? games()[0].id : null;
    renderAll();

    if (first) {
      const l = cat.launcher;
      if (l && !S.preview && cmpVer(l.version, S.version) > 0 && !S.state.running.length && !S.state.busy.length) {
        selfUpdate();
        return;
      }
      if (S.preview) { // vista previa: --auto <id> solo selecciona; --expand despliega el historial (capturas)
        if (S.autoTarget && gameById(S.autoTarget)) { S.selected = S.autoTarget; S.historyKey = null; renderAll(); }
        if (S.args.includes("--expand")) setTimeout(expandHistory, 150);
      }
      if (S.autoTarget && !S.preview && gameById(S.autoTarget)) {
        S.selected = S.autoTarget; renderAll();
        const g = gameById(S.autoTarget);
        if (status(g) === "available" || status(g) === "update") install(g);
        else if (status(g) === "ready") send("play", { id: g.id });
      }
    }
    autoUpdateInstalled();
  }

  // ---------- mensajes del host ----------
  function onMessage(m) {
    switch (m.type) {
      case "init":
        S.version = m.version;
        S.args = m.args || [];
        S.state = m.state;
        S.preview = !!m.preview;
        $("previewPill").classList.toggle("hidden", !S.preview);
        document.body.classList.toggle("maximized", !!m.maximized);
        { const i = S.args.indexOf("--auto"); if (i >= 0) S.autoTarget = S.args[i + 1]; }
        renderFooter(null, "conectando…");
        if (S.args.includes("--updated")) toast(`Onyx se actualizó a v${S.version}`);
        break;
      case "catalog": onCatalog(m.json); break;
      case "catalog-error":
        renderFooter(false, "sin conexión");
        toast("No se pudo cargar la biblioteca. Revisá tu conexión.", true);
        $("empty").classList.add("hidden");
        break;
      case "state": {
        const wasRunning = new Set(S.state.running);
        S.state = m.state;
        for (const id of Object.keys(S.progress)) if (!S.state.busy.includes(id)) delete S.progress[id];
        renderList(); renderDetail();
        if (S.autoTarget && !wasRunning.has(S.autoTarget) && S.state.running.includes(S.autoTarget)) S.autoTarget = null;
        break;
      }
      case "progress":
        if (m.id === "__onyx") break;
        S.progress[m.id] = m;
        renderList();
        if (m.id === S.selected) renderAction();
        break;
      case "installed": {
        const g = gameById(m.id);
        toast(`${g ? g.title : m.id} v${m.version} ${g && isTool(g) ? "lista para usar" : "listo para jugar"}`);
        if (S.autoTarget === m.id) setTimeout(() => send("play", { id: m.id }), 400);
        break;
      }
      case "uninstalled": { const g = gameById(m.id); toast(`${g ? g.title : m.id} desinstalado`); break; }
      case "cancelled": toast("Descarga cancelada"); break;
      case "error":
        if (m.id === "__onyx") { S.selfUpdating = false; renderLauncherUpdate(); }
        toast(m.message || "Error", true, 6000);
        break;
      case "window": document.body.classList.toggle("maximized", !!m.maximized); break;
    }
  }

  // ---------- eventos UI ----------
  function wire() {
    $("gameList").addEventListener("click", (e) => {
      const li = e.target.closest(".game-item");
      if (!li) return;
      S.selected = li.dataset.id;
      renderList(); renderDetail();
    });
    $("gameList").addEventListener("dblclick", (e) => {
      const li = e.target.closest(".game-item");
      if (li) { S.selected = li.dataset.id; primaryAction(); }
    });
    $("primary").addEventListener("click", primaryAction);
    $("footVersion").addEventListener("click", openOnyxHistory);
    $("onyxHistoryClose").addEventListener("click", closeOnyxHistory);
    $("onyxHistory").addEventListener("click", (e) => { if (e.target === $("onyxHistory")) closeOnyxHistory(); });
    $("onyxHistoryBody").addEventListener("click", onHistoryClick);
    $("history").addEventListener("click", onHistoryClick);
    function onHistoryClick(e) {
      const more = e.target.closest("[data-older]");
      if (more) {
        const id = more.dataset.older;
        const open = !S.olderOpen.has(id);
        open ? S.olderOpen.add(id) : S.olderOpen.delete(id);
        more.classList.toggle("open", open);
        more.nextElementSibling.classList.toggle("open", open);
        return;
      }
      const row = e.target.closest("[data-rel]");
      if (row) {
        const k = row.dataset.rel;
        const open = !S.historyOpen.has(k);
        open ? S.historyOpen.add(k) : S.historyOpen.delete(k);
        const art = row.closest(".rel-row");
        art.classList.toggle("open", open);
        art.querySelector(".collapse").classList.toggle("open", open);
      }
    }
    $("btnCancel").addEventListener("click", () => send("cancel", { id: S.selected }));
    $("btnFolder").addEventListener("click", () => send("folder", { id: S.selected }));
    $("btnUninstall").addEventListener("click", async () => {
      const g = gameById(S.selected);
      if (!g) return;
      if (await confirmModal(`¿Desinstalar ${g.title}?`, isTool(g) ? "Se borran los archivos de la herramienta. La podés volver a instalar cuando quieras." : "Se borran los archivos del juego. Lo podés volver a instalar cuando quieras.", "Desinstalar"))
        send("uninstall", { id: g.id });
    });
    $("launcherUpdate").addEventListener("click", selfUpdate);
    $("search").addEventListener("input", (e) => { S.query = e.target.value; renderList(); });

    // segmented control
    const segs = [...document.querySelectorAll(".seg")];
    const thumb = $("segThumb");
    const moveThumb = (btn) => { thumb.style.width = btn.offsetWidth + "px"; thumb.style.transform = `translateX(${btn.offsetLeft - 3}px)`; };
    segs.forEach((b) => b.addEventListener("click", () => {
      segs.forEach((x) => x.classList.toggle("active", x === b));
      S.filter = b.dataset.filter; moveThumb(b); renderList();
    }));
    requestAnimationFrame(() => moveThumb(segs[0]));

    // ventana
    document.querySelectorAll("[data-win]").forEach((b) => b.addEventListener("click", () => send(b.dataset.win)));
    document.querySelectorAll("[data-drag]").forEach((el) => {
      el.addEventListener("mousedown", (e) => { if (e.button === 0 && e.detail === 1) send("drag"); });
      el.addEventListener("dblclick", () => send("maximize"));
    });
    document.querySelectorAll("[data-edge]").forEach((el) =>
      el.addEventListener("mousedown", (e) => { if (e.button === 0) { e.preventDefault(); send("resize", { edge: el.dataset.edge }); } }));

    // reflejo especular del vidrio
    document.addEventListener("mousemove", (e) => {
      for (const el of document.querySelectorAll(".glass")) {
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${e.clientX - r.left}px`);
        el.style.setProperty("--my", `${e.clientY - r.top}px`);
      }
    }, { passive: true });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && document.activeElement === document.body) primaryAction();
      if (e.key === "Escape" && !$("modal").classList.contains("hidden")) $("modalCancel").click();
      else if (e.key === "Escape" && !$("onyxHistory").classList.contains("hidden")) closeOnyxHistory();
    });
    document.addEventListener("contextmenu", (e) => e.preventDefault());

    // refresco periodico del catalogo (detecta versiones nuevas sin reiniciar)
    setInterval(() => send("catalog"), 5 * 60 * 1000);
  }

  if (host) host.addEventListener("message", (e) => onMessage(e.data));
  wire();
  renderAll();
  send("ready");
})();
