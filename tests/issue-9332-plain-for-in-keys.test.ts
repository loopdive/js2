// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9332) A for-in over an ordinary object that inherits nothing enumerable lists its names without the general walk. */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

/** Bodies that return a text; each is a function of one program. */
const BODIES: Record<string, string> = {
  "no keys": `return keys({}) + "|" + keys(Object.create(null));`,
  "names in creation order": `return keys({ c: 1, a: 2, b: 3 });`,
  "literal names that resemble indices": `return keys({ a: 1, "01": 2, "-0": 3, "4294967295": 4, "": 5, "1.0": 6 });`,
  "indices at both ends of the range": `return keys({ a: 1, "4294967294": 2, b: 3, "0": 4, "01": 5 });`,
  "collisions, a hidden name and a symbol": `const o = { a: 1, i: 2, q: 3 }; const s = keys(o); Object.defineProperty(o, "i", { enumerable: false }); o[Symbol()] = 4; const t = keys(o); delete o.a; o.a = 5; return s + "|" + t + "|" + keys(o);`,
  "hidden index becomes visible": `const o = { a: 1, "1": 2, b: 3 }; Object.defineProperty(o, "1", { enumerable: false }); const s = keys(o); Object.defineProperty(o, "1", { enumerable: true }); return s + "|" + keys(o);`,
  "indices before names": `return keys({ b: 1, 2: 1, a: 1, 1: 1 });`,
  "a Symbol is not listed": `return keys({ a: 1, [Symbol("s")]: 1, b: 1 });`,
  "deleted and made again": `const o = { a: 1, b: 2, c: 3 }; delete o.b; o.d = 1; o.b = 4; return keys(o);`,
  "few left of many": `const o = {}; for (let i = 0; i < 60; i++) o["k" + i] = i; for (let i = 0; i < 58; i++) delete o["k" + i]; return keys(o);`,
  "one name made again and again": `const o = { a: 1, b: 2 }; for (let i = 0; i < 100; i++) { delete o.a; o.a = i; } return keys(o);`,
  "not enumerable, then enumerable": `const o = { a: 1 }; Object.defineProperty(o, "h", { value: 1, configurable: true }); o.b = 2; const s = keys(o); Object.defineProperty(o, "h", { enumerable: true }); return s + "|" + keys(o);`,
  "an accessor": `return keys({ a: 1, get b() { return 1; }, c: 3 });`,
  "frozen, sealed, closed": `return keys(Object.freeze({ b: 1, a: 2 })) + "|" + keys(Object.seal({ b: 1, a: 2 })) + "|" + keys(Object.preventExtensions({ b: 1, a: 2 }));`,
  "an instance of a class": `class A { constructor() { this.x = 1; } m() {} } class B extends A { constructor() { super(); this.y = 1; } } return keys(new A()) + "|" + keys(new B());`,
  "a prototype with enumerable names": `function F() { this.own = 1; } F.prototype.shared = 2; return keys(new F());`,
  "a deep enumerable name": `const o = Object.create(Object.create(Object.create({ deep: 1 }))); o.a = 1; return keys(o);`,
  "parents without a prototype": `const p = Object.create(null); const o = Object.create(p); o.a = 1; const s = keys(o); p.z = 1; return s + "|" + keys(o);`,
  "a prototype set later": `const o = { a: 1 }; Object.setPrototypeOf(o, { late: 1 }); const s = keys(o); Object.setPrototypeOf(o, null); return s + "|" + keys(o);`,
  "an array as prototype": `const o = { a: 1 }; Object.setPrototypeOf(o, [7, 8]); return keys(o);`,
  "a string as prototype": `const o = { a: 1 }; Object.setPrototypeOf(o, new String("xy")); return keys(o);`,
  "changed on the way": `const o = { a: 1, b: 2, c: 3 }; let s = ""; for (const k in o) { s += k; delete o.b; o.z = 1; } return s;`,
  "a loop in a loop": `const o = { a: 1, b: 2 }; let s = ""; for (const k in o) for (const j in o) s += k + j; return s;`,
  "a name of Object.prototype comes and goes": `Object.prototype.extra = 1; const s = keys({ a: 1 }); delete Object.prototype.extra; return s + "|" + keys({ a: 1 });`,
  "a silent name of Object.prototype": `Object.defineProperty(Object.prototype, "silent", { value: 1, configurable: true }); const s = keys({ a: 1, silent: 2 }); delete Object.prototype.silent; return s;`,
};

const names = Object.keys(BODIES);
const SOURCE = `function keys(o) { let text = ""; for (const k in o) text += k + ","; return text; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${names.map((name, index) => `function body${index}() { ${BODIES[name]} }`).join("\n")}`;
const program = (index: number): string => `${SOURCE}\nexport function run() { return numberOf(body${index}()); }`;

/** Listing a namespace's names reads its bindings, one of which has no value yet. */
const NAMESPACE = `import * as self from "./main.js";
let result = 0;
try { for (const name in self) result = result * 10 + 1; } catch (error) { result += error instanceof ReferenceError ? 700 : 900; }
export let late = 1;
let listed = 0;
for (const name in self) listed += name.length;
export function run() { return result * 100 + listed; }`;

describe.each<any>(["wasmgc", "linear"])("#9332 the names of an ordinary object (%s)", (backend) => {
  it.each(names)("%s", async (name) => {
    const source = program(names.indexOf(name));
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  it("a module namespace with a binding before its declaration", async () => {
    expect((await buildNumberProgram(NAMESPACE, backend)).value).toBe(70007);
  });
});
