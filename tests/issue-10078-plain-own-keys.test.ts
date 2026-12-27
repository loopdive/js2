// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10078) `Object.keys` reads the names of a plain object off its table, those of a compact record off its shape. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram } from "./helpers/number-programs.js";
import { LARGE_PROTOTYPE, textBodies } from "./helpers/value-list-programs.js";

/** Objects of three fields or more from a constructor start as compact records, except in a program with a Proxy (`VARIANTS`). */
const PRELUDE = `const keys = (o) => { const k = Object.keys(o); return k.length + ":" + k.join() + ";"; };
function Item(a) { this.type = "Item"; this.start = a; this.end = 3; }
function Seven() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; this.e = 5; this.f = 6; this.g = 7; }
function Index(a) { this.b = a; this["2"] = "two"; this["0"] = "zero"; this["01"] = "text"; this.a = 1; }`;

const BODIES: Record<string, string> = {
  "no property": `return keys({}) + keys(Object.create(null));`,
  "indices before names": `return keys({ b: 1, 2: "two", a: 3, 1: "one" }) + keys(new Index(5));`,
  "names that look like indices": `const o = { x: 1 }; o["-1"] = 2; o["01"] = 3; o["4294967295"] = 4; o["4294967294"] = 5; return keys(o);`,
  "a Symbol is not listed": `const o = new Item(1); o[Symbol("s")] = 2; o.last = 3; return keys({ a: 1, [Symbol("s")]: 2, b: 3 }) + keys(o);`,
  "deleted and made again": `let s = ""; for (const o of [{ type: 1, b: 2, c: 3 }, new Item(1)]) { delete o.type; s += keys(o); o.type = 4; s += keys(o); } return s;`,
  "getters are listed, not called": `let calls = 0; const o = { a: 1, get b() { calls++; return 2; }, set c(v) {}, d: 4 }; const i = new Item(1); Object.defineProperty(i, "g", { enumerable: true, get() { calls++; return 5; } }); return keys(o) + keys(i) + calls;`,
  "not enumerable": `let s = ""; for (const o of [{ type: 1, b: 2 }, new Item(1)]) { Object.defineProperty(o, "type", { enumerable: false }); s += keys(o); Object.defineProperty(o, "type", { enumerable: true }); s += keys(o); } return s;`,
  "frozen, sealed, closed": `return keys(Object.freeze({ b: 1, a: 2 })) + keys(Object.seal(new Item(1))) + keys(Object.preventExtensions({ b: 3 }));`,
  "inherited names": `const o = new Item(1); Object.setPrototypeOf(o, { inherited: 1 }); return keys(o) + keys(Object.create({ a: 1 }));`,
  "arrays, strings and functions": `const a = [3, , 5]; a.k = 7; function f() {} f.x = 1; return keys(a) + keys([]) + keys("abc") + keys(new String("xy")) + keys(f) + keys(5) + keys(new Uint8Array(2)) + keys(new Date(0)) + keys(/x/) + keys(new Error("e"));`,
  "built-ins": `return keys(Math) + keys(Object.prototype) + keys(Array.prototype) + keys(JSON);`,
  "undefined and null": `let s = ""; for (const x of [undefined, null]) try { Object.keys(x); } catch (e) { s += e instanceof TypeError; } return s;`,
  "many properties": `const o = {}; for (let i = 0; i < 300; i++) o["p" + i] = i; return keys(o);`,
  "as many as fit inline, and more": `const o = new Seven(); let s = keys(o); for (const k of ["h", "i", "j"]) { o[k] = 8; s += keys(o); } return s;`,
  "listed, changed and listed again": `const o = new Item(1); const k = Object.keys(o); o.start = 2; o.more = 3; k.push("own"); k[0] = "changed"; return k.join() + keys(o) + o.type + o.start + o.more;`,
  "the list is an ordinary array": `const k = Object.keys({ a: 1, b: 2 }); k.push("c", "d"); const s = k.join() + k.pop() + k.shift(); k.length = 1; k[3] = "x"; return s + k.join() + k.length + (2 in k) + keys(k) + Array.isArray(k);`,
  "the names find their values": `const o = new Item(7); o["x" + 1] = 8; let s = ""; for (const k of Object.keys(o)) s += k + "=" + o[k] + typeof k + (k === "type") + ","; return s;`,
  "in a text of JSON": `return JSON.stringify([new Item(1), { b: 1, get a() { return 2; }, 0: 3 }, new Seven()]);`,
  "names, values and entries agree": `const o = new Item(1); return keys(o) + Object.values(o).join() + Object.entries(o).join() + Object.getOwnPropertyNames(o).join();`,
};

/** All programs of this file compile at once. */
const COMPILE_TIMEOUT = 180_000;

const PROXY = `const o = new Item(1); let s = ""; const p = new Proxy(o, { ownKeys(t) { s += "K"; return Reflect.ownKeys(t).reverse(); }, getOwnPropertyDescriptor(t, k) { s += "D"; return Reflect.getOwnPropertyDescriptor(t, k); } }); return keys(p) + s + keys(new Proxy({ a: 1 }, {}));`;

const VARIANTS: [string, Backend, ReturnType<typeof textBodies>][] = [
  ["wasmgc", "wasmgc", textBodies(BODIES, PRELUDE)],
  ["linear", "linear", textBodies(BODIES, PRELUDE)],
  ["wasmgc, a large prototype", "wasmgc", textBodies(BODIES, PRELUDE + LARGE_PROTOTYPE)],
  ["wasmgc, a Proxy", "wasmgc", textBodies({ ...BODIES, "a Proxy": PROXY }, PRELUDE)],
];

/** Listing the names of a namespace asks for its bindings, one of which has no value yet. */
const NAMESPACE = `import * as self from "./main.js";
let result = 0;
try { Object.keys(self); } catch (error) { result = error instanceof ReferenceError ? 7 : 9; }
export let late = 1;
export function run() { return result * 10 + Object.keys(self).length; }`;

describe.each(VARIANTS)("#10078 the names of an ordinary object (%s)", (_, backend, { names, expected, answers }) => {
  const compiled = answers(backend);

  it.each(names)("%s", { timeout: COMPILE_TIMEOUT }, async (name) => {
    const index = names.indexOf(name);
    expect((await compiled)[index]).toBe(expected[index]);
  });
});

it.each<Backend>(["wasmgc", "linear"])(
  "#10078 a namespace with a binding before its declaration (%s)",
  async (backend) => {
    expect((await buildNumberProgram(NAMESPACE, backend)).value).toBe(72);
  },
);
