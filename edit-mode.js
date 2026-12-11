// ============================================================
//  ADEPT — inline edit mode (shared across pages)
//
//  Toggle with ⌘B (Mac) or Ctrl+B. On first toggle in a session
//  prompts for admin password; valid password caches in
//  sessionStorage so subsequent toggles are immediate.
//
//  Editable surfaces:
//    [data-edit="path.to.field"]      contentEditable text
//    [data-edit-img="path.prefix"]    background-image swap
//
//  Edits POST to /api/content (server writes ./content.json).
//  Images POST to /api/upload (server writes ./uploads/<file>,
//  returns a public URL stored in content.<prefix>.img).
//
//  Pages call window.AdeptEdit.apply() after re-rendering
//  dynamic content (e.g. case.html on hashchange) so overrides
//  re-apply to the new DOM.
// ============================================================

(function () {
  const body = document.body;
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
  // Server inlines content into window.__ADEPT_CONTENT__ so we have data on
  // the very first sync render — no flash of empty/black cards while we wait
  // for /api/content to come back.
  let content = (typeof window !== "undefined" && window.__ADEPT_CONTENT__) || {};
  let password = sessionStorage.getItem("adept-auth") || "";
  let saveTimer = 0;
  let savingEl = null;

  // ---- nested-path helpers ----
  function getPath(obj, path) {
    const parts = path.split(".");
    let o = obj;
    for (const p of parts) {
      if (!o || typeof o !== "object") return undefined;
      o = o[p];
    }
    return o;
  }
  function setPath(obj, path, value) {
    const parts = path.split(".");
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i];
      if (typeof o[key] !== "object" || o[key] === null) o[key] = isNaN(parts[i + 1]) ? {} : [];
      o = o[key];
    }
    o[parts[parts.length - 1]] = value;
  }
  function unsetPath(obj, path) {
    const parts = path.split(".");
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!o || typeof o !== "object" || !(parts[i] in o)) return;
      o = o[parts[i]];
    }
    if (o) delete o[parts[parts.length - 1]];
  }

  // ---- автозапуск фонового видео ----
  // Браузер вправе отказать даже беззвучному видео: на iPhone так делает режим
  // энергосбережения, в настройках Safari автовоспроизведение можно запретить
  // для сайта, да и Chrome на Android порой тянет с решением. Отказ выглядит
  // некрасиво — первый экран замирает картинкой, а поверх ложится системная
  // кнопка плей. Поэтому после отказа ждём первого касания страницы: человек
  // ничего не нажимает специально, видео само оживает от скролла или тапа.
  const WAKE_EVENTS = ["touchstart", "pointerdown", "click", "scroll", "keydown"];
  function tryPlay(video) {
    if (!video || video._adeptWired === video.currentSrc) return;
    const go = () => {
      const p = video.play();
      return p && p.catch ? p.catch(() => {}) : Promise.resolve();
    };
    go().then(() => {
      if (!video.paused) return;
      video._adeptWired = video.currentSrc;
      const wake = () => {
        WAKE_EVENTS.forEach(ev => window.removeEventListener(ev, wake));
        go();
      };
      WAKE_EVENTS.forEach(ev =>
        window.addEventListener(ev, wake, { passive: true }));
    });
  }

  // ---- API ----
  async function fetchContent() {
    try {
      const r = await fetch(document.documentElement.lang === "en" ? "/en/api/content" : "/api/content", { cache: "no-store" });
      const fresh = await r.json();
      // Пустой ответ не считаем ответом: он беднее того, что уже вложил сервер.
      if (fresh && typeof fresh === "object" && Object.keys(fresh).length) content = fresh;
    } catch (e) {
      // Сеть отвалилась — оставляем контент, вложенный сервером в страницу.
      // Раньше здесь стояло content = {}, и перерисовка сносила видео первого
      // экрана: на телефоне запрос срывается легко, и вместо шоурила
      // оставалась неподвижная картинка с кнопкой плей поверх.
      console.warn("fetch content:", e);
    }
    applyOverrides();
    // Let dynamic pages (case.html) re-render with the new content
    window.dispatchEvent(new Event("adept-content-loaded"));
  }
  async function saveContent() {
    if (!password) return false;
    showSaving(true);
    try {
      const r = await fetch("/api/content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, content })
      });
      if (!r.ok) {
        if (r.status === 401) {
          password = "";
          sessionStorage.removeItem("adept-auth");
          alert("Пароль больше не действителен");
        }
        showSaving(false);
        return false;
      }
      showSaving(false, "сохранено");
      return true;
    } catch (e) { console.error(e); showSaving(false); return false; }
  }
  async function uploadImage(dataUrl) {
    if (!password) return null;
    try {
      const r = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, dataUrl })
      });
      if (!r.ok) {
        if (r.status === 401) { password = ""; sessionStorage.removeItem("adept-auth"); }
        alert("Загрузка не удалась");
        return null;
      }
      const { url } = await r.json();
      return url;
    } catch (e) { console.error(e); return null; }
  }
  async function checkPassword(pw) {
    try {
      const r = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw })
      });
      const { ok } = await r.json();
      return !!ok;
    } catch (e) { return false; }
  }

  function showSaving(on, msg) {
    if (!savingEl) savingEl = document.getElementById("edit-saving");
    if (!savingEl) return;
    savingEl.textContent = msg || "сохраняю…";
    savingEl.style.display = on || msg ? "" : "none";
    if (msg) {
      clearTimeout(showSaving._t);
      showSaving._t = setTimeout(() => { savingEl.style.display = "none"; }, 1400);
    }
  }

  // Debounced save — multiple rapid edits batch into one POST
  function queueSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveContent, 200);
  }

  // ---- Vimeo helpers ----
  function parseVimeoInput(input) {
    if (!input) return null;
    const s = String(input).trim();
    // 1. iframe embed code or player URL
    let m = s.match(/player\.vimeo\.com\/video\/(\d+)(?:[?&]h=([a-zA-Z0-9]+))?/);
    if (m) return { id: m[1], hash: m[2] || "" };
    // 2. vimeo.com/123 or vimeo.com/123/abc
    m = s.match(/vimeo\.com\/(?:video\/)?(\d+)(?:\/([a-zA-Z0-9]+))?/);
    if (m) return { id: m[1], hash: m[2] || "" };
    // 3. plain numeric ID
    m = s.match(/^(\d{6,})$/);
    if (m) return { id: m[1], hash: "" };
    return null;
  }
  function vimeoSrc(vimeo, mode) {
    if (!vimeo || !vimeo.id) return null;
    const h = vimeo.hash ? `h=${encodeURIComponent(vimeo.hash)}&` : "";
    const params = mode === "background"
      ? "background=1&autoplay=1&loop=1&muted=1&autopause=0"
      : "title=0&byline=0&portrait=0&dnt=1";
    return `https://player.vimeo.com/video/${vimeo.id}?${h}${params}`;
  }

  // ---- nav font variant ----
  function applyNavFont() {
    const variant = getPath(content, "ui.navFont") || "unbounded-caps";
    if (variant === "unbounded-caps") {
      delete document.body.dataset.navFont;
    } else {
      document.body.dataset.navFont = variant;
    }
    document.querySelectorAll(".edit-font-picker button[data-font]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.dataset.font === variant ? "true" : "false");
    });
  }

  // ---- brand-tag variant ----
  function applyBrandStyle() {
    const variant = getPath(content, "ui.brandStyle") || "tag-lime";
    if (variant === "tag-lime") {
      delete document.body.dataset.brandStyle;
    } else {
      document.body.dataset.brandStyle = variant;
    }
    document.querySelectorAll(".edit-brand-picker button[data-brand]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.dataset.brand === variant ? "true" : "false");
    });
  }

  // ---- hover-cta variant ----
  function applyCtaStyle() {
    const variant = getPath(content, "ui.ctaStyle") || "center";
    if (variant === "center") {
      delete document.body.dataset.ctaStyle;
    } else {
      document.body.dataset.ctaStyle = variant;
    }
    document.querySelectorAll(".edit-cta-picker button[data-cta]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.dataset.cta === variant ? "true" : "false");
    });
  }

  // ---- cta block layout ----
  function applyCtaLayout() {
    const variant = getPath(content, "ui.ctaLayout") || "strip";
    if (variant === "strip") {
      delete document.body.dataset.ctaLayout;
    } else {
      document.body.dataset.ctaLayout = variant;
    }
    document.querySelectorAll(".edit-ctalayout-picker button[data-cta-layout]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.dataset.ctaLayout === variant ? "true" : "false");
    });
  }

  // ---- brands strip visibility (admin toggle) ----
  function applyBrandsVisibility() {
    const hidden = !!getPath(content, "ui.brandsHidden");
    if (hidden) document.body.dataset.brandsHidden = "1";
    else delete document.body.dataset.brandsHidden;
    document.querySelectorAll("#edit-toggle-brands").forEach(btn => {
      btn.setAttribute("aria-pressed", hidden ? "true" : "false");
      btn.textContent = hidden ? "Бренды: скрыты" : "Бренды: видны";
    });
  }

  // ---- logo variant ----
  function applyLogoStyle() {
    const variant = getPath(content, "ui.logoStyle") || "lime-text";
    if (variant === "lime-text") {
      delete document.body.dataset.logo;
    } else {
      document.body.dataset.logo = variant;
    }
    document.querySelectorAll(".edit-logo-picker button[data-logo]").forEach(btn => {
      btn.setAttribute("aria-pressed", btn.dataset.logo === variant ? "true" : "false");
    });
  }

  // ---- scrim opacity sliders (hero + cases) ----
  function applyScrimSettings() {
    const root = document.documentElement.style;
    const hero  = getPath(content, "ui.scrimHero");
    const cases = getPath(content, "ui.scrimCases");
    if (hero  != null) root.setProperty("--scrim-hero",  hero  / 100);
    else root.removeProperty("--scrim-hero");
    if (cases != null) root.setProperty("--scrim-cases", cases / 100);
    else root.removeProperty("--scrim-cases");
    // Mirror values into slider inputs + their text readout
    document.querySelectorAll('input[type="range"][data-scrim]').forEach(input => {
      const key = input.dataset.scrim;
      const v = (key === "hero") ? hero : cases;
      const defaults = { hero: 45, cases: 78 };
      input.value = v != null ? v : defaults[key];
      const display = document.querySelector(`[data-scrim-val="${key}"]`);
      if (display) display.textContent = input.value;
    });
  }

  // ---- кадрирование фото: [data-crop] внутри [data-edit-img] ----
  // В режиме редактирования фото тянется мышью/пальцем (сдвиг) и
  // масштабируется колесом или кнопками +/−. Хранится в <prefix>.crop = {x,y,z}.
  const cropImgSize = new Map();
  function cropUrl(el) {
    const m = /url\(["']?([^"')]+)["']?\)/.exec(el.style.backgroundImage || getComputedStyle(el).backgroundImage || "");
    return m ? m[1] : "";
  }
  function applyCrop(el) {
    const prefix = el.dataset.editImg; if (!prefix) return;
    const c = getPath(content, prefix + ".crop") || {};
    const x = typeof c.x === "number" ? c.x : 50, y = typeof c.y === "number" ? c.y : 50, z = typeof c.z === "number" ? c.z : 1;
    const url = cropUrl(el);
    const setSize = (iw, ih) => {
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
      // ширина картинки в % от рамки при «cover», затем умножаем на масштаб
      const cover = Math.max(1, (iw / ih) / (r.width / r.height));
      el.style.backgroundSize = (cover * z * 100).toFixed(2) + "% auto";
      el.style.backgroundPosition = x.toFixed(2) + "% " + y.toFixed(2) + "%";
    };
    if (!url) return;
    const known = cropImgSize.get(url);
    if (known) return setSize(known[0], known[1]);
    const im = new Image();
    im.onload = () => { cropImgSize.set(url, [im.naturalWidth, im.naturalHeight]); setSize(im.naturalWidth, im.naturalHeight); };
    im.src = url;
  }
  function applyCrops() { document.querySelectorAll("[data-crop][data-edit-img]").forEach(applyCrop); }
  function wireCrop() {
    document.querySelectorAll("[data-crop][data-edit-img]").forEach(el => {
      if (el.dataset.cropWired === "1") return; el.dataset.cropWired = "1";
      const prefix = el.dataset.editImg;
      const get = () => Object.assign({ x: 50, y: 50, z: 1 }, getPath(content, prefix + ".crop") || {});
      const put = (c) => { setPath(content, prefix + ".crop", c); applyCrop(el); };
      let saveT = null;
      const saveSoon = () => { clearTimeout(saveT); saveT = setTimeout(() => saveContent(), 500); };
      let drag = null;
      el.addEventListener("pointerdown", e => {
        if (!document.body.classList.contains("edit-mode") || e.target.closest("button")) return;
        e.preventDefault(); el.setPointerCapture(e.pointerId);
        drag = { sx: e.clientX, sy: e.clientY, c: get() };
      });
      el.addEventListener("pointermove", e => {
        if (!drag) return;
        const r = el.getBoundingClientRect();
        // тянем картинку за палец: движение вправо открывает левую часть
        const k = 100 / Math.max(0.2, drag.c.z - 1 + 0.6);
        const x = Math.min(100, Math.max(0, drag.c.x - (e.clientX - drag.sx) / r.width * k));
        const y = Math.min(100, Math.max(0, drag.c.y - (e.clientY - drag.sy) / r.height * k));
        put(Object.assign({}, drag.c, { x, y }));
      });
      const end = () => { if (drag) { drag = null; saveSoon(); } };
      el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
      el.addEventListener("wheel", e => {
        if (!document.body.classList.contains("edit-mode")) return;
        e.preventDefault();
        const c = get(); c.z = Math.min(3, Math.max(1, c.z * (e.deltaY < 0 ? 1.06 : 1 / 1.06)));
        put(c); saveSoon();
      }, { passive: false });
      // кнопки масштаба и сброса (видны только в режиме редактирования)
      const bar = document.createElement("div");
      bar.className = "crop-ctl";
      bar.innerHTML = '<button type="button" data-z="out">−</button><button type="button" data-z="in">+</button><button type="button" data-z="reset">Сброс</button><span>тяни фото</span>';
      bar.addEventListener("click", e => {
        const b = e.target.closest("button"); if (!b) return;
        e.preventDefault(); e.stopPropagation();
        let c = get();
        if (b.dataset.z === "in") c.z = Math.min(3, c.z * 1.1);
        if (b.dataset.z === "out") c.z = Math.max(1, c.z / 1.1);
        if (b.dataset.z === "reset") c = { x: 50, y: 50, z: 1 };
        put(c); saveSoon();
      });
      el.appendChild(bar);
    });
  }
  window.addEventListener("resize", () => applyCrops());

  // ---- mobile burger menu ----
  function wireBurger() {
    const burger = document.querySelector(".header-burger");
    if (!burger || burger.dataset.wired === "1") return;
    burger.dataset.wired = "1";
    const close = () => document.body.classList.remove("menu-open");
    burger.addEventListener("click", () => {
      document.body.classList.toggle("menu-open");
    });
    document.querySelectorAll(".header-nav a").forEach(a => {
      a.addEventListener("click", close);
    });
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") close();
    });
  }

  // ---- card hover → autoplay vimeo preview ----
  // Strategy: each card's Vimeo iframe runs in `background` mode (muted +
  // looping) continuously from page load. Hover only toggles opacity via
  // the .is-playing class — no pause/play SDK calls, so there's never a
  // re-buffer black frame on mouse-enter. Trade-off: slightly more network
  // chatter, but the visual snap is instant which is what we want for a
  // portfolio.
  function wireCardHover() {
    document.querySelectorAll(".case[data-id]").forEach(card => {
      if (card.dataset.hoverWired === "1") return;
      const id = card.dataset.id;
      const vimeo = getPath(content, `cases.${id}.vimeo`);
      if (!vimeo || !vimeo.id) return;
      const pic = card.querySelector(".pic");
      if (!pic) return;
      card.dataset.hoverWired = "1";

      // Background-mode iframe autoplays muted + looped forever.
      const hash = vimeo.hash ? `h=${encodeURIComponent(vimeo.hash)}&` : "";
      const ifr = document.createElement("iframe");
      ifr.className = "hover-video";
      ifr.src = `https://player.vimeo.com/video/${vimeo.id}?${hash}background=1&autoplay=1&loop=1&muted=1&autopause=0&dnt=1`;
      ifr.allow = "autoplay; fullscreen; picture-in-picture";
      ifr.allowFullscreen = true;
      pic.appendChild(ifr);

      card.addEventListener("mouseenter", () => card.classList.add("is-playing"));
      card.addEventListener("mouseleave", () => card.classList.remove("is-playing"));
    });
  }

  // ---- apply overrides to current DOM ----
  function applyOverrides() {
    setTimeout(() => { wireCrop(); applyCrops(); }, 0);
    applyNavFont();
    applyBrandStyle();
    applyCtaStyle();
    applyCtaLayout();
    applyLogoStyle();
    applyBrandsVisibility();
    applyScrimSettings();
    wireBurger();
    wireCardHover();
    document.querySelectorAll("[data-edit]").forEach(el => {
      if (el === document.activeElement) return; // don't clobber while editing
      const v = getPath(content, el.dataset.edit);
      if (typeof v !== "string") return;
      const html = renderRich(v);
      if (el.innerHTML !== html) el.innerHTML = html;
    });
    document.querySelectorAll("[data-edit-href]").forEach(el => {
      const v = getPath(content, el.dataset.editHref);
      if (typeof v === "string" && v) el.setAttribute("href", v);
    });
    // Без контента перерисовывать нечем, а снести готовую серверную разметку
    // ничего не стоит — поэтому молча оставляем слот как есть.
    if (!content || !Object.keys(content).length) return;
    document.querySelectorAll("[data-edit-img]").forEach(el => {
      const prefix = el.dataset.editImg;
      const imgUrl = getPath(content, prefix + ".img");
      const vimeo = getPath(content, prefix + ".vimeo");
      const videoMode = el.dataset.videoMode; // "background" | "player" | undefined
      // Our own file, if there is one. `bgVideo` is a separate lighter cut for
      // the autoplaying background; `video` is the full-quality reel.
      const localVideo = getPath(content, prefix + ".bgVideo") ||
        getPath(content, prefix + ".video") || "";
      // Poster priority for the .pic background: user-uploaded img > modal
      // poster > cached vimeo thumbnail. The poster sits behind the video and
      // shows as a static first-frame placeholder while the player loads.
      const poster = imgUrl || getPath(content, prefix + ".videoPoster") ||
        (vimeo && vimeo.thumb) || "";

      if (el.dataset.origBg === undefined) {
        el.dataset.origBg = el.style.backgroundImage || "";
        el.dataset.origFilter = el.style.filter || "";
      }

      const old = el.querySelector(":scope > .adept-video");
      const setPoster = () => {
        if (poster) {
          el.style.backgroundImage = `url('${poster}')`;
          el.style.backgroundSize = "cover";
          el.style.backgroundPosition = "center";
          el.style.filter = "none";
        } else {
          el.style.backgroundImage = el.dataset.origBg || "none";
          el.style.filter = el.dataset.origFilter || "";
        }
      };

      // Own file wins over Vimeo: starts sooner and pulls no third-party
      // scripts. Background mode has to be muted — browsers block autoplay
      // with sound, and an unmuted first screen would be wrong anyway.
      if (videoMode && localVideo) {
        const isBg = videoMode === "background";
        if (!old || old.tagName !== "VIDEO" || old.getAttribute("src") !== localVideo) {
          if (old) old.remove();
          const vid = document.createElement("video");
          vid.className = "adept-video";
          // Атрибуты, а не только свойства, и до присвоения src: Safari на iOS
          // решает, можно ли автозапуск, по атрибутам muted и playsinline в
          // момент начала загрузки. Со свойствами, выставленными позже,
          // он отказывает и рисует поверх свою кнопку плей.
          if (isBg) {
            vid.setAttribute("muted", "");
            vid.setAttribute("autoplay", "");
            vid.setAttribute("loop", "");
          }
          vid.setAttribute("playsinline", "");
          vid.muted = isBg;
          vid.playsInline = true;
          vid.controls = !isBg;
          if (poster) vid.poster = poster;
          vid.src = localVideo;
          el.appendChild(vid);
          if (isBg) tryPlay(vid);
        } else if (isBg) {
          // Разметку сервера оставили как есть — но убедимся, что она играет:
          // автозапуск мог быть отклонён ещё до того, как сюда дошли.
          tryPlay(old);
        }
        setPoster();
        return;
      }

      // If video mode + vimeo set → render iframe over the slot, with
      // the cached thumbnail underneath as a no-flash first-frame poster.
      if (videoMode && vimeo && vimeo.id) {
        const wantedSrc = vimeoSrc(vimeo, videoMode);
        if (!old || old.src !== wantedSrc) {
          if (old) old.remove();
          const ifr = document.createElement("iframe");
          ifr.className = "adept-video";
          ifr.src = wantedSrc;
          ifr.allow = "autoplay; fullscreen; picture-in-picture; clipboard-write";
          ifr.allowFullscreen = true;
          el.appendChild(ifr);
        }
        setPoster();
        return;
      }

      // No video mode on this slot → remove any leftover adept-video iframe
      // (the .hover-video iframes used by card-hover are a separate class
      //  and aren't touched here).
      if (old) old.remove();
      setPoster();
    });
    // If we're in edit-mode, re-apply contentEditable to any freshly-rendered
    // [data-edit] elements that came in via re-render (case.html update(),
    // adeptRenderCases on index/portfolio). Without this, the new spans
    // accept cursor focus but reject typed input — they're not editable.
    if (body.classList.contains("edit-mode")) applyContentEditable(true);
  }

  // ---- drag-and-drop case reordering (edit-mode only) ----
  let dragSrcId = null;
  function setCardsDraggable(on) {
    document.querySelectorAll(".case[data-id]").forEach(card => {
      if (on) card.setAttribute("draggable", "true");
      else card.setAttribute("draggable", "false");
    });
  }
  document.addEventListener("dragstart", (e) => {
    if (!body.classList.contains("edit-mode")) return;
    if (e.target.matches && (e.target.matches("[data-edit]") || e.target.closest("[data-edit], .edt-img-ctl"))) {
      e.preventDefault(); return;
    }
    const card = e.target.closest && e.target.closest(".case[data-id]");
    if (!card) return;
    dragSrcId = card.dataset.id;
    card.classList.add("dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", dragSrcId); } catch (_) {}
    }
  });
  document.addEventListener("dragover", (e) => {
    if (!body.classList.contains("edit-mode") || !dragSrcId) return;
    const card = e.target.closest && e.target.closest(".case[data-id]");
    if (!card || card.classList.contains("dragging")) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    document.querySelectorAll(".case.drag-over").forEach(c => {
      if (c !== card) c.classList.remove("drag-over");
    });
    card.classList.add("drag-over");
  });
  document.addEventListener("dragleave", (e) => {
    const card = e.target.closest && e.target.closest(".case[data-id]");
    if (card && !card.contains(e.relatedTarget)) card.classList.remove("drag-over");
  });
  document.addEventListener("drop", async (e) => {
    if (!body.classList.contains("edit-mode") || !dragSrcId) return;
    e.preventDefault();
    const targetCard = e.target.closest && e.target.closest(".case[data-id]");
    if (!targetCard) { cleanupDrag(); return; }
    const targetId = targetCard.dataset.id;
    if (targetId === dragSrcId) { cleanupDrag(); return; }

    const order = window.adeptGetOrder ? window.adeptGetOrder() : null;
    if (!Array.isArray(order)) { cleanupDrag(); return; }
    const draggedIdx = order.indexOf(dragSrcId);
    if (draggedIdx < 0) { cleanupDrag(); return; }
    order.splice(draggedIdx, 1);
    const newTargetIdx = order.indexOf(targetId);
    if (newTargetIdx < 0) { cleanupDrag(); return; }
    order.splice(newTargetIdx, 0, dragSrcId);

    setPath(content, "ui.order", order);
    await saveContent();
    cleanupDrag();
    if (typeof window.adeptRenderCases === "function") {
      window.adeptRenderCases();
      setCardsDraggable(true); // freshly rendered cards need draggable too
    }
  });
  document.addEventListener("dragend", () => { cleanupDrag(); });
  function cleanupDrag() {
    document.querySelectorAll(".case.dragging, .case.drag-over").forEach(c => {
      c.classList.remove("dragging", "drag-over");
    });
    dragSrcId = null;
  }

  // ---- mode toggle (password-gated) ----
  async function ensureAuth() {
    if (password) return true;
    const input = prompt("Пароль администратора:");
    if (input === null || input === "") return false;
    const ok = await checkPassword(input);
    if (!ok) { alert("Неверный пароль"); return false; }
    password = input;
    sessionStorage.setItem("adept-auth", password);
    return true;
  }
  function applyContentEditable(on) {
    document.querySelectorAll("[data-edit]").forEach(el => {
      el.contentEditable = on ? "true" : "false";
      el.spellcheck = false;
    });
  }
  async function setMode(on) {
    if (on && !(await ensureAuth())) return;
    body.classList.toggle("edit-mode", on);
    setCardsDraggable(on);
    applyContentEditable(on);
    // Note: we DON'T trigger a full case re-render here anymore.
    // Re-rendering would rebuild every card iframe and force a fresh
    // Vimeo buffer cycle — hover previews would lag for ~1s.
    // To manage hidden cases, the admin uses /portfolio (where the
    // grid always shows all entries) and the hide/show action there
    // triggers its own targeted re-render with fresh state.
  }
  function toggle() { if (document.documentElement.lang === "en") { location.href = (location.pathname.replace(/^\/en(?=\/|$)/,"") || "/") + "?lang=ru" + location.hash; return; } return setMode(!body.classList.contains("edit-mode")); }

  // ---- keyboard ----
  window.addEventListener("keydown", e => {
    const cmd = isMac ? e.metaKey : e.ctrlKey;
    if (cmd && (e.key === "b" || e.key === "B")) {
      e.preventDefault();
      toggle();
    } else if (e.key === "Escape" && body.classList.contains("edit-mode")) {
      const tgt = e.target;
      if (tgt && tgt.matches && tgt.matches("[data-edit]")) { tgt.blur(); return; }
      setMode(false);
    }
  });

  // ---- rich-text serialize / render ----
  // Walk the contentEditable DOM and emit a SAFE subset: bold/italic/
  // underline tags + \n line breaks. Text nodes are kept RAW (not escaped)
  // so renderRich can escape-then-restore on the way out without double
  // encoding. Anything outside the allowlist is unwrapped (its text kept).
  function serializeRich(root) {
    let out = "";
    root.childNodes.forEach(node => {
      if (node.nodeType === 3) { out += node.nodeValue; return; }   // text
      if (node.nodeType !== 1) return;                               // skip comments etc
      const tag = node.tagName;
      if (tag === "BR") { out += "\n"; return; }
      const inner = serializeRich(node);
      if (tag === "DIV" || tag === "P") {
        if (out && !out.endsWith("\n")) out += "\n";
        out += inner;
        if (!out.endsWith("\n")) out += "\n";
        return;
      }
      let wrap = null;
      if (tag === "B" || tag === "STRONG") wrap = "b";
      else if (tag === "I" || tag === "EM") wrap = "i";
      else if (tag === "U") wrap = "u";
      else {
        const st = (node.getAttribute && node.getAttribute("style")) || "";
        if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(st)) wrap = "b";
        else if (/font-style\s*:\s*italic/i.test(st)) wrap = "i";
        else if (/text-decoration[^;]*underline/i.test(st)) wrap = "u";
      }
      out += wrap ? `<${wrap}>${inner}</${wrap}>` : inner;
    });
    return out;
  }
  function readEditable(el) {
    return serializeRich(el)
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  // Escape everything, then restore the allowlisted formatting tags. Safe to
  // feed straight into innerHTML — any <script> etc stays escaped.
  // (escapeHtml is declared later in this IIFE; it's hoisted as a const so we
  //  reference it via a local helper to avoid TDZ — define inline instead.)
  function renderRich(s) {
    const esc = String(s == null ? "" : s).replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    return esc.replace(/&lt;(\/?)(b|i|u|strong|em)&gt;/gi, "<$1$2>");
  }
  window.AdeptRenderRich = renderRich; // shared with page render functions

  // ---- text save on blur ----
  document.addEventListener("blur", e => {
    if (!e.target.matches || !e.target.matches("[data-edit]")) return;
    if (!body.classList.contains("edit-mode")) return;
    const path = e.target.dataset.edit;
    const text = readEditable(e.target);
    if (text) setPath(content, path, text);
    else { unsetPath(content, path); applyOverrides(); }
    queueSave();
  }, true);
  // Enter = line break (Shift not required). ESC = blur out.
  document.addEventListener("keydown", e => {
    if (!e.target.matches || !e.target.matches("[data-edit]")) return;
    if (!body.classList.contains("edit-mode")) return;
    if (e.key === "Escape") { e.preventDefault(); e.target.blur(); }
  });

  // ---- floating B/I/U toolbar on text selection ----
  // Native ⌘B/⌘I/⌘U already work in contentEditable; this just gives a
  // visible clickable affordance. execCommand is deprecated but still the
  // only cross-browser way to toggle inline formatting in contentEditable.
  let richToolbar = null;
  function ensureRichToolbar() {
    if (richToolbar) return richToolbar;
    richToolbar = document.createElement("div");
    richToolbar.className = "rich-toolbar";
    richToolbar.hidden = true;
    richToolbar.innerHTML = `
      <button type="button" data-rt="bold" title="Жирный (⌘B)"><b>Ж</b></button>
      <button type="button" data-rt="italic" title="Курсив (⌘I)"><i>К</i></button>
      <button type="button" data-rt="underline" title="Подчёркнутый (⌘U)"><u>П</u></button>`;
    document.body.appendChild(richToolbar);
    richToolbar.addEventListener("mousedown", (e) => {
      const btn = e.target.closest("button[data-rt]");
      if (!btn) return;
      e.preventDefault(); // keep the text selection alive
      document.execCommand(btn.dataset.rt, false, null);
    });
    return richToolbar;
  }
  function updateRichToolbar() {
    if (!body.classList.contains("edit-mode")) { if (richToolbar) richToolbar.hidden = true; return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { if (richToolbar) richToolbar.hidden = true; return; }
    // selection must be inside an editable [data-edit] element
    let node = sel.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement;
    const editable = node && node.closest && node.closest('[data-edit][contenteditable="true"]');
    if (!editable) { if (richToolbar) richToolbar.hidden = true; return; }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { if (richToolbar) richToolbar.hidden = true; return; }
    const tb = ensureRichToolbar();
    tb.hidden = false;
    const tbRect = tb.getBoundingClientRect();
    let top = rect.top - tbRect.height - 8 + window.scrollY;
    if (top < window.scrollY + 4) top = rect.bottom + 8 + window.scrollY; // flip below if no room
    let left = rect.left + rect.width / 2 - tbRect.width / 2 + window.scrollX;
    left = Math.max(8, Math.min(left, window.innerWidth - tbRect.width - 8));
    tb.style.top = top + "px";
    tb.style.left = left + "px";
  }
  document.addEventListener("selectionchange", updateRichToolbar);
  window.addEventListener("scroll", () => { if (richToolbar && !richToolbar.hidden) updateRichToolbar(); }, true);

  // ---- click on [data-edit-href] in edit-mode → prompt to change the URL ----
  // Capture-phase, but ONLY fires when the click target itself is the
  // [data-edit-href] anchor (or a non-editable descendant of it). If the
  // target lives inside a nested [data-edit] text span, we leave the click
  // alone so the inline-text editor can focus normally.
  document.addEventListener("click", async e => {
    if (!body.classList.contains("edit-mode")) return;
    if (e.target.closest("[data-edit]")) return;
    const el = e.target.closest("[data-edit-href]");
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const path = el.dataset.editHref;
    const cur = getPath(content, path) || el.getAttribute("href") || "";
    const next = prompt("Куда ведёт ссылка? (URL целиком)\nПусто = вернуть значение по умолчанию.", cur);
    if (next === null) return;
    if (next.trim() === "") {
      unsetPath(content, path);
    } else {
      setPath(content, path, next.trim());
    }
    await saveContent();
    applyOverrides();
  }, true);

  // ---- play button → lightbox ----
  // Works across all pages: cards (data-play-case), poster + gallery
  // (data-play-vimeo). Builds a shared lightbox on first use.
  // Registered BEFORE the link-suppressor so it gets first crack at
  // the click event in capture phase.
  document.addEventListener("click", (e) => {
    const playBtn = e.target.closest(".case-play[data-play-case], .case-play[data-play-vimeo]");
    if (!playBtn) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    let vimeoId, vimeoHash;
    if (playBtn.dataset.playCase) {
      const id = playBtn.dataset.playCase;
      const vimeo = getPath(content, `cases.${id}.vimeo`);
      if (!vimeo || !vimeo.id) return;
      vimeoId = vimeo.id;
      vimeoHash = vimeo.hash || "";
    } else {
      vimeoId = playBtn.dataset.playVimeo;
      vimeoHash = playBtn.dataset.playHash || "";
      if (!vimeoId) return;
    }
    let modal = document.getElementById("video-lightbox");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "video-lightbox";
      modal.className = "showreel-modal";
      modal.hidden = true;
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.innerHTML = `
        <div class="showreel-backdrop" data-vl-close></div>
        <div class="showreel-frame">
          <button class="showreel-close" type="button" data-vl-close aria-label="Закрыть">×</button>
          <div class="showreel-video"><iframe src="" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe></div>
        </div>`;
      document.body.appendChild(modal);
      modal.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-vl-close]")) {
          modal.querySelector("iframe").src = "";
          modal.hidden = true;
          document.body.classList.remove("showreel-open");
        }
      });
      window.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && !modal.hidden) {
          modal.querySelector("iframe").src = "";
          modal.hidden = true;
          document.body.classList.remove("showreel-open");
        }
      });
    }
    const hash = vimeoHash ? `h=${encodeURIComponent(vimeoHash)}&` : "";
    modal.querySelector("iframe").src = `https://player.vimeo.com/video/${vimeoId}?${hash}autoplay=1&title=0&byline=0&portrait=0&dnt=1`;
    modal.hidden = false;
    document.body.classList.add("showreel-open");
  }, true);

  // ---- suppress link navigation while editing ----
  document.addEventListener("click", e => {
    if (!body.classList.contains("edit-mode")) return;
    if (e.target.closest(".edt-img-ctl, [data-edit], [data-edit-href], .edit-bar, .case-play")) return;
    const link = e.target.closest("a[href]");
    if (link) e.preventDefault();
  }, true);

  // ---- image replace / reset ----
  document.addEventListener("click", async e => {
    const btn = e.target.closest(".edt-img-ctl button");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const target = btn.dataset.imgTarget;
    const action = btn.dataset.imgAction;
    if (action === "replace") {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = async () => {
        const file = input.files[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { alert("Файл больше 8 МБ"); return; }
        const dataUrl = await fileToDataURL(file);
        showSaving(true);
        const url = await uploadImage(dataUrl);
        if (!url) { showSaving(false); return; }
        setPath(content, `${target}.img`, url);
        await saveContent();
        applyOverrides();
      };
      input.click();
    } else if (action === "vimeo") {
      const cur = getPath(content, `${target}.vimeo`);
      const current = cur && cur.id ? `https://vimeo.com/${cur.id}${cur.hash ? "/" + cur.hash : ""}` : "";
      const raw = prompt("Вставь Vimeo URL / ID / embed-код\n(пусто = убрать видео):", current);
      if (raw === null) return; // cancelled
      if (raw.trim() === "") {
        unsetPath(content, `${target}.vimeo`);
      } else {
        const parsed = parseVimeoInput(raw);
        if (!parsed) { alert("Не удалось распознать ссылку Vimeo"); return; }
        setPath(content, `${target}.vimeo`, parsed);
      }
      await saveContent();
      applyOverrides();
    } else if (action === "reset") {
      unsetPath(content, `${target}.img`);
      unsetPath(content, `${target}.vimeo`);
      await saveContent();
      applyOverrides();
    } else if (action === "hide" || action === "show") {
      // target is "cases.<id>" → strip the prefix
      const id = String(target).replace(/^cases\./, "");
      if (!id) return;
      const cur = (getPath(content, "ui.hiddenCases") || []).filter(x => x !== id);
      if (action === "hide") cur.push(id);
      setPath(content, "ui.hiddenCases", cur);
      await saveContent();
      if (typeof window.adeptRenderCases === "function") window.adeptRenderCases();
      // case.html listens for this to re-render the «next cases» grid
      window.dispatchEvent(new Event("adept-content-loaded"));
    }
  });

  function fileToDataURL(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // ---- toolbar ----
  document.addEventListener("click", async e => {
    if (e.target.closest("#edit-done")) setMode(false);
    if (e.target.closest("#edit-reset")) {
      if (!confirm("Сбросить все правки? Это удалит content.json на сервере.")) return;
      content = {};
      await saveContent();
      location.reload();
    }
    const fontBtn = e.target.closest(".edit-font-picker button[data-font]");
    if (fontBtn) {
      setPath(content, "ui.navFont", fontBtn.dataset.font);
      applyNavFont();
      await saveContent();
    }
    const brandBtn = e.target.closest(".edit-brand-picker button[data-brand]");
    if (brandBtn) {
      setPath(content, "ui.brandStyle", brandBtn.dataset.brand);
      applyBrandStyle();
      await saveContent();
    }
    const ctaBtn = e.target.closest(".edit-cta-picker button[data-cta]");
    if (ctaBtn) {
      setPath(content, "ui.ctaStyle", ctaBtn.dataset.cta);
      applyCtaStyle();
      await saveContent();
    }
    const logoBtn = e.target.closest(".edit-logo-picker button[data-logo]");
    if (logoBtn) {
      setPath(content, "ui.logoStyle", logoBtn.dataset.logo);
      applyLogoStyle();
      await saveContent();
    }
    const ctaLayoutBtn = e.target.closest(".edit-ctalayout-picker button[data-cta-layout]");
    if (ctaLayoutBtn) {
      setPath(content, "ui.ctaLayout", ctaLayoutBtn.dataset.ctaLayout);
      applyCtaLayout();
      await saveContent();
    }
  });

  // Scrim sliders: live-update CSS on `input`, save on `change`
  document.addEventListener("input", (e) => {
    const inp = e.target.closest('input[type="range"][data-scrim]');
    if (!inp) return;
    const key = inp.dataset.scrim;
    const path = key === "hero" ? "ui.scrimHero" : "ui.scrimCases";
    setPath(content, path, parseInt(inp.value, 10));
    applyScrimSettings();
  });
  document.addEventListener("change", async (e) => {
    const inp = e.target.closest('input[type="range"][data-scrim]');
    if (!inp) return;
    await saveContent();
  });

  // ============================================================
  //  Case constructor (modal triggered from edit-bar)
  //  Lives entirely in this file so all three pages share it.
  //  Writes to content.customCases.<id>; getAllCases() in each
  //  page merges those into the rendered grid.
  // ============================================================
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));

  function injectCaseBuilderUI() {
    const bar = document.querySelector(".edit-bar");
    // Inject CTA layout picker (3 variants) right before the spacer
    if (bar && !bar.querySelector(".edit-ctalayout-picker")) {
      const spacer = bar.querySelector(".spacer");
      const wrap = document.createElement("span");
      wrap.className = "edit-ctalayout-picker";
      wrap.innerHTML = `
        <span class="label">Контакты:</span>
        <button data-cta-layout="strip"      title="A · полосой внизу (по-умолч.)">A</button>
        <button data-cta-layout="under-form" title="B · под формой (справа)">B</button>
        <button data-cta-layout="under-text" title="C · под описанием (слева)">C</button>
      `;
      if (spacer) bar.insertBefore(wrap, spacer);
      else bar.appendChild(wrap);
    }
    if (bar && !bar.querySelector("#edit-add-case")) {
      const spacer = bar.querySelector(".spacer");
      // "+ Кейс" — open the case constructor modal
      const btnAdd = document.createElement("button");
      btnAdd.id = "edit-add-case";
      btnAdd.type = "button";
      btnAdd.className = "ghost cb-trigger";
      btnAdd.textContent = "+ Кейс";
      if (spacer) bar.insertBefore(btnAdd, spacer);
      else bar.appendChild(btnAdd);
      // "Обновить превью" — clear cached Vimeo first-frame jpgs and re-fetch
      const btnRefresh = document.createElement("button");
      btnRefresh.id = "edit-refresh-thumbs";
      btnRefresh.type = "button";
      btnRefresh.className = "ghost cb-trigger";
      btnRefresh.textContent = "↻ Превью Vimeo";
      btnRefresh.title = "Перевыкачать первые кадры из Vimeo (если ты обновил постер в Vimeo)";
      if (spacer) bar.insertBefore(btnRefresh, spacer);
      else bar.appendChild(btnRefresh);
      // "Бренды: видны/скрыты" — toggles the .brands strip on the homepage
      const btnBrands = document.createElement("button");
      btnBrands.id = "edit-toggle-brands";
      btnBrands.type = "button";
      btnBrands.className = "ghost";
      btnBrands.textContent = "Бренды: видны";
      btnBrands.title = "Скрыть или показать блок «Работаем с» на главной";
      if (spacer) bar.insertBefore(btnBrands, spacer);
      else bar.appendChild(btnBrands);
    }
    if (document.getElementById("case-builder")) return;
    const m = document.createElement("div");
    m.id = "case-builder";
    m.className = "case-builder";
    m.hidden = true;
    m.innerHTML = `
      <div class="cb-backdrop" data-cb-close></div>
      <div class="cb-panel" role="dialog" aria-modal="true" aria-labelledby="cb-title">
        <header class="cb-head">
          <h2 id="cb-title">Кейсы — конструктор</h2>
          <button type="button" class="cb-x" data-cb-close aria-label="Закрыть">×</button>
        </header>
        <nav class="cb-tabs">
          <button type="button" class="cb-tab active" data-tab="list">Существующие</button>
          <button type="button" class="cb-tab" data-tab="form">+ Новый кейс</button>
        </nav>
        <section class="cb-view cb-view-list">
          <div class="cb-list"></div>
        </section>
        <form class="cb-view cb-view-form" hidden>
          <div class="cb-grid">
            <label class="cb-fld">
              <span>ID <em>(латиница, цифры, дефис)</em></span>
              <input name="id" pattern="[a-z0-9\\-]+" required placeholder="amnyamania">
            </label>
            <label class="cb-fld">
              <span>Бренд</span>
              <input name="brand" required placeholder="Пятёрочка">
            </label>
            <label class="cb-fld cb-fld-wide">
              <span>Заголовок</span>
              <input name="title" required placeholder="Амнямания 2 — детская кампания">
            </label>
            <label class="cb-fld cb-fld-wide">
              <span>Eyebrow <em>(мини-заголовок над тайтлом)</em></span>
              <input name="eyebrow" placeholder="CG-АНИМАЦИЯ · ПЯТЁРОЧКА">
            </label>
            <label class="cb-fld">
              <span>Категория</span>
              <select name="category">
                <option value="video">AI-видео</option>
                <option value="visual">Визуал & статика</option>
                <option value="installation">Инсталляции</option>
                <option value="tender">Тендеры</option>
                <option value="format">Форматы</option>
              </select>
            </label>
            <label class="cb-fld">
              <span>Hue shift (-180..360)</span>
              <input name="hueShift" type="number" value="0" min="-180" max="360">
            </label>
            <label class="cb-fld">
              <span>Клиент</span>
              <input name="client" placeholder="Пятёрочка">
            </label>
            <label class="cb-fld">
              <span>Год</span>
              <input name="year" placeholder="2025">
            </label>
            <label class="cb-fld">
              <span>Формат <em>(через запятую)</em></span>
              <input name="format" placeholder="CG-анимация, Рекламный ролик">
            </label>
            <label class="cb-fld">
              <span>Теги <em>(через запятую)</em></span>
              <input name="tags" placeholder="CG, ANIMATION, FAMILY">
            </label>
          </div>
          <label class="cb-fld cb-fld-block">
            <span>Lead <em>(короткий вводный абзац)</em></span>
            <textarea name="lead" rows="3"></textarea>
          </label>
          <label class="cb-fld cb-fld-block">
            <span>Описание <em>(параграфы — через пустую строку)</em></span>
            <textarea name="description" rows="8"></textarea>
          </label>
          <fieldset class="cb-fs">
            <legend>Стат-плитки</legend>
            <div class="cb-stats"></div>
            <button type="button" class="cb-mini cb-add-stat">+ Стат</button>
          </fieldset>
          <fieldset class="cb-fs">
            <legend>Команда</legend>
            <div class="cb-team"></div>
            <button type="button" class="cb-mini cb-add-team">+ Группа</button>
          </fieldset>
          <input type="hidden" name="editingId">
          <footer class="cb-foot">
            <button type="button" class="cb-mini cb-cancel" data-cb-close>Отмена</button>
            <button type="submit" class="cb-primary cb-save">Сохранить кейс</button>
          </footer>
        </form>
      </div>`;
    document.body.appendChild(m);
  }

  function cbSwitchTab(name) {
    document.querySelectorAll(".cb-tab").forEach(b => {
      b.classList.toggle("active", b.dataset.tab === name);
    });
    const list = document.querySelector(".cb-view-list");
    const form = document.querySelector(".cb-view-form");
    if (list) list.hidden = name !== "list";
    if (form) form.hidden = name !== "form";
  }

  function cbRenderList() {
    const root = document.querySelector(".cb-list");
    if (!root) return;
    const custom = (content && content.customCases) || {};
    const ids = Object.keys(custom);
    if (!ids.length) {
      root.innerHTML = `<p class="cb-empty">Пока ни одного кастомного кейса. Жми «+ Новый кейс».</p>`;
      return;
    }
    root.innerHTML = ids.map(id => {
      const cc = custom[id] || {};
      return `
        <div class="cb-item" data-id="${escapeHtml(id)}">
          <div class="cb-item-meta">
            <div class="cb-item-title">${escapeHtml(cc.title || id)}</div>
            <div class="cb-item-sub">${escapeHtml(cc.brand || "—")} · ${escapeHtml(cc.eyebrow || "—")}</div>
          </div>
          <div class="cb-item-actions">
            <button type="button" class="cb-mini" data-cb-edit="${escapeHtml(id)}">Править</button>
            <button type="button" class="cb-mini cb-danger" data-cb-delete="${escapeHtml(id)}">Удалить</button>
          </div>
        </div>`;
    }).join("");
  }

  // form.NAME is unreliable: `form.id` collides with HTMLElement.id (string),
  // and `form.description` is undefined in some engines. Use form.elements
  // for guaranteed named-input access.
  function fEl(form, name) { return form.elements.namedItem(name); }
  function fSet(form, name, value) { const el = fEl(form, name); if (el) el.value = value; }
  function fVal(form, name) { const el = fEl(form, name); return el ? el.value : ""; }

  function cbClearForm() {
    const form = document.querySelector(".cb-view-form");
    if (!form) return;
    form.reset();
    fSet(form, "editingId", "");
    const idEl = fEl(form, "id"); if (idEl) idEl.readOnly = false;
    fSet(form, "hueShift", "0");
    fSet(form, "category", "video");
    const statsRoot = document.querySelector(".cb-stats");
    const teamRoot = document.querySelector(".cb-team");
    if (statsRoot) statsRoot.innerHTML = "";
    if (teamRoot) teamRoot.innerHTML = "";
    cbAddStat();
    cbAddTeam();
  }

  function cbFillForm(id) {
    const custom = (content && content.customCases) || {};
    const cc = custom[id] || {};
    const d = cc.details || {};
    const form = document.querySelector(".cb-view-form");
    if (!form) return;
    cbClearForm();
    fSet(form, "id", id);
    const idEl = fEl(form, "id"); if (idEl) idEl.readOnly = true;
    fSet(form, "brand", cc.brand || "");
    fSet(form, "title", cc.title || "");
    fSet(form, "eyebrow", cc.eyebrow || "");
    fSet(form, "category", cc.category || "video");
    fSet(form, "hueShift", typeof cc.hueShift === "number" ? String(cc.hueShift) : "0");
    fSet(form, "client", d.client || "");
    fSet(form, "year", d.year || "");
    fSet(form, "format", (d.format || []).join(", "));
    fSet(form, "tags", (d.tags || []).join(", "));
    fSet(form, "lead", d.lead || "");
    fSet(form, "description", (d.description || []).join("\n\n"));
    fSet(form, "editingId", id);
    const statsRoot = document.querySelector(".cb-stats");
    const teamRoot = document.querySelector(".cb-team");
    if (statsRoot) statsRoot.innerHTML = "";
    if (teamRoot) teamRoot.innerHTML = "";
    (d.stats && d.stats.length ? d.stats : [{}]).forEach(s => cbAddStat(s.n || "", s.l || ""));
    (d.team && d.team.length ? d.team : [{}]).forEach(t => cbAddTeam(t.group || "", (t.lines || []).join("\n")));
  }

  function cbAddStat(n = "", l = "") {
    const root = document.querySelector(".cb-stats");
    if (!root) return;
    const row = document.createElement("div");
    row.className = "cb-row cb-row-stat";
    row.innerHTML = `
      <input data-stat="n" value="${escapeHtml(n)}" placeholder="2">
      <input data-stat="l" value="${escapeHtml(l)}" placeholder="суток на ролик">
      <button type="button" class="cb-mini cb-row-del" aria-label="Удалить">×</button>`;
    root.appendChild(row);
  }
  function cbAddTeam(group = "", lines = "") {
    const root = document.querySelector(".cb-team");
    if (!root) return;
    const row = document.createElement("div");
    row.className = "cb-row cb-row-team";
    row.innerHTML = `
      <input data-team="group" value="${escapeHtml(group)}" placeholder="ADEPT">
      <textarea data-team="lines" rows="3" placeholder="Креативный директор — Илья К.&#10;AI-генерации — Алексей О.">${escapeHtml(lines)}</textarea>
      <button type="button" class="cb-mini cb-row-del" aria-label="Удалить">×</button>`;
    root.appendChild(row);
  }

  function openBuilder() {
    if (!password) return;
    injectCaseBuilderUI();
    const m = document.getElementById("case-builder");
    if (!m) return;
    m.hidden = false;
    document.body.classList.add("cb-open");
    cbClearForm();
    cbSwitchTab("list");
    cbRenderList();
  }
  function closeBuilder() {
    const m = document.getElementById("case-builder");
    if (!m) return;
    m.hidden = true;
    document.body.classList.remove("cb-open");
  }

  async function cbSaveCaseFromForm(form) {
    if (!password) return;
    const idRaw = (fVal(form, "id") || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
    if (!idRaw) { alert("Укажи ID (латиница / цифры / дефис)"); return; }
    const stats = Array.from(form.querySelectorAll(".cb-row-stat")).map(r => ({
      n: r.querySelector('[data-stat="n"]').value.trim(),
      l: r.querySelector('[data-stat="l"]').value.trim(),
    })).filter(s => s.n || s.l);
    const team = Array.from(form.querySelectorAll(".cb-row-team")).map(r => ({
      group: r.querySelector('[data-team="group"]').value.trim(),
      lines: r.querySelector('[data-team="lines"]').value.split(/\n+/).map(l => l.trim()).filter(Boolean),
    })).filter(t => t.group || t.lines.length);
    const brand = fVal(form, "brand").trim();
    const cc = {
      eyebrow: fVal(form, "eyebrow").trim(),
      title: fVal(form, "title").trim(),
      brand: brand,
      category: fVal(form, "category") || "video",
      hueShift: parseInt(fVal(form, "hueShift"), 10) || 0,
      details: {
        client: fVal(form, "client").trim() || brand,
        year: fVal(form, "year").trim() || "2025",
        format: fVal(form, "format").split(",").map(s => s.trim()).filter(Boolean),
        tags: fVal(form, "tags").split(",").map(s => s.trim()).filter(Boolean),
        lead: fVal(form, "lead").trim(),
        description: fVal(form, "description").split(/\n\s*\n/).map(s => s.trim()).filter(Boolean),
        stats: stats,
        gallery: [{ img: "" }, { img: "" }, { img: "" }],
        team: team,
      },
    };
    if (!content.customCases) content.customCases = {};
    const wasNew = !content.customCases[idRaw];
    content.customCases[idRaw] = Object.assign(content.customCases[idRaw] || {}, cc);
    if (wasNew) {
      if (!content.ui) content.ui = {};
      if (!Array.isArray(content.ui.order)) content.ui.order = [];
      if (!content.ui.order.includes(idRaw)) content.ui.order.push(idRaw);
    }
    const ok = await saveContent();
    if (!ok) return;
    cbRenderList();
    cbSwitchTab("list");
    if (typeof window.adeptRenderCases === "function") window.adeptRenderCases();
    // case.html listens to this event to fully re-render
    window.dispatchEvent(new Event("adept-content-loaded"));
  }

  async function cbDeleteCase(id) {
    if (!confirm(`Удалить кейс «${id}»? Уберём его из content.json (картинки в /uploads останутся).`)) return;
    if (content.customCases) delete content.customCases[id];
    if (content.cases) delete content.cases[id];
    if (content.details) delete content.details[id];
    if (content.ui && Array.isArray(content.ui.order)) {
      content.ui.order = content.ui.order.filter(x => x !== id);
    }
    await saveContent();
    cbRenderList();
    if (typeof window.adeptRenderCases === "function") window.adeptRenderCases();
    window.dispatchEvent(new Event("adept-content-loaded"));
  }

  async function refreshVimeoThumbs() {
    if (!password) return;
    if (!confirm("Перекачать первые кадры из Vimeo для всех роликов? Это удалит кеш на сервере и заново подтянет постеры (может занять 5–15 секунд).")) return;
    showSaving(true);
    try {
      const r = await fetch("/api/refresh-thumbs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password })
      });
      if (!r.ok) {
        if (r.status === 401) { password = ""; sessionStorage.removeItem("adept-auth"); }
        showSaving(false);
        alert("Не удалось обновить превью");
        return;
      }
      const j = await r.json();
      showSaving(false, `обновлено: ${j.refreshed || 0}`);
      // Pull fresh content + force re-render of pic backgrounds
      await fetchContent();
      // Bust the browser-side image cache so the new jpg shows up immediately
      document.querySelectorAll("[data-edit-img]").forEach(el => {
        if (el.style.backgroundImage && el.style.backgroundImage.includes("/uploads/vimeo-")) {
          const bust = "?t=" + Date.now();
          el.style.backgroundImage = el.style.backgroundImage.replace(/'\)/, bust + "')");
        }
      });
      if (typeof window.adeptRenderCases === "function") window.adeptRenderCases();
    } catch (e) {
      console.error(e);
      showSaving(false);
      alert("Сеть отвалилась — попробуй ещё раз");
    }
  }

  // ---- inline tag editor (case detail pages) ----
  async function editCaseTags(caseId) {
    if (!password) return;
    const cur = (
      getPath(content, `details.${caseId}.tags`) ||
      getPath(content, `customCases.${caseId}.details.tags`) ||
      []
    ).filter(t => t != null && t !== "");
    const raw = prompt(
      "Теги через запятую (например: AI VIDEO, BRAND, TENDER).\nПусто = убрать все теги.",
      cur.join(", ")
    );
    if (raw === null) return; // cancelled
    const tags = raw.split(",").map(s => s.trim()).filter(Boolean);
    // Write to both possible homes so it works for hardcoded AND custom cases
    if (getPath(content, `customCases.${caseId}`)) {
      setPath(content, `customCases.${caseId}.details.tags`, tags);
    }
    setPath(content, `details.${caseId}.tags`, tags);
    const ok = await saveContent();
    if (!ok) return;
    window.dispatchEvent(new Event("adept-content-loaded"));
  }

  // Wire builder events (delegated)
  document.addEventListener("click", async e => {
    if (e.target.closest("#edit-toggle-brands")) {
      e.preventDefault();
      const cur = !!getPath(content, "ui.brandsHidden");
      setPath(content, "ui.brandsHidden", !cur);
      applyBrandsVisibility();
      await saveContent();
      return;
    }
    if (e.target.closest("#edit-add-case")) { e.preventDefault(); openBuilder(); return; }
    if (e.target.closest("#edit-refresh-thumbs")) { e.preventDefault(); await refreshVimeoThumbs(); return; }
    const tagsBtn = e.target.closest(".cd-tags-edit[data-edit-tags]");
    if (tagsBtn) { e.preventDefault(); await editCaseTags(tagsBtn.dataset.editTags); return; }
    if (e.target.closest("[data-cb-close]")) { e.preventDefault(); closeBuilder(); return; }
    const tab = e.target.closest(".cb-tab");
    if (tab) { e.preventDefault(); cbSwitchTab(tab.dataset.tab); return; }
    if (e.target.closest(".cb-add-stat")) { e.preventDefault(); cbAddStat(); return; }
    if (e.target.closest(".cb-add-team")) { e.preventDefault(); cbAddTeam(); return; }
    const delBtn = e.target.closest(".cb-row-del");
    if (delBtn) { e.preventDefault(); delBtn.closest(".cb-row").remove(); return; }
    const editBtn = e.target.closest("[data-cb-edit]");
    if (editBtn) { e.preventDefault(); cbFillForm(editBtn.dataset.cbEdit); cbSwitchTab("form"); return; }
    const delCaseBtn = e.target.closest("[data-cb-delete]");
    if (delCaseBtn) { e.preventDefault(); await cbDeleteCase(delCaseBtn.dataset.cbDelete); return; }
  });
  document.addEventListener("submit", e => {
    const form = e.target.closest(".cb-view-form");
    if (!form) return;
    e.preventDefault();
    cbSaveCaseFromForm(form);
  });
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && document.body.classList.contains("cb-open")) {
      const tgt = e.target;
      // don't close while user is editing a field — only when focus is outside
      if (tgt && (tgt.matches("input,textarea,select"))) return;
      closeBuilder();
    }
  });

  // ---- public API for dynamic pages (case.html re-renders on hashchange) ----
  window.AdeptEdit = {
    apply: applyOverrides,
    set: (p, v) => setPath(content, p, v),
    save: () => saveContent(),
    content: () => content,
    refetch: fetchContent,
    openCaseBuilder: openBuilder,
  };

  // ---- bootstrap ----
  function bootstrap() {
    // Inject the case-builder button + modal markup so they're available
    // the moment edit mode is toggled on (the bar itself is hidden until
    // body.edit-mode, but the button needs to live inside it).
    injectCaseBuilderUI();
    fetchContent();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
