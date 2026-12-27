// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9968) `Object.values` of a plain object, and what a for-of asks a usual array, are answered without the general steps. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

/** Bodies that return a text; each is a function of one program. */
const BODIES: Record<string, string> = {
  "no property": `return list({}) + "|" + list(Object.create(null));`,
  "every kind of value": `return list({ a: undefined, b: null, c: "x", d: true, e: -0, f: 1.5, g: 70000000000 });`,
  "indices before names": `return list({ b: 1, 2: "two", a: 3, 1: "one" });`,
  "names that look like indices": `const o = { x: 1 }; o["-1"] = 2; o["01"] = 3; o["4294967295"] = 4; return list(o);`,
  "a Symbol is not listed": `return list({ a: 1, [Symbol("s")]: 2, b: 3 });`,
  "deleted and made again": `const o = { a: 1, b: 2, c: 3 }; delete o.a; const s = list(o); o.a = 4; return s + "|" + list(o);`,
  "a getter that changes the object": `const o = { a: 1, get b() { delete this.c; this.z = 9; return 2; }, c: 3, d: 4 }; return list(o) + "|" + list(o);`,
  "not enumerable": `const o = { a: 1, b: 2 }; Object.defineProperty(o, "a", { enumerable: false }); return list(o);`,
  "defined again": `const o = { a: 1, b: 2 }; Object.defineProperty(o, "a", { value: 8 }); const s = list(o); Object.defineProperty(o, "b", { get() { return 11; } }); return s + "|" + list(o);`,
  "frozen, sealed, closed": `return list(Object.freeze({ b: 1, a: 2 })) + "|" + list(Object.seal({ b: 1 })) + "|" + list(Object.preventExtensions({ b: 3 }));`,
  "an instance with a prototype's names": `function F() { this.own = 1; } F.prototype.shared = 2; return list(new F());`,
  "arrays and strings": `const a = [3, , 5]; a.k = 7; return list(a) + "|" + list("abc") + "|" + list(new String("xy")) + "|" + list([]);`,
  "many properties": `const o = {}; for (let i = 0; i < 300; i++) o["p" + i] = i; return list(o);`,
  "the list is an ordinary array": `const v = Object.values({ a: 1, b: 2 }); v.push(3); v.push(4, 5); const s = v.join() + v.pop() + v.shift(); v.length = 1; v[4] = 6; return s + v.join() + v.length + (2 in v) + Object.keys(v).join();`,
  "an empty list grows": `const v = Object.values({}); v.push("a"); v[1] = "b"; return v.join() + v.length;`,
  "undefined and null": `let s = ""; for (const x of [undefined, null]) try { Object.values(x); } catch (e) { s += e instanceof TypeError; } return s;`,
  "an array that changes in its loop": `const a = [1, 2, 3], b = [1, 2, 3, 4]; let s = ""; for (const x of a) { s += x; if (x < 3) a.push(x + 10); } for (const x of b) { s += x; b.pop(); } return s;`,
  "holes and places past the elements": `const a = [1, , 3], b = [1, 2]; b.length = 4; return each(a) + each(b);`,
  "an array with more than its length": `const a = [1, 2]; a.tag = 1; const b = [3]; b[Symbol.iterator] = function* () { yield "own"; }; return each(a) + each(b);`,
  "another prototype": `const a = [1]; Object.setPrototypeOf(a, { *[Symbol.iterator]() { yield "proto"; } }); return each(a);`,
  "another iterator of all arrays": `const old = Array.prototype[Symbol.iterator]; Array.prototype[Symbol.iterator] = function* () { yield "p" + this.length; }; const s = each([1, 2]); Array.prototype[Symbol.iterator] = old; return s + each([1, 2]);`,
  "another next of all arrays": `const p = Object.getPrototypeOf([][Symbol.iterator]()), old = p.next; p.next = function () { const r = old.call(this); if (!r.done) r.value += "n"; return r; }; const s = each([1, 2]); p.next = old; return s + each([1, 2]);`,
};

const names = Object.keys(BODIES);
const SOURCE = `function each(o) { let text = ""; for (const x of o) text += x + ","; return text; }
function list(o) { let text = ""; const values = Object.values(o); for (let i = 0; i < values.length; i++) { const x = values[i]; text += typeof x + (Object.is(x, -0) ? "-0" : x) + ","; } return text; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${names.map((name, index) => `function body${index}() { ${BODIES[name]} }`).join("\n")}`;
/** One program for all bodies: each call of `run` answers the hash of what the next body returns. */
const PROGRAM = `${SOURCE}
const bodies = [${names.map((_, index) => `body${index}`).join()}];
let at = 0;
export function run() { return numberOf(bodies[at++]()); }`;
/** What the calls of `run` answer in the JS engine. */
const EXPECTED = names.map((_, index) => expectedNumber(PROGRAM.replace("at = 0", `at = ${index}`)));

/** Listing the values of a namespace reads its bindings, one of which has no value yet. */
const NAMESPACE = `import * as self from "./main.js";
let result = 0;
try { Object.values(self); } catch (error) { result = error instanceof ReferenceError ? 7 : 9; }
export let late = 1;
export function run() { return result * 10 + Object.values(self).length; }`;

describe.each<Backend>(["wasmgc", "linear"])("#9968 the values of an ordinary object (%s)", (backend) => {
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
