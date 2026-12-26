// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9735) What the last single test262 files of the parity list need, each against node.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { modulesPrint, modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

/** `show(…)` prints its arguments on one line, `error(run)` the name of the error that `run` throws. */
const SHOW = `function show() { print(Array.prototype.map.call(arguments, String).join(" ")); }
function error(run) { try { run(); return "none"; } catch (e) { return e.name; } }
`;
const agrees = (body: string) => printsAsNode(SHOW + body);
const agreesInStrictCode = (body: string) =>
  agreesWithNode(`"use strict";\n${body}`, true, runnerOptions(), freshRealmOut);

describe("a class whose binding the program overwrites keeps its name inside", () => {
  it.each([
    [
      "a declaration of the script",
      `class C { method() { return C; } static s() { return typeof C; } }
var cls = C; C = null;
show(C, cls.prototype.method() === cls, cls.s());
class S { static a = S; static { this.b = S; S.c = 3; } static set() { S = 1; } m() { return () => S; } }
var s = S; S = 5;
show(s.a === s, s.b === s, s.c, new s().m()() === s, S, error(() => s.set()), S);
class X extends (class { b() { return 1; } }) { m() { return X; } b() { return super.b() + (X.k || 0); } }
X.k = 4; const x = new X(); X = undefined; show(x.b(), x.m() === x.constructor, typeof X);`,
    ],
    [
      "a named class expression and a nested declaration",
      `var D = class C { probe() { return C; } modify() { C = null; } };
var cls = D; D = null;
show(cls.prototype.probe() === cls, error(() => cls.prototype.modify()));
(function () {
  class C { probe() { return C; } modify() { C = null; } }
  var cls = C; C = null;
  show(C, cls.prototype.probe() === cls, error(() => cls.prototype.modify()));
})();`,
    ],
    [
      "a declaration in a loop, and one read before it",
      `function outer() {
  for (var i = 0, out = []; i < 2; i++) {
    class T { me() { return T; } static me = T; }
    out.push(T); T = i; out.push(T);
  }
  return out;
}
var o = outer();
show(o[0].prototype.me() === o[0], o[2].prototype.me() === o[2], o[2].me === o[2], o[0] !== o[2], o[1], o[3]);
function early() { var f = () => E; class E { m() { return E; } } var e = E; E = 7; return [f(), e.prototype.m() === e]; }
show(early());`,
    ],
  ])("%s", (_what, body) => agrees(body), 240_000);
});

describe("RegExp.prototype.compile and the legacy static properties", () => {
  // Node (V8) looks at no receiver here, which the proposal "Legacy RegExp features" asks for.
  it(
    "compile serves a RegExp of RegExp itself alone",
    () =>
      prints(
        `${SHOW}var r = /a/g; show(r.compile("b", "i") === r, r.source, r.flags);
class S extends RegExp {}
var n = new RegExp("x"), s = new S("x"), t = Reflect.construct(RegExp, ["q"], S), u = Reflect.construct(RegExp, ["q"]);
function tryIt(x) { try { return x.compile("z") === x && x.source; } catch (e) { return e.name; } }
show(tryIt(n), tryIt(s), tryIt(t), tryIt(u), tryIt(RegExp("m")), tryIt(new RegExp(/k/)));
var log = 0;
show(error(() => RegExp.prototype.compile.call(s, { toString() { log++; return "a"; } })), log);
Object.setPrototypeOf(n, S.prototype); show(tryIt(n)); show("abc".split(/b/).length, s.test("x"));`,
        ["true b i", "z TypeError TypeError z z z", "TypeError 0", "z", "2 true"],
      ),
    240_000,
  );

  it(
    "Reflect.get of RegExp.$1 looks at its receiver",
    () =>
      prints(
        `${SHOW}class S extends RegExp {}
/(.)(.)/.exec("ab");
for (var i = 1; i <= 3; i++) {
  var p = "$" + i;
  show(error(() => Reflect.get(RegExp, p, S)), Reflect.get(RegExp, p), RegExp[p]);
}`,
        ["TypeError a a", "TypeError b b", "TypeError  "],
      ),
    240_000,
  );

  it(
    "a count past the longest string is no bound",
    () =>
      agrees(`function t(p, f, s) { return new RegExp(p, f).test(s); }
show(t("b{9007199254740991}", "", "a"), t("^b{0,9007199254740991}c", "", "bbc"), t("(?:(a)b){9999999999,}|c", "", "abc"));
show(t("^b{2,99999999999}?$", "", "bbbb"), t("^b{2,99999999999}$", "i", "b"), t("x{536870911999}|\\\\1(q)", "", "q"));
show(t("(?<=b{0,9999999999999})c", "", "c"), t("(?!a{9999999999})a", "", "a"), t("a{3,99999999999999}", "", "aa"));
show(/b{9007199254740991}/.test("a"), /^b{0,9007199254740991}c/.test("bbc"), /(b){9007199254740991}|(c)/.exec("bbc").length);`),
    240_000,
  );
});

describe("Function.prototype and the functions of texts", () => {
  it(
    "lists its names, and arguments and caller are deleted and defined again",
    () =>
      agrees(`var names = Object.getOwnPropertyNames(Function.prototype);
show(names.length, names.indexOf("name") - names.indexOf("length"));
function isDeleted(o, key) { delete o[key]; return !Object.prototype.hasOwnProperty.call(o, key); }
["arguments", "caller"].forEach((key) => {
  var d = Object.getOwnPropertyDescriptor(Function.prototype, key);
  show(error(() => Function.prototype[key]), error(() => { Function.prototype[key] = 1; }));
  show(isDeleted(Function.prototype, key), Function.prototype[key], Math.max[key]);
  Object.defineProperty(Function.prototype, key, d);
  show(error(() => Function.prototype[key]));
});
show(error(() => Function.prototype.arguments), error(() => { Function.prototype.arguments = 1; }));
show(delete Function.prototype.arguments, Function.prototype.arguments);`),
    240_000,
  );

  it(
    "a text that returns eval, in a strict script",
    () =>
      agreesInStrictCode(`var out = "", names = ["eval", "(eval)", "isNaN"];
for (var i = 0; i < 3; i++) { var f = new Function("return " + names[i]), v = f(); out += typeof v + (v === eval) + f; }`),
    240_000,
  );

  it(
    "a class without a name that extends Function",
    () =>
      agrees(`const Sub = class extends Function {};
const sub = new Sub();
show(sub instanceof Sub, sub instanceof Function, sub(), sub.name, sub.length, Sub.name, Sub);
const S2 = class extends Function { m() { return 7; } }, s2 = new S2("a", "return a * 2");
show(s2(4), s2.m(), S2.name, S2.length);
const A = class extends Function { static self() { return A; } };
show(A.self() === A);
const Z = class extends Function { static f = error(() => eval("Z")); }; show(Z.f);`),
    240_000,
  );
});

describe("writes to a name that nothing declares", () => {
  it(
    "make a property of the global object",
    () =>
      agrees(`function M() {}
A1 = new M(); A1.prop = 1; delete A1.prop; show(A1.prop, typeof A1);
A2 = {}; A2.prop = 1; show(A2.prop);
function f() { B1 = {}; B1.q = 2; } f(); show(B1.q, error(() => { C1.z = 1; }));`),
    240_000,
  );

  // Node (V8) looks the name up after the right side, which is not the specification's order.
  it("throw in strict code, also where the right side made the property", async () => {
    await agreesInStrictCode(
      `var out = "";
try { undeclared = 1; } catch (e) { out += e.name; }`,
    );
    await agreesWithNode(
      `"use strict"; var out; try { other = (globalThis.other = 5); out = "none"; } catch (e) { out = e.name + other; }`,
      true,
      runnerOptions(),
      () => "ReferenceError5",
    );
  }, 240_000);
});

describe("modules", () => {
  it(
    "a default function without a name, a generator and constants, imported by the module itself",
    () =>
      modulesPrintAsNode({
        "entry.mjs": `import f, { g as generator, c as self, C as Own } from "./entry.mjs";
import h from "./dep.mjs";
console.log(f(), f.name, h(), h.name);
export default function () { return 23; }
console.log(generator().next().value, typeof g);
export function* g() { yield 7; }
g = 3; console.log(g, generator);
try { typeof self; console.log("no"); } catch (e) { console.log(e.name); }
export const c = 5; console.log(self);
try { c = 6; } catch (e) { console.log(e.name, c); }
try { typeof Own; console.log("no"); } catch (e) { console.log(e.name); }
export class C {} console.log(Own === C);
C = 1; console.log(Own, C);`,
        "dep.mjs": `export default function () { return 1; }`,
      }),
    240_000,
  );

  it(
    "an exported async function",
    () =>
      modulesPrintAsNode({
        "entry.mjs": `import A from "./entry.mjs";
A().then((v) => console.log(v));
export default async function A2() { return 9; }`,
      }),
    240_000,
  );

  // Node (V8) calls the name ambiguous; ResolveExport (step 8.d.ii) takes the same module and binding for one.
  it(
    "one namespace that two star exports lead to",
    () =>
      modulesPrint(
        {
          "entry.mjs": `import { ns } from "./both.mjs"; import { ns as one } from "./one.mjs"; console.log(ns.x, ns === one);`,
          "both.mjs": `export * from "./one.mjs"; export * from "./two.mjs";`,
          "one.mjs": `export * as ns from "./leaf.mjs";`,
          "two.mjs": `import * as ns from "./leaf.mjs"; export { ns };`,
          "leaf.mjs": `export const x = 4;`,
        },
        ["4 true"],
      ),
    240_000,
  );
});

it("await, async and let spelled with an escape are names or errors as the grammar says", async () => {
  await prints(
    `var out = [];
for (var i = 0, \\u0061sync = 0; i < 1; i++) out.push(\\u0061sync);
for (\\u0061sync of [7]) ; out.push(\\u0061sync);
var l\\u0065t = 1; l\\u0065t
a = 5; out.push(a); print(out.join());
print("end");`,
    ["0,7,5", "end"],
  );
  for (const source of [
    "for (async of [7]) ;",
    `"use strict"; implements;`,
    `"use strict"; l\\u0065t = 1;`,
    "const { l\\u0065t } = {};",
    "let [[let]] = [[]];",
    "export function f() { return await in {}; }",
  ]) {
    const { success } = await compile(source, { target: "standalone", fileName: "t.js", allowJs: true });
    expect(success, source).toBe(false);
  }
}, 240_000);
