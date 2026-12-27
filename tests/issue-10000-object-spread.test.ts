// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10000) `{ ...source }` of a plain object is one pass over its table, and answers as the specified steps do. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

/** Bodies that return a text; each is a function of one program. */
const BODIES: Record<string, string> = {
  "no property": `return show({ ...{} }) + show({ ...Object.create(null) });`,
  "every kind of value": `const o = { a: undefined, b: null, c: "x", d: true, e: -0, f: 1.5, g: 70000000000, h: [1] }; const c = { ...o }; return show(c) + (c.h === o.h);`,
  "neither changes the other": `const a = { x: 1, y: 2 }; const b = { ...a }; a.x = 5; b.y = 6; delete a.y; b.z = 7; return show(a) + show(b) + (a === b);`,
  "properties before and after": `const a = { x: 1, y: 2 }; return show({ x: 0, w: 9, ...a }) + show({ ...a, x: 3, z: 4 }) + show({ ...a, y: 5, ...{ z: 1, x: 8 } });`,
  "the same object twice": `const a = { x: 1, y: 2 }; const b = { ...a, ...a, k: 1 }; return show(b);`,
  "state step by step": `let s = { n: 0, list: "" }; for (let i = 0; i < 20; i++) s = { ...s, n: s.n + i, ["k" + (i % 5)]: i }; return show(s);`,
  "indices and names": `const a = { b: 1, 2: "two", a: 3, 1: "one" }; return show({ ...a }) + show({ ...a, 0: "zero" });`,
  Symbols: `const s = Symbol("s"); const c = { ...{ a: 1, [s]: 2, b: 3 } }; return show(c) + c[s] + Object.getOwnPropertySymbols(c).length;`,
  "deleted and made again": `const o = { a: 1, b: 2, c: 3 }; delete o.a; const s = show({ ...o }); o.a = 4; return s + show({ ...o });`,
  "many deleted": `const o = {}; for (let i = 0; i < 50; i++) o["p" + i] = i; for (let i = 0; i < 50; i += 3) delete o["p" + i]; const c = { ...o }; c.p0 = "new"; return show(c) + c.p1 + c.p3 + c.p49;`,
  "a getter that changes the object": `const o = { a: 1, get b() { delete this.c; this.z = 9; return 2; }, c: 3, d: 4 }; const c = { ...o }; return show(c) + typeof Object.getOwnPropertyDescriptor(c, "b").get;`,
  "a setter alone": `const o = { a: 1, set b(v) {} }; return show({ ...o });`,
  "a getter of the target": `const o = { get a() { return "got"; }, ...{ a: 1 } }; return show(o) + typeof Object.getOwnPropertyDescriptor(o, "a").get;`,
  "not enumerable": `const o = { a: 1, b: 2 }; Object.defineProperty(o, "a", { enumerable: false }); return show({ ...o });`,
  "read-only becomes writable": `const o = Object.freeze({ a: 1, b: 2 }); const c = { ...o }; c.a = 3; c.n = 4; const d = Object.getOwnPropertyDescriptor(c, "b"); return show(c) + d.writable + d.configurable + Object.isFrozen(c) + Object.isExtensible(c);`,
  "prototypes stay behind": `function F() { this.own = 1; } F.prototype.shared = 2; const c = { ...new F() }; return show(c) + c.shared + (Object.getPrototypeOf(c) === Object.prototype);`,
  "a setter of Object.prototype": `let hits = 0; Object.defineProperty(Object.prototype, "zz", { set() { hits++; }, configurable: true }); const c = { ...{ zz: 1 } }; const s = show(c) + hits; delete Object.prototype.zz; return s;`,
  "an own __proto__": `const o = JSON.parse('{"__proto__": 5, "a": 1}'); const c = { ...o }; return show(c) + (Object.getPrototypeOf(c) === Object.prototype);`,
  "a prototype set in the literal": `const p = { q: 1 }; const c = { __proto__: p, ...{ a: 1 } }; return show(c) + c.q; `,
  "arrays, strings, functions": `const f = function () {}; f.k = 1; return show({ ...[3, , 5] }) + show({ ..."ab" }) + show({ ...f }) + show({ ...new String("xy") });`,
  "nothing to copy": `return show({ ...null }) + show({ ...undefined, a: 1 }) + show({ ...5 }) + show({ ...true });`,
  "a proxy": `let log = ""; const p = new Proxy({ a: 1, b: 2 }, { get(t, k) { log += String(k); return t[k]; }, ownKeys(t) { log += "keys"; return Reflect.ownKeys(t); } }); return show({ ...p }) + log;`,
  arguments: `function g(x) { x = 7; return show({ ...arguments }); } return g(1, 2);`,
  "many properties": `const o = {}; for (let i = 0; i < 300; i++) o["p" + i] = i; const c = { ...o, last: 1 }; for (let i = 0; i < 300; i++) c["q" + i] = i; return show(c) + c.p299 + c.q299;`,
  "without some": `const { a, ...rest } = { a: 1, b: 2, c: 3 }; return show(rest) + a;`,
  "lists of the copy": `const c = { ...{ b: 1, a: 2 }, c: 3 }; let s = ""; for (const k in c) s += k; return s + Object.keys(c).join() + JSON.stringify(c) + Object.values(c).join();`,
};

const names = Object.keys(BODIES);
const SOURCE = `function show(o) { let text = "{"; for (const k of Object.keys(o)) { const x = o[k]; text += k + ":" + typeof x + (Object.is(x, -0) ? "-0" : x) + ","; } return text + "}"; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${names.map((name, index) => `function body${index}() { ${BODIES[name]} }`).join("\n")}`;
/** One program for all bodies: each call of `run` answers the hash of what the next body returns. */
const PROGRAM = `${SOURCE}
const bodies = [${names.map((_, index) => `body${index}`).join()}];
let at = 0;
export function run() { return numberOf(bodies[at++]()); }`;
/** What the calls of `run` answer in the JS engine. */
const EXPECTED = names.map((_, index) => expectedNumber(PROGRAM.replace("at = 0", `at = ${index}`)));

/** Copying a namespace reads its bindings, one of which has no value yet. */
const NAMESPACE = `import * as self from "./main.js";
let result = 0;
try { ({ ...self }); } catch (error) { result = error instanceof ReferenceError ? 7 : 9; }
export let late = 1;
export function run() { return result * 10 + Object.keys({ ...self }).length; }`;

describe.each<Backend>(["wasmgc", "linear"])("#10000 a copy of an ordinary object (%s)", (backend) => {
  const answers = buildNumberProgram(PROGRAM, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);

  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await answers)[index]).toBe(EXPECTED[index]);
  });

  it("a module namespace with a binding before its declaration", async () => {
    expect((await buildNumberProgram(NAMESPACE, backend)).value).toBe(72);
  });
});

/** Objects that have no table (`compact-records.ts`, `wide-records.ts`), and copies of them. */
const COPIES = `
var out = "";
function put(v) { out += String(v) + ";"; }
function show(o) { var s = []; for (var k in o) s.push(k + "=" + o[k]); put(s.join()); }
function copy(o) { return { ...o }; }
function Pair(a, b) { this.a = a; this.b = b; }
Pair.prototype.sum = function () { return this.a + this.b; };
function Row() { for (var i = 0; i < 12; i++) this["f" + i] = i; }
for (var round = 0; round < 4; round++) {
  var p = make("pair", round, 2), r = make("row"), list = [p, r, { a: 1 }, {}, copy(p), copy(r)];
  for (var i = 0; i < list.length; i++) {
    var c = copy(list[i]);
    show(c); show(list[i]);
    c.a = "new"; c.more = i; c["k" + i] = i; list[i].b = "old"; delete list[i].f3;
    show(c); show(list[i]); show(copy(list[i])); show({ ...c, a: 5 }); show({ __proto__: p, ...c });
  }
  put(p.sum()); put(typeof copy(p).sum); put(Object.keys(copy(r)).join()); put(p.a);
  var child = Object.create(copy(p)); put(child.a); child.a = 8; show(copy(child));
}
`;
const RECORDS: readonly (readonly [string, string])[] = [
  [
    "__create_compact_record",
    `"use strict"; function make(which, a, b) { return which === "pair" ? new Pair(a, b) : new Row(); } ${COPIES} put("caller");`,
  ],
  [
    "__create_wide_record",
    `"use strict"; (function (o) { ${Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ")} delete o.wide0; })({});
var makers = { pair: function () { return Pair; }, row: function () { return Row; } };
function make(which, a, b) { return new (makers[which]())(a, b); } ${COPIES}`,
  ],
];

describe("#10000 a program that copies objects keeps its records", () => {
  it.each(RECORDS)(
    "%s",
    async (creates, source) => {
      const { wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(watFunctionNames(wat!)).toContain(creates);
      await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
    },
    300_000,
  );
});
