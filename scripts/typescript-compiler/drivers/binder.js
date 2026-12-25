// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Runs behind TypeScript's own compiled text up to binder.ts (see ../program.mts): `run(i)` gives the text that is compared.
const INPUTS = [
  "let x = 1; function f(a) { var y = a; { let z = y; } return x; }",
  "export class A<T> { p = 1; constructor(private q: T) {} get v() { return 1; } static s() {} }\nexport interface A<T> { r: T }\nexport default A;",
  "enum E { A, B }\nnamespace N { export const a = E.A; export namespace M { export type T = string; } }\nimport { b as c } from './b';\nexport { c };",
  "let d; let d; class C { m() {} m() {} } if (x) { y: for (;;) { break y; } } return 1; function g() { return; z(); }",
  "const o = { a: 1, 'b': 2, get c() { return 3; }, [k]: 4 };\nmodule.exports = o; exports.z = (q = 1, ...r) => { try { throw q; } catch (e) { r; } };",
];
function run(i) {
  const name = i === 4 ? "/a.js" : "/a.ts";
  const file = createSourceFile(name, INPUTS[i], 99, true);
  bindSourceFile(file, { target: 99, module: 99, strict: true, allowJs: true });
  let out = "count " + file.symbolCount + "\n";
  const table = (label, symbols) => {
    if (!symbols) return "";
    let text = label + ":";
    symbols.forEach((s, key) => {
      text += " " + key + "/" + s.flags + "/" + (s.declarations ? s.declarations.length : 0);
      if (s.exports && s.exports.size && s.flags & 1536) text += "{" + table("e", s.exports) + "}";
      if (s.members && s.members.size) text += "{" + table("m", s.members) + "}";
    });
    return text;
  };
  const visit = (node) => {
    if (node.locals && node.locals.size) out += node.pos + " " + table("locals", node.locals) + "\n";
    if (node.symbol) out += node.pos + " " + node.kind + " " + node.symbol.escapedName + " " + node.symbol.flags + "\n";
    if (node.flowNode) out += node.pos + " flow " + node.flowNode.flags + "\n";
    forEachChild(node, visit);
  };
  visit(file);
  for (const d of file.bindDiagnostics) out += d.start + " TS" + d.code + " " + d.messageText + "\n";
  return out;
}
// It lives in checker.ts, which this slice leaves out.
let nextNodeId = 1;
function getNodeId(node) {
  if (!node.id) node.id = nextNodeId++;
  return node.id;
}
