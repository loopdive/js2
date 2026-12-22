import ts from "typescript";
import fs from "fs";
import path from "path";
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory() || (e.isSymbolicLink() && fs.statSync(p).isDirectory())) walk(p);
    else if (p.endsWith(".js") && !/_FIXTURE/.test(p)) files.push(p);
  }
};
walk("test262/test/built-ins/Temporal");
walk("test262/test/intl402/Temporal");
const H = {};
const scan = (s, f) => {
  const sf = ts.createSourceFile(f, s, 99, false);
  const r = { p: 0, a: 0, rest: 0, cls: 0, sup: 0, re: 0 };
  const v = (n) => {
    if (ts.isFunctionLike(n) && n.parameters) {
      r.p = Math.max(r.p, n.parameters.length);
      if (n.parameters.some((q) => q.dotDotDotToken)) r.rest = 1;
    }
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && n.arguments) {
      r.a = Math.max(r.a, n.arguments.length);
    }
    if (ts.isClassLike(n) && n.heritageClauses) r.cls = 1;
    if (ts.isRegularExpressionLiteral(n)) r.re = 1;
    ts.forEachChild(n, v);
  };
  v(sf);
  return r;
};
const P = {},
  A = {};
let rest = 0,
  cls = 0,
  re = 0,
  ex = [];
const own = {};
for (const f of files) {
  const s = fs.readFileSync(f, "utf8");
  const o = scan(s, f);
  const inc = [
    "assert.js",
    "sta.js",
    ...(s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  ];
  let p = o.p,
    a = o.a,
    R = o.rest,
    C = o.cls,
    E = o.re;
  for (const i of inc) {
    const h = (H[i] ??= scan(fs.readFileSync("test262/harness/" + i, "utf8"), i));
    p = Math.max(p, h.p);
    a = Math.max(a, h.a);
    R |= h.rest;
    C |= h.cls;
    E |= h.re;
  }
  P[p] = (P[p] ?? 0) + 1;
  A[a] = (A[a] ?? 0) + 1;
  rest += R;
  cls += C;
  re += E;
  own[o.a] = (own[o.a] ?? 0) + 1;
  if (p > 8 || a > 11) ex.push([f.split("Temporal/").pop(), p, a]);
}
console.log(
  files.length,
  "files; most parameters",
  P,
  "most arguments",
  A,
  "own file only",
  own,
  "rest",
  rest,
  "class extends",
  cls,
  "regexp literal",
  re,
);
console.log(ex.length, ex.slice(0, 8));
for (const h in H) if (H[h].p > 5 || H[h].a > 8) console.log(h, H[h]);
