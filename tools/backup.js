// Pull content.json and every upload it references off a running instance.
// The data lives on a Railway volume; this is the way to get a copy of it
// without volume SSH access. Run against any instance:
//
//   node tools/backup.js                      → backs up the live site
//   node tools/backup.js https://host [dir]   → another instance / target dir
//
// Writes <dir>/content.json and <dir>/uploads/*, skipping files already
// downloaded, so re-running it only fetches what is new.

const fs = require("fs");
const path = require("path");

const BASE = (process.argv[2] || "https://adept.vision").replace(/\/$/, "");
const OUT = process.argv[3] || path.join(__dirname, "..", "backup");

async function main() {
  fs.mkdirSync(path.join(OUT, "uploads"), { recursive: true });

  const res = await fetch(`${BASE}/api/content`);
  if (!res.ok) throw new Error(`GET /api/content → ${res.status}`);
  const content = await res.json();
  fs.writeFileSync(
    path.join(OUT, "content.json"),
    JSON.stringify(content, null, 2)
  );

  const refs = [
    ...new Set(JSON.stringify(content).match(/\/uploads\/[A-Za-z0-9._-]+/g) || []),
  ];
  console.log(`content.json сохранён, ссылок на файлы: ${refs.length}`);

  let got = 0, skipped = 0, failed = 0, bytes = 0;
  for (const ref of refs) {
    const to = path.join(OUT, ref.replace(/^\//, ""));
    if (fs.existsSync(to)) { skipped++; continue; }
    const r = await fetch(BASE + ref);
    if (!r.ok) { console.warn(`  ${r.status}  ${ref}`); failed++; continue; }
    const buf = Buffer.from(await r.arrayBuffer());
    fs.writeFileSync(to, buf);
    bytes += buf.length;
    got++;
  }

  const mb = (bytes / 1048576).toFixed(1);
  console.log(`скачано ${got} (${mb} МБ), пропущено ${skipped}, не удалось ${failed}`);
  if (failed) process.exitCode = 1;
}

main().catch(e => { console.error(e.message); process.exit(1); });
