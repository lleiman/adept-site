"use strict";
const cheerio = require("cheerio");
const defaults = require("./case-defaults.json");
const locale = require("./locale-en.json");
const SITE = "https://adept.vision";
const clone = x => JSON.parse(JSON.stringify(x));
const enRequest = req => /^\/en(?:\/|$)/.test(req.path);
const ids = raw => [...new Set([...Object.keys(defaults.cases), ...Object.keys(raw.customCases || {})])].filter(id => /^[a-z0-9-]+$/.test(id));
const visibleIds = raw => ids(raw).filter(id => !(raw.ui?.hiddenCases || []).includes(id));
const translated = id => Object.prototype.hasOwnProperty.call(locale.cases,id);
function merge(base, override) {
  if (override == null) return clone(base ?? null);
  if (Array.isArray(override)) {
    const a = Array.isArray(base) ? base : [];
    return Array.from({length:Math.max(a.length,override.length)},(_,i)=>merge(a[i],override[i]));
  }
  if (typeof override === "object") {
    const out = base && typeof base === "object" && !Array.isArray(base) ? clone(base) : {};
    for (const [k,v] of Object.entries(override)) {
      if (["__proto__","constructor","prototype"].includes(k)) continue;
      out[k]=merge(out[k],v);
    }
    return out;
  }
  return override;
}
function textEn(s) {
  if (typeof s !== "string") return s;
  return Object.prototype.hasOwnProperty.call(locale.ui,s.trim()) ? locale.ui[s.trim()] :
    s.replace(/(\d)\s*сек(?:унд)?$/u,"$1 sec").replace(/(\d)\s*[сc]$/u,"$1 sec").replace(/(\d)\s*м$/u,"$1 m").replace(/(\d)\s*ч$/u,"$1 h");
}
function walk(v) {
  if(typeof v==="string")return textEn(v);
  if(Array.isArray(v))return v.map(walk);
  if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,walk(x)]));
  return v;
}
function caseData(raw,id,en) {
  const cc=raw.customCases?.[id] || {};
  const {details:customDetails,...customMeta}=cc;
  const meta=merge(merge(defaults.cases[id]||{},customMeta),raw.cases?.[id]||{});
  const detail=merge(merge(defaults.details[id]||{},customDetails||{}),raw.details?.[id]||{});
  if(!en||!translated(id))return {meta,detail};
  const [title,brand,eyebrow,lead,description,labels]=locale.cases[id];
  const d=walk(detail), m=walk(meta);
  Object.assign(m,{title,brand,eyebrow});
  Object.assign(d,{client:brand,lead,description:description.split("\n")});
  const labelList=labels.split("|");
  d.stats=(d.stats||[]).filter(Boolean).map((s,i)=>({...s,l:labelList[i]||s.l}));
  // Existing custom case edits may use null holes. Retain the original numeric values.
  if(id==="tutu"&&d.stats[1])d.stats[1].n="Photoshop";
  return {meta:m,detail:d};
}
function contentEn(raw) {
  const c=walk(raw);
  c.cases ||= {}; c.details ||= {};
  for(const id of ids(raw)){
    if(!translated(id))continue;
    const {meta,detail}=caseData(raw,id,true);
    c.cases[id]=meta; c.details[id]=detail;
    if(c.customCases?.[id])c.customCases[id]={...c.customCases[id],...meta,details:detail};
  }
  return c;
}
function pathFor(filename,id){return filename==="portfolio.html"?"/portfolio":filename==="case.html"?(id?"/case/"+id:"/case"):"/";}
function metaFor(filename,id,en,raw){
  if(filename==="case.html"&&id){
    const {meta,detail}=caseData(raw,id,en);
    return {title:(meta.title||id)+" | ADEPT",description:detail.lead|| (en?"AI production case study by ADEPT.":"Кейс студии AI-продакшна ADEPT.")};
  }
  if(filename==="portfolio.html")return en?{title:"AI Video & VFX Portfolio | ADEPT",description:"Explore ADEPT’s AI films, hybrid VFX, commercials, motion design and immersive screen content."}:{title:"Портфолио AI-видео и VFX | ADEPT",description:"Кейсы ADEPT: AI-видео, гибридный VFX, рекламные ролики, моушн-дизайн и контент для экранов."};
  if(filename==="case.html")return en?{title:"Projects | ADEPT",description:"AI production and VFX case studies."}:{title:"Кейсы | ADEPT",description:"Кейсы AI-продакшна и VFX."};
  return en?{title:"ADEPT | AI Production & VFX Studio",description:"We create what the camera couldn't capture. AI crowd extensions, backgrounds, screen replacements, cleanup and colour grading integrated with live action and CGI."}:{title:"ADEPT — AI внутри классического продакшна",description:"Досоздаём то, что не сняли: массовка, фоны, экраны, клинап и цвет в одном пайплайне со съёмкой и CG."};
}
function transform(html,filename,req,raw){
  if(filename==="index-old.html")return html;
  const en=enRequest(req), id=req.params.id, prefix=en?"/en":"", suffix=pathFor(filename,id);
  const url=SITE+prefix+suffix, $=cheerio.load(html);
  $("html").attr("lang",en?"en":"ru");
  const meta=metaFor(filename,id,en,raw);
  const description=String(meta.description).replace(/<[^>]*>/g,"").slice(0,300);
  $("title").text(meta.title);
  const setMeta=(key,value,attr="name")=>{
    const q=$("meta["+attr+'="'+key+'"]');
    if(q.length)q.attr("content",value);
    else $("<meta>").attr(attr,key).attr("content",value).appendTo("head");
  };
  setMeta("description",description);setMeta("og:title",meta.title,"property");setMeta("og:description",description,"property");setMeta("og:url",url,"property");setMeta("og:locale",en?"en_US":"ru_RU","property");setMeta("og:locale:alternate",en?"ru_RU":"en_US","property");setMeta("twitter:title",meta.title);setMeta("twitter:description",description);
  $("link[rel=canonical],link[hreflang]").remove();
  $("<link>").attr({rel:"canonical",href:url}).appendTo("head");
  if(!id||translated(id)){
    for(const [lang,p] of [["ru",""],["en","/en"],["x-default",""]])$("<link>").attr({rel:"alternate",hreflang:lang,href:SITE+p+suffix}).appendTo("head");
  }
  if((filename==="case.html"&&!id)||(id&&(!visibleIds(raw).includes(id)||(en&&!translated(id)))))setMeta("robots","noindex,follow");
  if(en){
    $("body").find("*").each((_,el)=>{
      if(["script","style"].includes(el.name))return;
      for(const child of el.children||[]){
        if(child.type!=="text"||!child.data.trim())continue;
        const t=textEn(child.data);
        if(t!==child.data&&t!==child.data.trim())child.data=child.data.replace(child.data.trim(),t);
      }
      for(const attr of ["aria-label","placeholder","title"])if($(el).attr(attr))$(el).attr(attr,textEn($(el).attr(attr)));
    });
    $("a[href]").each((_,el)=>{
      const h=$(el).attr("href");
      if(/^\/(?:$|#|portfolio(?:$|[/?#])|case(?:$|[/?#]))/.test(h))$(el).attr("href","/en"+h);
    });
    $("script:not([src])").each((_,el)=>{
      let code=$(el).html()||"";
      if(code.trim().startsWith("window.__ADEPT_CONTENT__="))return;
      for(const [ru,eng] of Object.entries(locale.ui)){
        code=code.split('"'+ru+'"').join(JSON.stringify(eng));
        code=code.split(">"+ru+"<").join(">"+eng+"<");
      }
      code=code.replaceAll('href="/case/','href="/en/case/').replaceAll('href="/"','href="/en/"');
      code=code.replaceAll("Имя / бренд: ${name}","Name / brand: ${name}").replaceAll("Контакт: ${contact}","Contact: ${contact}").replaceAll("Задача:\n","Project:\n");
      code=code.replaceAll("Кейс «${id}»","Project ${id}").replaceAll("Кейс «${escapeHtml(id)}»","Project ${escapeHtml(id)}");
      $(el).text(code);
    });
  }
  const header=$(".header").first();
  const a=$("<a>").attr({href:(en?"":"/en")+suffix+"?lang="+(en?"ru":"en"),class:"language-switch",hreflang:en?"ru":"en","aria-label":en?"Switch to Russian":"English version"}).text(en?"RU":"EN");
  if(header.find(".header-burger").length)header.find(".header-burger").before(a);else header.append(a);
  $("<style>").text(".language-switch{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;border:1px solid currentColor;border-radius:999px;padding:8px 11px;text-decoration:none;color:var(--ink);font:500 11px/1 'Onest',sans-serif;white-space:nowrap}.language-switch:hover{background:var(--lime)}@media(min-width:721px){html[lang=en] .header-nav{gap:clamp(12px,1.6vw,28px)}html[lang=en] .header-nav a{font-size:clamp(10px,1vw,14px)}}@media(max-width:720px){.header .language-switch{margin-left:auto}.header{gap:10px}}").appendTo("head");
  const ordered=[...new Set([...(raw.ui?.order||[]),...visibleIds(raw)])].filter(x=>visibleIds(raw).includes(x)&&(!en||translated(x)));
  if(filename==="index.html"||filename==="portfolio.html"){
    const root=$(filename==="index.html"?"#cases":"#pf-grid");
    for(const key of ordered.slice(0,filename==="index.html"?8:undefined))root.append($("<a>").attr("href",prefix+"/case/"+key).text(caseData(raw,key,en).meta.title||key));
  }else if(filename==="case.html"&&id){
    const {meta:m,detail:d}=caseData(raw,id,en);
    const article=$("<article>").append($("<h1>").text(m.title||id)).append($("<p>").text(d.lead||""));
    for(const p of d.description||[])if(p)article.append($("<p>").text(p));
    $("#case-root").empty().append(article);
  }
  const schema={"@context":"https://schema.org","@type":filename==="case.html"&&id?"CreativeWork":"WebPage",name:meta.title,description,url,inLanguage:en?"en":"ru",publisher:{"@type":"Organization",name:"ADEPT",url:SITE}};
  $("<script>").attr("type","application/ld+json").text(JSON.stringify(schema).replace(/</g,"\\u003c")).appendTo("head");
  return $.html();
}
function languageMiddleware(req,res,next){
  if(req.query.lang==="ru"||req.query.lang==="en"){
    res.cookie("adept_lang",req.query.lang,{maxAge:31536000000,sameSite:"lax",secure:true,httpOnly:true});
    const q=new URLSearchParams(req.query);q.delete("lang");
    return res.redirect(302,req.path+(q.size?"?"+q:""));
  }
  next();
}
function rootLocale(req,res,next){
  const cookie=(req.headers.cookie||"").match(/(?:^|;\s*)adept_lang=(ru|en)(?:;|$)/)?.[1];
  const country=String(req.headers["cf-ipcountry"]||req.headers["x-vercel-ip-country"]||req.headers["x-country-code"]||"").toUpperCase();
  const lang=String(req.headers["accept-language"]||"").split(",")[0];
  const bot=/bot|crawl|spider|slurp/i.test(req.headers["user-agent"]||"");
  res.set("Cache-Control","no-store");res.vary("Cookie");res.vary("Accept-Language");
  if(!bot&&(cookie?cookie==="en":/^[A-Z]{2}$/.test(country)&&!["XX","ZZ"].includes(country)?country!=="RU":!!lang&&!/^ru(?:-|$)/i.test(lang)))return res.redirect(302,"/en/");
  next();
}
function sitemap(raw){
  const paths=["/","/portfolio",...visibleIds(raw).map(id=>"/case/"+id)];
  const nodes=paths.flatMap(p=>{
    const both=!p.startsWith("/case/")||translated(p.slice(6));
    return (both?["","/en"]:[""]).map(pre=>"<url><loc>"+SITE+pre+p+"</loc>"+(both?[["ru",""],["en","/en"],["x-default",""]].map(([l,x])=>'<xhtml:link rel="alternate" hreflang="'+l+'" href="'+SITE+x+p+'"/>').join(""):"")+"</url>");
  }).join("");
  return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'+nodes+"</urlset>";
}
module.exports={SITE,enRequest,ids,visibleIds,contentEn,transform,languageMiddleware,rootLocale,sitemap};
