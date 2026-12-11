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


const locale = require("./locale-en.json");
const SITE = "https://adept.vision";
const BASE_IDS = ["dragon","vk","sberzvuk","tutu","garret","diksi","rosatom","bankusa","gigachat","sberkosmos","spa","kurs","music","asmr","fashion","avatars","miratorg","vtb","tbankkhl"];
const isEn = req => /^\/en(?:\/|$)/.test(req.path);
const publicIds = c => [...new Set([...BASE_IDS,...Object.keys(c.customCases || {})])].filter(id => /^[a-z0-9-]+$/.test(id) && !(c.ui?.hiddenCases || []).includes(id));
const translate = value => typeof value === "string" ? (locale.ui[value.trim()] || value) : value;
function localContent(raw) {
  const c = JSON.parse(JSON.stringify(raw));
  function walk(o) { if (!o || typeof o !== "object") return; for (const k of Object.keys(o)) { if (typeof o[k] === "string") o[k] = translate(o[k]); else walk(o[k]); } }
  walk(c);
  c.cases ||= {}; c.details ||= {};
  for (const [id,a] of Object.entries(locale.cases)) {
    const [title,brand,eyebrow,lead,desc,stats] = a;
    c.cases[id] = {...c.cases[id],title,brand,eyebrow};
    const d = c.details[id] ||= {};
    d.client = brand; d.lead = lead; d.description = desc.split("\n");
    const labels=stats.split("|");
    const oldStats = d.stats || c.customCases?.[id]?.details?.stats || [];
    d.stats = labels.map((l,i)=>({...(oldStats[i]||{}),l,...(oldStats[i]?.n!=null?{n:translate(oldStats[i].n)}:{})}));
    if (id==="tutu" && d.stats[1]) d.stats[1].n="Photoshop";
    if (c.customCases?.[id]) {
      const cc=c.customCases[id]; Object.assign(cc,{title,brand,eyebrow});
      if(cc.details) Object.assign(cc.details,{client:brand,lead,description:d.description});
    }
  }
  return c;
}
function pageMeta(filename, id, en, c) {
  const a=locale.cases[id], ov=c.cases?.[id] || c.customCases?.[id] || {}, d=c.details?.[id] || c.customCases?.[id]?.details || {};
  let title,description;
  if(filename==="case.html" && id){
    title=(en ? a?.[0] : null) || ov.title || a?.[0] || id;
    description=(en ? a?.[3] : null) || d.lead || (en ? "AI and CGI production case study by ADEPT." : "Кейс студии AI и CGI-продакшна ADEPT.");
    title += " | ADEPT";
  } else if(filename==="portfolio.html"){
    title=en?"AI Video & CGI Portfolio | ADEPT":"Портфолио AI и CGI-продакшна | ADEPT";
    description=en?"Explore ADEPT’s AI films, advertising, VFX, motion design and immersive screen content.":"Кейсы ADEPT: AI-видео, реклама, VFX, моушн-дизайн и контент для экранов.";
  } else {
    title=en?"ADEPT | AI Video Production & CGI Studio":"ADEPT | Студия AI-видео и CGI-продакшна";
    description=en?"Creative AI video production, CGI, VFX, commercials and immersive screen content for brands.":"AI-видео, CGI, VFX и рекламный продакшн для брендов. Визуальные концепции и контент для экранов.";
  }
  return {title,description:String(description).replace(/<[^>]*>/g,"").slice(0,280)};
}
function localPage(html, filename, req, raw) {
  const en=isEn(req), id=req.params.id, suffix=filename==="portfolio.html"?"/portfolio":filename==="case.html"&&id?"/case/"+id:"/";
  const prefix=en?"/en":"", url=SITE+prefix+suffix;
  const $=cheerio.load(html);
  $("html").attr("lang",en?"en":"ru");
  const meta=pageMeta(filename,id,en,raw);
  $("title").text(meta.title);
  function setMeta(key,value,attr="name"){const q=$("meta["+attr+'="'+key+'"]'); if(q.length)q.attr("content",value);else $("<meta>").attr(attr,key).attr("content",value).appendTo("head");}
  setMeta("description",meta.description);setMeta("og:title",meta.title,"property");setMeta("og:description",meta.description,"property");setMeta("og:url",url,"property");setMeta("og:locale",en?"en_US":"ru_RU","property");setMeta("og:locale:alternate",en?"ru_RU":"en_US","property");setMeta("twitter:title",meta.title);setMeta("twitter:description",meta.description);
  $("link[rel=canonical],link[hreflang]").remove();
  $("<link>").attr({rel:"canonical",href:url}).appendTo("head");
  for(const [lang,p] of [["ru",""],["en","/en"],["x-default",""]]) $("<link>").attr({rel:"alternate",hreflang:lang,href:SITE+p+suffix}).appendTo("head");
  if(filename==="case.html"&&(!id||(raw.ui?.hiddenCases||[]).includes(id))) setMeta("robots","noindex,follow");
  const nav=$(".header-nav");
  if(en){
    $("body").find("*").each((_,el)=>{
      if(["script","style"].includes(el.name))return;
      for(const child of el.children||[]) if(child.type==="text" && child.data.trim()){const v=translate(child.data);if(v!==child.data)child.data=v;}
      for(const attr of ["aria-label","placeholder","title"]) if($(el).attr(attr))$(el).attr(attr,translate($(el).attr(attr)));
    });
    $("a[href]").each((_,el)=>{let h=$(el).attr("href");if(/^\/(?:$|#|portfolio(?:$|[?#])|case(?:$|[/?#]))/.test(h))$(el).attr("href","/en"+h);});
  }
  $("script:not([src])").each((_,el)=>{
    let code=$(el).html()||"";
    if(!code || code.includes("window.__ADEPT_CONTENT__") && code.startsWith("window.__ADEPT_CONTENT__="))return;
    code=code.replace(/href="(?:\/case#|case\.html#|#)\$\{id\}"/g,'href="'+prefix+'/case/${id}"');
    if(filename==="case.html"){
      code=code.replace('return q.get("id") || "dragon";','return q.get("id") || (location.pathname.match(/\\/case\\/([a-z0-9-]+)\\/?$/)||[])[1] || "dragon";');
      code=code.replaceAll('window.AdeptEdit.content()) || {};','window.AdeptEdit.content()) || window.__ADEPT_CONTENT__ || {};');
    }
    if(en){
      for(const [ru,eng] of Object.entries(locale.ui).sort((a,b)=>b[0].length-a[0].length)){
        // Only replace complete literal values or markup text, not arbitrary substrings of JavaScript.
        code=code.split('"'+ru+'"').join(JSON.stringify(eng));
        code=code.split('>'+ru+'<').join('>'+eng+'<');
      }
      code=code.replaceAll('href="/"','href="/en/"');
    }
    if (code.includes('btn.textContent = "Отправлено"') || code.includes('btn.textContent = "Sent"')) {
      code=code.replace(/btn\.textContent = "(?:Отправлено|Sent)";[\s\S]*?\}, 4000\);/, 'if (!name || !contact) return; const email = '+JSON.stringify(raw.cta?.meta?.email_v || "hi@adept.studio")+'; location.href = "mailto:"+email+"?subject="+encodeURIComponent("ADEPT project inquiry")+"&body="+encodeURIComponent("Name / Brand: "+name+"\\nContact: "+contact);');
    }
    $(el).text(code);
  });
  $("#f-name,#f-contact").attr("required","required");
  $("#form-btn-text").text(en?"Open email":"Написать на почту");
  const email=raw.cta?.meta?.email_v, tg=raw.cta?.meta?.tg_v;
  if(typeof email==="string"&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) $('a[data-edit="cta.meta.email_v"]').attr("href","mailto:"+email);
  if(typeof tg==="string"&&/^@[a-zA-Z0-9_]+$/.test(tg)) $('a[data-edit="cta.meta.tg_v"]').attr("href","https://t.me/"+tg.slice(1));
  const switcher=$("<a>").attr({href:(en?"":"/en")+suffix+"?lang="+(en?"ru":"en"),hreflang:en?"ru":"en","aria-label":en?"Switch to Russian":"English version",class:"language-switch"}).text(en?"RU":"EN");
  $(".header").append(switcher);
  $("<style>").text(" .header .language-switch{display:inline-block;text-decoration:none;border:1px solid currentColor;border-radius:999px;padding:7px 10px;white-space:nowrap;font-size:11px}.header .language-switch{flex-shrink:0}html[lang=en] .hero .h-text h1{font-size:clamp(23px,6vw,83px)}").appendTo("head");
  // Real crawlable links and case copy are included even before JS initializes.
  const ids=publicIds(raw), c=en?localContent(raw):raw;
  if(filename==="index.html"||filename==="portfolio.html"){
    const order=[...new Set([...(raw.ui?.order||[]),...ids])].filter(x=>ids.includes(x));
    const root=$(filename==="index.html"?"#cases":"#pf-grid");
    const links=$("<div>").attr("class","seo-project-links");
    for(const key of order.slice(0,filename==="index.html"?7:undefined)){
      const title=c.cases?.[key]?.title || c.customCases?.[key]?.title || locale.cases[key]?.[0] || key;
      links.append($("<a>").attr("href",prefix+"/case/"+key).text(title)).append(" · ");
    }
    root.append(links);
  }
  if(filename==="case.html"&&id){
    const d=c.details?.[id]||{}, custom=c.customCases?.[id]?.details||{};
    const article=$("<article>").append($("<h1>").text(meta.title.replace(/ \| ADEPT$/,""))).append($("<p>").text(d.lead||custom.lead||meta.description));
    for(const p of d.description||custom.description||[])if(p)article.append($("<p>").text(p));
    $("#case-root").append(article);
  }
  const schema={ "@context":"https://schema.org","@type":filename==="case.html"&&id?"CreativeWork":"WebPage",name:meta.title,description:meta.description,url,inLanguage:en?"en":"ru",publisher:{"@type":"Organization",name:"ADEPT",url:SITE}};
  $("<script>").attr("type","application/ld+json").text(JSON.stringify(schema).replace(/</g,"\\u003c")).appendTo("head");
  return $.html();
}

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
      if (req.params.id && ![...BASE_IDS,...Object.keys(raw.customCases || {})].includes(req.params.id)) return res.status(404).send("Project not found");
      const content = isEn(req) ? localContent(raw) : raw;
      // Hero video injection on index.html only
      if (filename === "index.html") {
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
      try { html = localPage(html, filename, req, raw); } catch(e) { console.error("Page render failed",e); return res.status(500).send("Page render failed"); }
      res.set("Content-Language", isEn(req) ? "en" : "ru");
      res.set("Cache-Control", "no-store");
      res.set("Content-Type", "text/html; charset=utf-8");
      res.send(html);
    });
  };
}


app.use((req,res,next)=>{
  if(req.query.lang==="ru"||req.query.lang==="en"){
    res.cookie("adept_lang",req.query.lang,{maxAge:31536000000,sameSite:"lax",secure:true,httpOnly:true});
    const q=new URLSearchParams(req.query);q.delete("lang");return res.redirect(302,req.path+(q.size?"?"+q:""));
  }
  next();
});
app.get("/",(req,res,next)=>{
  const cookie=(req.headers.cookie||"").match(/(?:^|;\s*)adept_lang=(ru|en)(?:;|$)/)?.[1];
  const country=String(req.headers["cf-ipcountry"]||req.headers["x-vercel-ip-country"]||req.headers["x-country-code"]||"").toUpperCase();
  const lang=String(req.headers["accept-language"]||"").split(",")[0];
  const bot=/bot|crawl|spider|slurp/i.test(req.headers["user-agent"]||"");
  res.set("Cache-Control","no-store");res.vary("Cookie");res.vary("Accept-Language");
  if(!bot && (cookie ? cookie==="en" : /^[A-Z]{2}$/.test(country)&&country!=="XX"&&country!=="ZZ" ? country!=="RU" : !!lang&&!/^ru(?:-|$)/i.test(lang)))return res.redirect(302,"/en/");
  next();
},serveHtml("index.html"));
app.get(["/en","/en/"],serveHtml("index.html"));
app.get(["/case","/case.html","/en/case","/en/case.html"],serveHtml("case.html"));
app.get(["/case/:id","/en/case/:id"],serveHtml("case.html"));
app.get(["/portfolio","/portfolio.html","/en/portfolio","/en/portfolio.html"],serveHtml("portfolio.html"));
app.get("/robots.txt",(req,res)=>res.type("text/plain").send("User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: "+SITE+"/sitemap.xml\n"));
app.get("/sitemap.xml",(req,res)=>{
 const paths=["/","/portfolio",...publicIds(readContent()).map(id=>"/case/"+id)];
 const xml=paths.flatMap(p=>["","/en"].map(pre=>"<url><loc>"+SITE+pre+p+"</loc>"+[["ru",""],["en","/en"],["x-default",""]].map(([l,x])=>'<xhtml:link rel="alternate" hreflang="'+l+'" href="'+SITE+x+p+'"/>').join("")+"</url>")).join("");
 res.type("application/xml").send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'+xml+"</urlset>");
});
app.get("/en/api/content",(req,res)=>{res.set("Cache-Control","no-store");res.json(localContent(readContent()));});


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

// ---- password sanity check (no leak) ----
app.post("/api/check", (req, res) => {
  const { password } = req.body || {};
  res.json({ ok: password === ADMIN_PASSWORD });
});

// ---- uploaded images live in the data dir (so they survive redeploys) ----
app.use("/uploads", express.static(UPLOADS_DIR, { maxAge: "1d" }));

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
