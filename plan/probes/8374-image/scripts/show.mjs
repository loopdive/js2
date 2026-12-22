import { load, match } from "./match.mjs";
const [k, n, lim] = process.argv.slice(2);
const C = load("image"),
  X = load(k);
const M = match(C, X);
const pr = (m, L, N, G) => {
  const out = [];
  const T = (t) =>
    t < 0
      ? t
      : (M["T" + (m === C ? "I" : "C")] ??= m.types.flatMap((t) => (t.kind === "rec" ? t.types : [t])))[t].name +
        "/" +
        t;
  const N2 = N;
  const w = (b, d) => {
    for (const i of b) {
      const { op, body, then, else: e, catches, catchAll, sourcePos, ...r } = i;
      let s = op;
      if (r.typeIdx !== undefined) s += " " + T(r.typeIdx);
      if (r.funcIdx !== undefined)
        s +=
          " " +
          N2[r.funcIdx >= 1 << 21 ? m.funcOrdinalToPosition[r.funcIdx - (1 << 21)] : r.funcIdx]?.replace(
            /.*test.js":/,
            "R:",
          );
      if (op.startsWith("global")) s += " " + m.globals[r.index].name;
      else if (r.index !== undefined) s += " " + r.index;
      if (r.value !== undefined) s += " " + r.value;
      if (r.fieldIdx !== undefined) s += "." + r.fieldIdx;
      if (r.depth !== undefined) s += " ^" + r.depth;
      if (r.blockType) s += " " + (r.blockType.type?.kind ?? r.blockType.kind);
      out.push(" ".repeat(d) + s);
      if (body) w(body, d + 1);
      if (then) {
        w(then, d + 1);
      }
      if (e) {
        out.push(" ".repeat(d) + "else");
        w(e, d + 1);
      }
      for (const c of catches ?? []) {
        out.push(" ".repeat(d) + "catch " + JSON.stringify(c, (k, v) => (k === "body" ? undefined : v)));
        if (c.body) w(c.body, d + 1);
      }
      if (catchAll) w(catchAll, d + 1);
    }
  };
  return { w, out };
};
for (const [m, L, N] of [
  [C, M.LI, M.NI],
  [X, M.LC, M.NC],
]) {
  const f = m.functions[N.indexOf(n)];
  if (!f) {
    console.log("none");
    continue;
  }
  const p = pr(m, L, N);
  p.w(f.body, 0);
  console.log("=====", m === C ? "IMAGE" : "CONSUMER", f.locals.length, "locals", p.out.length);
  console.log(p.out.slice(0, +lim).join("\n"));
}
