import { comp, lib, cons, render } from "./stab.mjs";
import crypto from "crypto";
import fs from "fs";
const BASE = 1 << 21;
globalThis.__POS = (m, h) => (h >= BASE ? m.funcOrdinalToPosition[h - BASE] : h);
const h = (s) => crypto.createHash("md5").update(s).digest("hex").slice(0, 8);
const view = (m) => {
  const r = render(m);
  const o = new Map();
  const dup = [];
  for (const [n, t, f] of r.fns) {
    const k = o.has(n) ? n + "~" + [...o.keys()].filter((x) => x.startsWith(n + "~")).length : n;
    if (k !== n) dup.push(n);
    let s;
    try {
      s = r.text(f);
    } catch (e) {
      s = "ERR " + e.message;
    }
    o.set(k, { t, s, h: h(t + s), n: s.length });
  }
  return { o, dup, m, r };
};
const I = await comp(lib + "\n");
const vi = view(I.mod);
console.log(
  "image cpu",
  I.cpu,
  "bytes",
  I.r.binary.length,
  "functions",
  vi.o.size,
  "types",
  vi.r.T.length,
  "globals",
  I.mod.globals.length,
  "dup names",
  vi.dup.length,
  vi.dup.slice(0, 5),
);
const variants = process.argv[2] === "alone" ? (s) => "var Temporal;\n" + s : (s) => lib + "\n" + s;
for (const [k, s] of Object.entries(cons)) {
  const c = await comp(variants(s));
  const v = view(c.mod);
  const add = [],
    chg = [],
    gone = [];
  for (const [n, x] of v.o) {
    const y = vi.o.get(n);
    if (!y) add.push(n + ":" + x.n);
    else if (y.h !== x.h) chg.push(`${n}:${y.n}->${x.n}`);
  }
  for (const n of vi.o.keys()) if (!v.o.has(n)) gone.push(n);
  const G = (m, r) => new Set(m.globals.map((g, i) => r.gn(i)));
  const gi = G(I.mod, vi.r),
    gc = G(c.mod, v.r);
  console.log(
    `\n== ${k}: cpu ${c.cpu}, functions ${v.o.size}, changed ${chg.length}, new ${add.length}, gone ${gone.length}, types ${v.r.T.length}, globals new ${[...gc].filter((x) => !gi.has(x)).length} gone ${[...gi].filter((x) => !gc.has(x)).length}`,
  );
  console.log("  changed", chg.slice(0, 40).join(" "));
  console.log(
    "  new globals",
    [...gc]
      .filter((x) => !gi.has(x))
      .map((x) => x.slice(0, 60))
      .join(" | "),
  );
  console.log("  new", add.slice(0, 30).join(" "));
  console.log("  gone", gone.slice(0, 30).join(" "));
  if (k === "plain" || k === "proxyBigint")
    for (const c1 of chg.slice(0, 60)) {
      const n = c1.replace(/:\d+->\d+$/, "");
      fs.writeFileSync(`.tmp/f2/d/${k}-${n.replace(/\W/g, "_")}.txt`, vi.o.get(n).s.replace(/\{"op"/g, '\n{"op"'));
      fs.writeFileSync(`.tmp/f2/d/${k}-${n.replace(/\W/g, "_")}.new.txt`, v.o.get(n).s.replace(/\{"op"/g, '\n{"op"'));
    }
}
