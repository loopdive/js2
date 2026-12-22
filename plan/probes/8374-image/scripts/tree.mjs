// tree.mjs <profile> <root fn> <minMs> <maxDepth>: inclusive call tree under a function
import fs from "fs";
const p = JSON.parse(fs.readFileSync(process.argv[2]));
const root = process.argv[3],
  min = +process.argv[4],
  md = +process.argv[5];
const N = new Map(p.nodes.map((n) => [n.id, n]));
const self = new Map();
p.samples.forEach((s, i) => self.set(s, (self.get(s) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000));
const merge = (ids) => {
  const m = new Map();
  for (const id of ids) {
    const n = N.get(id);
    const k = n.callFrame.functionName || "(anon)";
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(id);
  }
  return m;
};
const memo = new Map();
const tot = (id) => {
  if (memo.has(id)) return memo.get(id);
  let t = self.get(id) ?? 0;
  for (const c of N.get(id).children ?? []) t += tot(c);
  memo.set(id, t);
  return t;
};
const show = (ids, d) => {
  if (d > md) return;
  const kids = ids.flatMap((i) => N.get(i).children ?? []);
  const rows = [...merge(kids)]
    .map(([k, v]) => [k, v, v.reduce((a, i) => a + tot(i), 0)])
    .filter((r) => r[2] >= min)
    .sort((a, b) => b[2] - a[2]);
  for (const [k, v, t] of rows) {
    console.log("  ".repeat(d) + (t | 0) + " " + k);
    show(v, d + 1);
  }
};
const roots = p.nodes.filter((n) => n.callFrame.functionName === root).map((n) => n.id);
console.log(root, roots.reduce((a, i) => a + tot(i), 0) | 0);
show(roots, 1);
