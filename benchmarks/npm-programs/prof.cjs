// prof.cjs FILE.cpuprofile [top] : self time per function, and for helpers their callers
const p = JSON.parse(require("fs").readFileSync(process.argv[2]));
const top = +(process.argv[3] ?? 45);
const want = process.argv[4];
const by = new Map(p.nodes.map((n) => [n.id, n]));
const par = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) par.set(c, n.id);
const self = new Map();
let tot = 0;
p.samples.forEach((s, i) => {
  const d = p.timeDeltas[i];
  tot += d;
  self.set(s, (self.get(s) ?? 0) + d);
});
const nm = (n) => n.callFrame.functionName || "(anon)";
const agg = new Map(),
  call = new Map();
for (const [id, d] of self) {
  const n = by.get(id),
    k = nm(n);
  agg.set(k, (agg.get(k) ?? 0) + d);
  if (want && k === want) {
    const c = nm(by.get(par.get(id)));
    call.set(c, (call.get(c) ?? 0) + d);
  }
}
const show = (m) =>
  [...m]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .forEach(([k, d]) => console.log(((100 * d) / tot).toFixed(1).padStart(5), k));
show(want ? call : agg);
