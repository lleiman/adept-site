// ============================================================
//  ADEPT site — static server + edit API
//
//  Endpoints:
//    GET  /              → index.html
//    GET  /case          → case.html
//    GET  /portfolio     → portfolio.html
//    GET  /api/content   → current overrides (from ./content.json)
//    POST /api/content   → save overrides (requires admin password)
//    POST /api/upload    → save a base64 image to ./uploads/<name>, return url
//    Static: any other path under project root
//
//  Persistence: edits live in $DATA_DIR (defaults to ./ for local dev).
//  On Railway set DATA_DIR=/data and mount a Volume at /data — then
//  content.json and uploads/ survive every redeploy.
// ============================================================

const express = require("express");
const fs = require("fs");
const path = require("path");
const cheerio = require("cheerio");
const locale = require("./localization");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "ADEPT";
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || ROOT;
const CONTENT_FILE = path.join(DATA_DIR, "content.json");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Seed a fresh volume from the files shipped with the deploy. Without this a
// newly mounted Volume starts empty, readContent() falls back to {} and the
// site renders with no content at all. Only fills in what is missing, so live
// edits on an already-seeded volume are never overwritten.
function seedDataDir() {
  if (DATA_DIR === ROOT) return;
  if (!fs.existsSync(CONTENT_FILE) && fs.existsSync(path.join(ROOT, "content.json"))) {
    fs.copyFileSync(path.join(ROOT, "content.json"), CONTENT_FILE);
    console.log("ADEPT seed: content.json → volume");
  }
  const shipped = path.join(ROOT, "uploads");
  if (!fs.existsSync(shipped)) return;
  let copied = 0;
  for (const name of fs.readdirSync(shipped)) {
    if (name.startsWith(".")) continue;
    const to = path.join(UPLOADS_DIR, name);
    if (fs.existsSync(to)) continue;
    fs.copyFileSync(path.join(shipped, name), to);
    copied++;
  }
  if (copied) console.log(`ADEPT seed: ${copied} uploads → volume`);
}
seedDataDir();

console.log(`ADEPT data dir: ${DATA_DIR}`);

app.use(express.json({ limit: "15mb" }));

// ---- server-side render helpers ----
function vimeoBackgroundSrc(vimeo) {
  if (!vimeo || !vimeo.id) return null;
  const h = vimeo.hash ? `h=${encodeURIComponent(vimeo.hash)}&` : "";
  return `https://player.vimeo.com/video/${vimeo.id}?${h}background=1&autoplay=1&loop=1&muted=1&autopause=0`;
}
// Rich text: escape everything, then restore allowlisted formatting tags
// (bold/italic/underline). Safe to inject as HTML — anything else stays escaped.
function escapeHtmlServer(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
}
function renderRich(s) {
  return escapeHtmlServer(s).replace(/&lt;(\/?)(b|i|u|strong|em)&gt;/gi, "<$1$2>");
}
// dotted-path getter, matches edit-mode.js's getPath()
function getPath(obj, dotted) {
  if (!obj || typeof obj !== "object" || typeof dotted !== "string") return undefined;
  const parts = dotted.split(".");
  let o = obj;
  for (const p of parts) {
    if (!o || typeof o !== "object") return undefined;
    o = o[p];
  }
  return o;
}
function applyServerTemplates(html, content) {
  const ui = (content && content.ui) || {};
  const attrs = [];
  if (ui.navFont && ui.navFont !== "unbounded-caps") attrs.push(`data-nav-font="${ui.navFont}"`);
  if (ui.brandStyle && ui.brandStyle !== "tag-lime") attrs.push(`data-brand-style="${ui.brandStyle}"`);
  if (ui.ctaStyle && ui.ctaStyle !== "center") attrs.push(`data-cta-style="${ui.ctaStyle}"`);
  if (ui.ctaLayout && ui.ctaLayout !== "strip") attrs.push(`data-cta-layout="${ui.ctaLayout}"`);
  if (ui.brandsHidden) attrs.push(`data-brands-hidden="1"`);
  if (ui.logoStyle && ui.logoStyle !== "lime-text") attrs.push(`data-logo="${ui.logoStyle}"`);
  if (attrs.length) {
    html = html.replace(/<body(\s|>)/, `<body ${attrs.join(" ")}$1`);
  }
  // CSS variables for scrim opacity — injected before </head> for first paint
  const cssVars = [];
  if (typeof ui.scrimHero  === "number") cssVars.push(`--scrim-hero: ${ui.scrimHero / 100}`);
  if (typeof ui.scrimCases === "number") cssVars.push(`--scrim-cases: ${ui.scrimCases / 100}`);
  if (cssVars.length) {
    html = html.replace(
      /<\/head>/,
      `<style>:root { ${cssVars.join("; ")}; }</style></head>`
    );
  }
  // Inline content.json as window.__ADEPT_CONTENT__ before any script runs.
  // This lets getAllCases() / renderGrid() / renderCases() see the real data
  // on their VERY FIRST sync run — no «black cards for 1s while we fetch».
  if (content && Object.keys(content).length) {
    const safe = JSON.stringify(content).replace(/</g, "\\u003c");
    html = html.replace(
      /<\/head>/,
      `<script>window.__ADEPT_CONTENT__=${safe};</script></head>`
    );
  }
  // SSR text + href overrides — eliminates the «old → new» flash that
  // happened when the client fetched /api/content and swapped text after
  // first paint. Now the browser receives the final copy directly.
  if (content && Object.keys(content).length) {
    try {
      const $ = cheerio.load(html, { decodeEntities: false });
      $("[data-edit]").each((_, el) => {
        const $el = $(el);
        const v = getPath(content, $el.attr("data-edit"));
        if (typeof v === "string") $el.html(renderRich(v));
      });
      $("[data-edit-href]").each((_, el) => {
        const $el = $(el);
        const v = getPath(content, $el.attr("data-edit-href"));
        if (typeof v === "string" && v) $el.attr("href", v);
      });
      html = $.html();
    } catch (e) {
      console.warn("SSR overrides failed:", e.message);
    }
  }
  return html;
}
function serveHtml(filename) {
  return (req, res) => {
    fs.readFile(path.join(ROOT, filename), "utf8", (err, html) => {
      if (err) return res.status(500).send("read failed");
      const raw = readContent();
      if (req.params.id && !locale.ids(raw).includes(req.params.id)) return res.status(404).send("Project not found");
      const content = locale.enRequest(req) ? locale.contentEn(raw) : raw;
      // Hero video injection on index.html only
      if (filename === "index.html" || filename === "index-old.html") {
        const hero = (content && content.hero) || {};
        const heroVimeo = hero.vimeo;
        // Still frame under the video: author's own picture first, then the
        // modal poster, then the cached Vimeo thumbnail. It shows on first
        // paint instead of black while the video buffers.
        const still = hero.img || hero.videoPoster || (heroVimeo && heroVimeo.thumb);
        const poster = still
          ? `style="background-image:url('${still}');background-size:cover;background-position:center"`
          : `style="background:none"`;
        // Our own file wins over Vimeo. `bgVideo` is a separate, lighter cut:
        // the background autoplays for every visitor, so the full-quality reel
        // (hero.video, opened by a click) must not be what loads here.
        const bg = hero.bgVideo || hero.video;
        let embed = "";
        if (bg) {
          embed = `<video class="adept-video" src="${bg}" autoplay muted loop playsinline preload="auto"${still ? ` poster="${still}"` : ""}></video>`;
        } else {
          const src = vimeoBackgroundSrc(heroVimeo);
          if (src) embed = `<iframe class="adept-video" src="${src}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
        }
        if (embed) {
          html = html.replace(
            /<div class="pic" data-edit-img="hero" data-video-mode="background"[^>]*><\/div>/,
            `<div class="pic" data-edit-img="hero" data-video-mode="background" ${poster}>${embed}</div>`
          );
        }
      }
      html = applyServerTemplates(html, content);
      try { html = locale.transform(html, filename, req, raw); }
      catch (e) { console.error("Localized page render failed:", e.message); return res.status(500).send("Page render failed"); }
      res.set("Content-Language", locale.enRequest(req) ? "en" : "ru");
      res.set("Cache-Control", "no-store");
      res.set("Content-Type", "text/html; charset=utf-8");
      res.send(html);
    });
  };
}

app.use(locale.languageMiddleware);
app.get("/", locale.rootLocale, serveHtml("index.html"));
app.get("/index.html", (req,res)=>res.redirect(301,"/"));
app.get(["/en","/en/"], serveHtml("index.html"));
app.get("/en/index.html", (req,res)=>res.redirect(301,"/en/"));
app.get(["/case","/case.html","/en/case","/en/case.html"], serveHtml("case.html"));
app.get(["/case/:id","/en/case/:id"], serveHtml("case.html"));
app.get(["/portfolio","/portfolio.html","/en/portfolio","/en/portfolio.html"], serveHtml("portfolio.html"));
app.get("/en/api/content", (req,res)=>{res.set("Cache-Control","no-store");res.json(locale.contentEn(readContent()));});
app.get("/robots.txt", (req,res)=>res.type("text/plain").send("User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /en/api/\nDisallow: /old\nDisallow: /leads\nSitemap: "+locale.SITE+"/sitemap.xml\n"));
app.get("/sitemap.xml", (req,res)=>res.type("application/xml").send(locale.sitemap(readContent())));

// ---- закрытое превью новой главной ----
// Пускает только по паролю админки (HTTP Basic, логин любой), не индексируется.
// Прямой путь к файлу закрыт, иначе static отдал бы его без пароля.
function previewAuth(req, res, next) {
  const h = req.headers.authorization || "";
  const pw = h.startsWith("Basic ")
    ? Buffer.from(h.slice(6), "base64").toString("utf8").split(":").slice(1).join(":")
    : "";
  res.set("X-Robots-Tag", "noindex, nofollow");
  if (pw === ADMIN_PASSWORD) return next();
  res.set("WWW-Authenticate", 'Basic realm="ADEPT preview", charset="UTF-8"');
  res.status(401).send("Нужен пароль");
}
// Превью стало главной 01.12.2026. Старая главная — под паролем на /old (для отката).
app.get("/preview", (req, res) => res.redirect(301, "/"));
app.get("/old", previewAuth, serveHtml("index-old.html"));
app.get(["/preview.html", "/index-old.html"], (req, res) => res.status(404).send("Not Found"));

// ---- content API ----
function readContent() {
  try { return JSON.parse(fs.readFileSync(CONTENT_FILE, "utf8")); }
  catch { return {}; }
}
function writeContent(data) {
  fs.writeFileSync(CONTENT_FILE, JSON.stringify(data, null, 2));
}

app.get("/api/content", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(readContent());
});

// ---- Vimeo poster cache ----
// For any vimeo entry without a `thumb` field, fetch the first-frame
// preview via Vimeo's oEmbed API, download it to /uploads/, and store
// the local URL so it survives forever in the data volume.
async function ensureVimeoThumb(vimeo) {
  if (!vimeo || typeof vimeo !== "object" || !vimeo.id || vimeo.thumb) return;
  try {
    const inputUrl = vimeo.hash
      ? `https://vimeo.com/${vimeo.id}/${vimeo.hash}`
      : `https://vimeo.com/${vimeo.id}`;
    const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(inputUrl)}&width=1920`;
    const oembedRes = await fetch(oembedUrl, { headers: { "User-Agent": "adept-site" } });
    if (!oembedRes.ok) { console.warn("oEmbed", oembedRes.status, vimeo.id); return; }
    const meta = await oembedRes.json();
    const thumbUrl = meta && meta.thumbnail_url;
    if (!thumbUrl) return;

    const imgRes = await fetch(thumbUrl);
    if (!imgRes.ok) return;
    const buf = Buffer.from(await imgRes.arrayBuffer());
    const extMatch = thumbUrl.match(/\.(jpe?g|png|webp)(?:\?|$)/i);
    const ext = (extMatch ? extMatch[1] : "jpg").toLowerCase().replace("jpeg", "jpg");
    const filename = `vimeo-${vimeo.id}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf);
    vimeo.thumb = `/uploads/${filename}`;
    console.log(`Cached vimeo thumb ${vimeo.id} -> ${vimeo.thumb} (${buf.length} bytes)`);
  } catch (e) {
    console.warn("ensureVimeoThumb error:", e.message, e.cause && e.cause.message);
  }
}

// Walk the content tree and fill in `.thumb` for every vimeo entry
async function ensureAllVimeoThumbs(content) {
  if (!content || typeof content !== "object") return;
  await ensureVimeoThumb(content.hero && content.hero.vimeo);
  const cases = content.cases || {};
  for (const id of Object.keys(cases)) {
    await ensureVimeoThumb(cases[id] && cases[id].vimeo);
  }
  const details = content.details || {};
  for (const id of Object.keys(details)) {
    const gallery = (details[id] && details[id].gallery) || [];
    for (let i = 0; i < gallery.length; i++) {
      await ensureVimeoThumb(gallery[i] && gallery[i].vimeo);
    }
  }
}

app.post("/api/content", async (req, res) => {
  const { password, content } = req.body || {};
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: "auth" });
  if (typeof content !== "object" || content === null) return res.status(400).json({ error: "bad payload" });
  try {
    await ensureAllVimeoThumbs(content);
    writeContent(content);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "write failed" }); }
});

// ---- refresh Vimeo thumbs (deletes cached jpgs + re-fetches via oEmbed) ----
// Vimeo lets editors swap a clip's preview frame at any time. Our cache lives
// forever on the volume, so without this endpoint the site keeps serving the
// first thumbnail forever. Admin → "Обновить превью" → this fires.
function collectVimeoEntries(content) {
  const out = [];
  if (content && typeof content === "object") {
    if (content.hero && content.hero.vimeo) out.push(content.hero.vimeo);
    for (const id of Object.keys(content.cases || {})) {
      const v = content.cases[id] && content.cases[id].vimeo;
      if (v) out.push(v);
    }
    for (const id of Object.keys(content.details || {})) {
      const gallery = (content.details[id] && content.details[id].gallery) || [];
      for (const item of gallery) if (item && item.vimeo) out.push(item.vimeo);
    }
    for (const id of Object.keys(content.customCases || {})) {
      const cc = content.customCases[id] || {};
      if (cc.vimeo) out.push(cc.vimeo);
      const gallery = (cc.details && cc.details.gallery) || [];
      for (const item of gallery) if (item && item.vimeo) out.push(item.vimeo);
    }
  }
  return out;
}

app.post("/api/refresh-thumbs", async (req, res) => {
  const { password } = req.body || {};
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: "auth" });
  try {
    const content = readContent();
    const entries = collectVimeoEntries(content);
    let cleared = 0;
    for (const v of entries) {
      if (!v || !v.id) continue;
      for (const ext of ["jpg", "png", "webp"]) {
        const p = path.join(UPLOADS_DIR, `vimeo-${v.id}.${ext}`);
        try { if (fs.existsSync(p)) { fs.unlinkSync(p); cleared++; } } catch (_) {}
      }
      delete v.thumb;
    }
    await ensureAllVimeoThumbs(content);
    writeContent(content);
    res.json({ ok: true, refreshed: entries.length, filesCleared: cleared });
  } catch (e) {
    console.error("refresh-thumbs error:", e);
    res.status(500).json({ error: "refresh failed" });
  }
});

// ---- image upload (base64 → file in /uploads) ----
app.post("/api/upload", (req, res) => {
  const { password, dataUrl } = req.body || {};
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: "auth" });
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
    return res.status(400).json({ error: "bad image" });
  }
  const m = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: "bad image format" });
  const ext = m[1].toLowerCase().replace("jpeg", "jpg");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 8 * 1024 * 1024) return res.status(413).json({ error: "too big" });
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  try {
    fs.writeFileSync(path.join(UPLOADS_DIR, name), buf);
    res.json({ url: `/uploads/${name}` });
  } catch (e) { console.error(e); res.status(500).json({ error: "write failed" }); }
});

// ---- заявки с формы ----
// Каждая заявка дописывается строкой в DATA_DIR/leads.jsonl (на томе, переживает
// деплои). Если заданы TG_BOT_TOKEN и TG_CHAT_ID — дублируется в Telegram.
// Список заявок: /leads под паролем админки.
const LEADS_FILE = path.join(DATA_DIR, "leads.jsonl");
const leadHits = new Map();
app.post("/api/lead", async (req, res) => {
  const b = req.body || {};
  const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const lead = { at: new Date().toISOString(), name: clip(b.name, 200), contact: clip(b.contact, 200), page: clip(b.page, 200) };
  if (b.website) return res.json({ ok: true });            // honeypot: боты заполняют скрытое поле
  if (!lead.name && !lead.contact) return res.status(400).json({ error: "empty" });
  const ip = req.headers["x-forwarded-for"] || req.ip || "";
  const now = Date.now(), last = leadHits.get(ip) || [];
  const recent = last.filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= 5) return res.status(429).json({ error: "rate" });
  leadHits.set(ip, [...recent, now]);
  try { fs.appendFileSync(LEADS_FILE, JSON.stringify(lead) + "\n"); }
  catch (e) { console.error("lead save failed:", e.message); return res.status(500).json({ error: "save" }); }
  console.log("ADEPT lead:", JSON.stringify(lead));
  const tok = process.env.TG_BOT_TOKEN, chat = process.env.TG_CHAT_ID;
  if (tok && chat) {
    const text = `Заявка с сайта\nИмя / бренд: ${lead.name || "—"}\nКонтакт: ${lead.contact || "—"}\nСтраница: ${lead.page || "/"}`;
    fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text })
    }).catch(e => console.error("lead tg failed:", e.message));
  }
  res.json({ ok: true });
});
app.get("/leads", previewAuth, (req, res) => {
  let rows = [];
  try { rows = fs.readFileSync(LEADS_FILE, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)).reverse(); } catch {}
  const esc = v => String(v || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  res.set("Cache-Control", "no-store");
  res.send(`<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Заявки — ADEPT</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:40px;color:#0b0b08}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:10px 12px;text-align:left;vertical-align:top}th{font-size:12px;text-transform:uppercase;letter-spacing:.1em;color:#6e6a59}</style>
<h1>Заявки с сайта (${rows.length})</h1><table><tr><th>Когда (UTC)</th><th>Имя / бренд</th><th>Контакт</th><th>Страница</th></tr>
${rows.map(r => `<tr><td>${esc(r.at.replace("T", " ").slice(0, 16))}</td><td>${esc(r.name)}</td><td>${esc(r.contact)}</td><td>${esc(r.page)}</td></tr>`).join("")}</table>`);
});

// ---- password sanity check (no leak) ----
app.post("/api/check", (req, res) => {
  const { password } = req.body || {};
  res.json({ ok: password === ADMIN_PASSWORD });
});

// ---- uploaded images live in the data dir (so they survive redeploys) ----
app.use("/uploads", express.static(UPLOADS_DIR, { maxAge: "1d" }));

// Do not expose backend source, locale dictionaries, lead files, or configuration via static root.
app.use((req,res,next)=>{ if (/^\/(?:server\.js|localization\.js|locale-en(?:-production-home)?\.json|case-defaults\.json|content\.json|leads\.(?:json|jsonl|txt)|package(?:-lock)?\.json|Dockerfile|README\.md|PRODUCTION\.md|tools(?:\/|$)|\.git(?:\/|$))/i.test(req.path)) return res.status(404).send("Not Found"); next(); });
// ---- static files (must be after /api and /uploads routes) ----
app.use(express.static(ROOT, {
  extensions: ["html"],
  setHeaders: (res, filePath) => {
    // Force browsers to revalidate JS/CSS on every load — keeps Safari
    // from serving a stale stylesheet after we deploy a fix.
    if (/\.(css|js)$/i.test(filePath)) {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    }
  },
}));

// ---- 404 fallback ----
app.use((req, res) => res.status(404).send("Not Found"));

app.listen(PORT, () => console.log(`ADEPT listening on ${PORT}`));
