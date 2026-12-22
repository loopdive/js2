import { load } from "./match.mjs";
const m = load(process.argv[2]);
const cnt = (b) => {
  let n = 0;
  const w = (x) => {
    if (Array.isArray(x)) {
      x.forEach(w);
      return;
    }
    if (x && typeof x === "object") {
      if (x.op) n++;
      for (const k in x) if (typeof x[k] === "object") w(x[k]);
    }
  };
  w(b);
  return n;
};
const rows = m.functions
  .map((f) => [f.name.replace(/native-realm:.*?entry:test.js":/, "R:"), cnt(f.body), f.locals.length])
  .sort((a, b) => b[1] - a[1]);
const tot = rows.reduce((a, r) => a + r[1], 0);
console.log(process.argv[2], "functions", rows.length, "instructions", tot);
for (const r of rows.slice(0, +process.argv[3] || 14)) console.log("  ", r[1], r[2] + " locals", r[0]);
