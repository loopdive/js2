import { load, pos } from "./match.mjs";
const m = load(process.argv[2]);
const f = m.functions.find((f) => f.name === process.argv[3]);
console.log(f.locals.length);
let n = 0;
const w = (b, d) => {
  for (const i of b) {
    const { op, body, then, else: e, catches, ...r } = i;
    if (n++ > +process.argv[4]) return;
    console.log(
      " ".repeat(d) + op,
      r.funcIdx !== undefined
        ? m.functions[pos(m, r.funcIdx)].name.replace(/.*test.js":/, "R:")
        : op.startsWith("global")
          ? m.globals[r.index].name
          : JSON.stringify(r),
    );
    if (body) w(body, d + 1);
    if (then) w(then, d + 1);
    if (e) {
      console.log(" ".repeat(d) + "else");
      w(e, d + 1);
    }
    for (const c of catches ?? []) if (c.body) w(c.body, d + 1);
  }
};
w(f.body, 0);
