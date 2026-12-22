// incl.mjs <cpuprofile> <regex>...: inclusive ms per function name
import fs from "fs";
const p = JSON.parse(fs.readFileSync(process.argv[2]));
const N = new Map(p.nodes.map((n) => [n.id, n]));
const self = new Map();
p.samples.forEach((s, i) => self.set(s, (self.get(s) || 0) + (p.timeDeltas[i] || 0)));
const inc = new Map(),
  sf = new Map();
const walk = (id, stack) => {
  const n = N.get(id);
  const f = n.callFrame.functionName || "(anon)";
  const own = self.get(id) || 0;
  const isNew = !stack.has(f);
  if (isNew) stack.add(f);
  let t = own;
  for (const c of n.children || []) t += walk(c, stack);
  if (isNew) {
    stack.delete(f);
    inc.set(f, (inc.get(f) || 0) + t);
  }
  sf.set(f, (sf.get(f) || 0) + own);
  return t;
};
const root = p.nodes[0].id;
walk(root, new Set());
const show = (m, k) =>
  [...m]
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .forEach(([f, t]) => console.log((t / 1000).toFixed(0).padStart(7), f));
console.log("INCLUSIVE");
show(inc, +process.argv[3] || 90);
console.log("SELF");
show(sf, 45);
