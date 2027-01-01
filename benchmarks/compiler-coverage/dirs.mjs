import fs from "node:fs";
import path from "node:path";
import { codeLines } from "../../scripts/lib/line-counts.mjs";
const root = process.argv[2];
const depth = Number(process.argv[3] ?? 1);
const sums = new Map();
let total = 0,
  files = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|mts|js|mjs)$/.test(e.name) && !e.name.endsWith(".d.ts")) {
      const n = codeLines(p, fs.readFileSync(p, "utf8"));
      const rel = path.relative(root, p).split(path.sep);
      const key = rel.length > depth ? rel.slice(0, depth).join("/") + "/" : rel.slice(0, -1).join("/") + "/(files)";
      const s = sums.get(key) ?? { n: 0, files: 0 };
      s.n += n;
      s.files++;
      sums.set(key, s);
      total += n;
      files++;
    }
  }
})(root);
console.log(root, total, "code lines in", files, "files");
for (const [k, s] of [...sums].sort((a, b) => b[1].n - a[1].n).slice(0, Number(process.argv[4] ?? 30)))
  console.log(String(s.n).padStart(8), String(s.files).padStart(5), k);
