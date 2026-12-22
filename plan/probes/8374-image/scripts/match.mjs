// match.mjs: what of a consumer module is the image's already? Exact: types by structure, globals by name or content, functions by body.
import fs from "fs";
import v8 from "v8";
import crypto from "crypto";
export const load = (k) => v8.deserialize(fs.readFileSync(`.tmp/f2/m/${k}.bin`));
const BASE = 1 << 21;
export const pos = (m, h) => (h >= BASE ? m.funcOrdinalToPosition[h - BASE] : h);
const md = (s) => crypto.createHash("md5").update(s).digest("base64").slice(0, 12);
export const flat = (m) => m.types.flatMap((t) => (t.kind === "rec" ? t.types : [t]));
const vt = (v, L) =>
  v.kind === "ref" || v.kind === "ref_null" ? v.kind + (v.typeIdx < 0 ? v.typeIdx : "@" + L[v.typeIdx]) : v.kind;
function tkey(t, L) {
  let s = "";
  if (t.kind === "sub") {
    s = "sub" + t.final + (t.superType === null ? "-" : L[t.superType]);
    t = t.type;
  }
  return (
    s +
    t.kind +
    (t.kind === "func"
      ? t.params.map((p) => vt(p, L)) + ">" + t.results.map((p) => vt(p, L))
      : t.kind === "struct"
        ? (t.superTypeIdx !== undefined ? "^" + L[t.superTypeIdx] + (t.final ? "f" : "") : "") +
          t.fields.map((f) => (f.mutable ? "m" : "") + vt(f.type, L))
        : (t.mutable ? "m" : "") + vt(t.element, L))
  );
}
export function typeLabels(ms) {
  const Ts = ms.map(flat);
  let L = Ts.map((T) => T.map(() => "0")),
    n = 0;
  for (let r = 0; r < 100; r++) {
    const N = Ts.map((T, i) => T.map((t) => md(tkey(t, L[i]))));
    const c = new Set(N.flat()).size;
    L = N;
    if (c === n) break;
    n = c;
  }
  return L;
}
const strip = new Set(["sourceClosure", "prototypeMethod"]);
export function match(I, C) {
  const [LI, LC] = typeLabels([I, C]);
  const names = (m) => {
    const c = new Map();
    return m.functions.map((f) => {
      const n = c.get(f.name) ?? 0;
      c.set(f.name, n + 1);
      return n ? f.name + "~" + n : f.name;
    });
  };
  const NI = names(I),
    NC = names(C);
  const gkeys = (m, L, N) => {
    const K = [];
    const R = ren(m, L, N, (i) => K[i]);
    const seen = new Map();
    m.globals.forEach((g, i) => {
      let k = /^__strlit_|__regexp|prog_|class_table/.test(g.name) ? "lit:" + md(R(g.init)) : "g:" + g.name;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      K[i] = n ? k + "~" + n : k;
    });
    return K;
  };
  const GI = gkeys(I, LI, NI),
    GC = gkeys(C, LC, NC);
  const RI = ren(I, LI, NI, (i) => GI[i]),
    RC = ren(C, LC, NC, (i) => GC[i]);
  const text = (m, R, L) => (f) => L[f.typeIdx] + R(f.locals.map((l) => l.type)) + R(f.body);
  const FI = new Map(I.functions.map((f, i) => [NI[i], { i, s: text(I, RI, LI)(f) }]));
  const same = new Map(),
    diff = [],
    add = [];
  C.functions.forEach((f, i) => {
    const y = FI.get(NC[i]);
    const s = text(C, RC, LC)(f);
    if (!y) add.push(NC[i]);
    else if (y.s === s) same.set(i, y.i);
    else diff.push({ n: NC[i], a: y.s, b: s });
  });
  return { LI, LC, NI, NC, GI, GC, same, diff, add, RI, RC };
}
export function ren(m, L, N, G) {
  return (x) =>
    JSON.stringify(x, (k, v) => {
      if (strip.has(k)) return undefined;
      if (/^(typeIdx|dstTypeIdx|srcTypeIdx)$/.test(k)) return v < 0 ? v : L[v];
      if (k === "funcIdx") return N[pos(m, v)];
      if (k === "tagIdx") return m.tags[v]?.name;
      if (typeof v === "bigint") return v + "n";
      if (v && typeof v === "object" && (v.op === "global.get" || v.op === "global.set"))
        return { op: v.op, g: G(v.index) };
      if (v && typeof v === "object" && v.op && v.sourcePos) return { ...v, sourcePos: undefined };
      return v;
    });
}
if (process.argv[1]?.endsWith("match.mjs")) {
  const I = load(process.env.IMG ?? "image2");
  for (const k of process.argv.slice(2)) {
    const C = load(k);
    const M = match(I, C);
    console.log(
      `\n${k}: same ${M.same.size}, differ ${M.diff.length}, new ${M.add.length}; types not in image ${new Set(M.LC.filter((l) => !M.LI.includes(l))).size}; globals not in image ${M.GC.filter((g) => !M.GI.includes(g)).length}`,
    );
    console.log(
      " differ",
      M.diff
        .map((d) => d.n + ":" + d.a.length + ">" + d.b.length)
        .join(" ")
        .slice(0, 3500),
    );
    console.log(" new", M.add.join(" ").slice(0, 600));
    console.log(
      " globals",
      M.GC.filter((g) => !M.GI.includes(g))
        .join(" ")
        .slice(0, 600),
    );
    fs.writeFileSync(`.tmp/f2/d/${k}.json`, JSON.stringify(M.diff));
  }
}
