// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9124) A for-in compares a key only with those of the objects before it on the prototype chain. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

/** Declarations, and a body that returns a text; the program answers a number for it. */
const PROGRAMS: Record<string, readonly [declarations: string, body: string]> = {
  "own keys alone": [``, `const o = { b: 1, a: 2, 3: 0, 1: 0 }; delete o.a; o.a = 4; return keys(o);`],
  "an inherited key of the same name": [
    ``,
    `const o = Object.create({ a: 1, b: 2, c: 3 }); o.b = 1; o.d = 2; return keys(o);`,
  ],
  "a hidden key hides an inherited one": [
    ``,
    `const o = Object.create({ a: 1, b: 2 }); Object.defineProperty(o, "a", { value: 1, enumerable: false }); return keys(o);`,
  ],
  "three levels": [
    ``,
    `const top = { x: 1, y: 2 }; const middle = Object.create(top); middle.y = 1; middle.z = 1; const o = Object.create(middle); o.z = 1; o.x = 1; o.w = 1; return keys(o);`,
  ],
  "a key of Object.prototype": [
    `Object.prototype.extra = 1;`,
    `return keys({ a: 1, extra: 2 }) + "|" + keys({ b: 1 });`,
  ],
  "an array": [`Array.prototype.more = 1;`, `const a = [5, 6]; a.name = 1; return keys(a);`],
  "many keys": [
    ``,
    `const o = {}; for (let i = 0; i < 20000; i++) o["k" + i] = i; let n = 0; for (const k in o) n += o[k]; return "" + n;`,
  ],
};

const HELPERS = `function keys(o) { let text = ""; for (const k in o) text += k + ","; return text; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }`;

describe.each<Backend>(["wasmgc", "linear"])("#9124 the keys of a for-in (%s)", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, [declarations, body]) => {
    const source = `${declarations}\n${HELPERS}\nfunction body() { ${body} }\nexport function run() { return numberOf(body()); }`;
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
