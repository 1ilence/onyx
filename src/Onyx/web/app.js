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
    const d = new Date(iso);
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
  const games = () => (S.catalog && Array.isArray(S.catalog.games) ? S.catalog.games : []);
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
      list.innerHTML = `<li class="list-empty">${S.catalog ? (S.filter === "installed" ? "Todavía no instalaste ningún juego." : "Sin resultados.") : ""}</li>`;
      return;
    }

    list.innerHTML = items.map((g, i) => {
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
      ["Publicado", fmtDate(g.released)],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("");

    $("desc").textContent = g.description || "";
    $("notes").textContent = g.notes || "—";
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
      case "ready": label = "Jugar"; break;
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
    $("footText").textContent = text;
  }

  function renderLauncherUpdate() {
    const l = S.catalog && S.catalog.launcher;
    const pill = $("launcherUpdate");
    if (l && l.version && cmpVer(l.version, S.version) > 0 && !S.selfUpdating) {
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
    if (!l || S.selfUpdating) return;
    S.selfUpdating = true;
    renderLauncherUpdate();
    toast(`Actualizando Onyx a v${l.version}… se va a reiniciar solo.`, false, 8000);
    send("selfupdate", { version: l.version, url: l.url, sha256: l.sha256 });
  }

  function onCatalog(json) {
    let cat;
    try { cat = JSON.parse(json); } catch { renderFooter(false, "Catálogo inválido"); return; }
    const first = !S.catalog;
    S.catalog = cat;
    renderFooter(true, `Onyx v${S.version} · ${games().length} ${games().length === 1 ? "juego" : "juegos"}`);
    if (!gameById(S.selected)) S.selected = games().length ? games()[0].id : null;
    renderAll();

    if (first) {
      const l = cat.launcher;
      if (l && cmpVer(l.version, S.version) > 0 && !S.state.running.length && !S.state.busy.length) {
        selfUpdate();
        return;
      }
      if (S.autoTarget && gameById(S.autoTarget)) {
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
        document.body.classList.toggle("maximized", !!m.maximized);
        { const i = S.args.indexOf("--auto"); if (i >= 0) S.autoTarget = S.args[i + 1]; }
        renderFooter(null, `Onyx v${S.version} · conectando…`);
        if (S.args.includes("--updated")) toast(`Onyx se actualizó a v${S.version}`);
        break;
      case "catalog": onCatalog(m.json); break;
      case "catalog-error":
        renderFooter(false, "Sin conexión");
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
        toast(`${g ? g.title : m.id} v${m.version} listo para jugar`);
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
    $("btnCancel").addEventListener("click", () => send("cancel", { id: S.selected }));
    $("btnFolder").addEventListener("click", () => send("folder", { id: S.selected }));
    $("btnUninstall").addEventListener("click", async () => {
      const g = gameById(S.selected);
      if (!g) return;
      if (await confirmModal(`¿Desinstalar ${g.title}?`, "Se borran los archivos del juego. Lo podés volver a instalar cuando quieras.", "Desinstalar"))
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
