// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9742) Node agreement of evals in parameters, of reads of later parameters, and of tagged templates in texts that
// run as code.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 120_000;
const attempt = "function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }\n";

const agrees = (rows: Record<string, string>, head = ""): void => {
  for (const [name, body] of Object.entries(rows)) it(name, async () => printsAsNode(head + attempt + body), SLOW);
};

describe("#9742 an eval in a parameter before the first default", () => {
  agrees({
    "stands in a computed key": `var x = "outer";
function f({ [eval("var x = 'inner'")]: i }) { print(x); return i; }
print(f({ undefined: 3 })); print(f.length); print(attempt(() => f()));`,
    "stands in a pattern's default, between other parameters": `var x = "outer";
function f(a, { b: i = eval("var x = 'inner'") }, { c }, d = () => x, [e] = [c]) {
  return [x, a, i, c, d(), e, arguments.length].join();
}
print(f(1, {}, { c: 5 })); print(f.length); print(f(1, { b: 3 }, { c: 5 }, undefined, "q"));`,
    "is seen by closures of an earlier pattern once it ran": `var x = "outer";
var f = ({ y = () => x }, { b: i = eval("var x = 'inner'") }) => y();
print(f({}, {})); print(f.length); print(f({}, { b: 3 })); print(x);`,
  });
});

describe("#9742 an eval in a parameter whose name the body binds too", () => {
  const f = (body: string, name = "z") =>
    `const f = (p = eval("var ${name} = 'param'"), q = () => ${name}) => { ${body} print(q()); };
f(); print(attempt(() => f(1)));`;
  agrees({
    "by a var": f(`var z = "local"; print(z);`),
    "by a var that starts undefined": `const f = (p = eval("var z = 'param'")) => { var z; print(z); z = 4; print(z); };
f(); f(7);`,
    "by a function": f("function z() {} print(typeof z);"),
    "by a let that it writes": f("let z = 3; z++; print(z);"),
    "by a var, beside a let of the script": `let z = "o"; ${f(`var z = "local"; print(z);`)}`,
    "by a var named arguments": f(`var arguments = "local"; print(arguments);`, "arguments"),
    "by a function named arguments": f("function arguments() {} print(typeof arguments);", "arguments"),
    "where a later parameter has the name": `
const f = (p = eval("var arguments = 'param'"), q = () => arguments, arguments) => q();
print(attempt(() => f())); print(f(1)); print(f(1, undefined, 2));`,
  });
});

describe("#9742 a parameter read before its binding", () => {
  agrees({
    "by a closure that runs later": `const f = (q = () => r, r = 1) => { print(q()); return q; };
print(f()()); function g(q = () => r, r) { return q(); } print(g(undefined, 3)); print(g()); print(g.length);`,
    "by a closure that runs too early, or by the default itself": `var r = "outer";
function f(q = () => r, w = q(), r = 4) { return q() + w; }
function g(q = r + 1, r = 4) { return q; }
print(attempt(() => f())); print(f(undefined, 1, 7)); print(attempt(() => g())); print(g(9));`,
    "by a pattern, with the arguments object": `
function f({ a = () => r }, r, s = [r, () => r]) { return a() + s[0] + s[1]() + arguments.length; }
print(f({}, 2)); print(attempt(() => f()));`,
    "by its own default": `var g = function (q = (n) => (n < 2 ? 1 : n * q(n - 1))) { return q(5); };
print(g()); print(attempt(() => { function h(q = typeof q) {} h(); }));`,
    "in a method, a constructor and an object's method": `
class A { constructor(q = () => r, r = 3) { this.k = q(); } m(q = () => r + this.k, r = 2) { return q(); } }
print(new A().m()); var o = { m(q = () => r, r = 2) { return q(); } }; print(o.m());`,
    "in a generator and an async function": `
function* g(q = () => r, r = 2) { yield q(); yield r; } print([...g()].join());
async function h(q = () => r, r = 2) { await 1; return q(); } h().then((v) => print(v));`,
    "a rest parameter": `function f(q = () => r, ...r) { return q().length; } print(f(undefined, 1, 2)); print(f());`,
  });
});

describe("#9742 a tagged template in a text that runs as code", () => {
  const SEEN = "var seen = []; function tag(t, x) { seen.push(t); return t[0] + x; }\n";
  const rows: Record<string, string> = {
    "has an object for each run of the text": `
for (let a = 0; a < 2; a++) eval("(function () { for (let b = 0; b < 2; b++) { tag\`\${a}\${b}\`; } })()");
print([seen[0] === seen[1], seen[1] === seen[2], seen[2] === seen[3]].join());
print([Object.isFrozen(seen[0]), Object.isFrozen(seen[0].raw), Object.getOwnPropertyNames(seen[0])].join());`,
    "nests, and runs in the global scope too": `
for (let a = 0; a < 2; a++) { print(eval("tag\`x\${tag\`y\${a}\`}\`")); print((0, eval)("tag\`w\${1, 2}\`")); }
print(new Set(seen).size);`,
    "in an eval of the text's own": `eval('for (var i = 0; i < 2; i++) eval("tag\`x\`")'); print(seen[0] === seen[1]);
for (var j = 0; j < 2; j++) print(eval('"use strict"; tag\`\\\\unope\`')); print(seen.length);`,
    "keeps the this of the tag, and the arguments of a new": `
var k = { tag(t) { seen.push(t); return function (u) { seen.push(u); return this; }; } };
function C(x) { this.x = x; } function T() { return C; }
for (var i = 0; i < 2; i++) { eval("k.tag\`a\${(1, i)}\`"); eval("k.tag\`a\`\`b\${i}c\`"); print(eval("new T\`q\`(5)").x); }
print(new Set(seen).size);`,
    "leaves the text of its function": `
for (let a = 0; a < 2; a++) { var g = eval("(function () { return tag\`x\\\\u0041\`; })"); print(g()); print(g.toString()); }`,
    "in an arrow function, a method and an accessor": `
for (let a = 0; a < 2; a++) {
  for (const text of ["(n) => tag\`a\${n}\`", "n => tag\`b\${n}\`", "async (n) => tag\`c\${n}\`", "async n=>tag\`d\${n}\`",
    "({ m(n) { return tag\`e\${n}\`; } }).m", "({ async *m (n) { yield tag\`f\${n}\`; } }).m",
    "Object.getOwnPropertyDescriptor({ get x() { return tag\`g\${1}\`; } }, 'x').get"]) {
    const g = eval(text); print(g.toString()); const made = g(1); g(2); if (made.next) { made.next(); g(2).next(); }
  }
}
print(seen.length); print(new Set(seen).size);`,
    "in a class": `
for (let a = 0; a < 2; a++) {
  const C = eval("(class { static s(n) { return tag\`a\${n}\`; } constructor() { this.x = tag\`b\${1}\`; } m() { return tag\`c\${2}\`; } f = tag\`d\${3}\`; })");
  const c = new C(); new C(); print([C.s(1), c.x, c.m(), c.f].join());
  print(C.toString()); print(C.s.toString()); print(c.m.toString());
}
print(new Set(seen).size);`,
    "in an eval of a field, which runs for each instance": `
class C { f = eval("tag\`a\${1}\`"); } print(new C().f); new C(); print(seen[0] === seen[1]);`,
    "in a method with a computed name": `
for (let a = 0; a < 2; a++) { const o = eval("({ ['m'](n) { return tag\`a\${n}\`; } })"); print(o.m(1)); print(o.m.toString()); }`,
    "in a text of Function": `var make = () => new Function("tag", "b", "return tag\`h\${b}t\`");
var f = make(), g = make(); print(f(tag, 1)); f(tag, 2); g(tag, 3);
print([seen[0] === seen[1], seen[1] === seen[2], f.length, f.name].join());
print(f.toString().split("\\n").join("|"));`,
  };
  rows["untagged, in a text of Function that calls the script's own"] = `
var f = new Function("b", "return own(\`h\${b}t\`); // \`"); print(f(1)); function own(x) { return x + "!"; }
print(new Function("b = \`d\`", "return own(b)")());`;
  describe("in sloppy code", () => agrees(rows, SEEN));
  describe("in strict code", () => agrees(rows, `"use strict";\n${SEEN}`));
});

describe("#9742 a String object's iterator", () => {
  agrees({
    "is read by a key the program computes": `function read(o, key) { return o[key]; }
var o = Object("st"), made = read(o, Symbol.iterator).call(o); print(made.next().value); print([...made].join());`,
  });
});
