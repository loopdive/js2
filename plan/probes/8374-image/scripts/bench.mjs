// bench.mjs: seven hot loops compiled ordinary and lifted, run alternating, median of 9 instantiations
import fs from "fs";
import { opt } from "./stab.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/p4.mjs");
const s = fs.readFileSync(".tmp/f2/r/bench.js", "utf8");
const names = ["empty", "reads", "writes", "calls", "elements", "new", "typed loop", "push"];
const M = {};
for (const m of ["ord", "lift"])
  for (let w = 0; w < 8; w++) {
    globalThis.__OPT?.clear();
    globalThis.__LIFT = m === "lift" ? "all" : undefined;
    const r = await C.compile(s.replace("var W = 0", "var W = " + w), opt);
    if (!r.success) {
      console.log(m, w, r.errors[0].message);
      continue;
    }
    M[m + w] = new WebAssembly.Module(r.binary);
    if (!w) console.log(m, r.binary.length, "bytes");
  }
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
for (let w = 0; w < 8; w++) {
  const t = { ord: [], lift: [] };
  for (let k = 0; k < 9; k++)
    for (const m of k % 2 ? ["ord", "lift"] : ["lift", "ord"]) {
      const a = process.cpuUsage();
      const p = performance.now();
      new WebAssembly.Instance(M[m + w], {});
      t[m].push(performance.now() - p);
    }
  console.log(names[w].padEnd(12), "ordinary", med(t.ord).toFixed(1), "ms; lifted", med(t.lift).toFixed(1), "ms");
}
