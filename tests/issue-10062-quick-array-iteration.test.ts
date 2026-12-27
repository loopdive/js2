// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10062) An array is iterated by its indices after one look at two kept property entries, until a program changes them. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

const SAVED = `const P = Array.prototype, I = Symbol.iterator, saved = Object.getOwnPropertyDescriptor(P, I);`;
const NEXT = `const N = Object.getPrototypeOf([][Symbol.iterator]()), saved = Object.getOwnPropertyDescriptor(N, "next");`;

/** Bodies that return a text; each is a function of one program, and puts back what it changes in the realm. */
const BODIES: Record<string, string> = {
  "usual arrays": `return each([]) + each([1]) + each([1, , 3]) + each(["a", undefined, null]);`,
  "an iterator assigned to all arrays": `${SAVED} let s = each([1, 2]); P[I] = function* () { yield "p" + this.length; }; s += each([1, 2]); P[I] = saved.value; return s + each([1, 2]);`,
  "an iterator defined as a getter": `${SAVED} let s = "", n = 0; Object.defineProperty(P, I, { configurable: true, get() { n++; return saved.value; } }); s += each([1, 2]) + [...[3]].length + n; Object.defineProperty(P, I, saved); return s + each([1, 2]) + n;`,
  "the iterator deleted and made again": `${SAVED} let s = each([1]); delete P[I]; try { each([1]); } catch (e) { s += e instanceof TypeError; } P[I] = function* () { yield "new"; }; s += each([1]); delete P[I]; Object.defineProperty(P, I, saved); return s + each([1]);`,
  "the iterator defined again as it was": `${SAVED} Object.defineProperty(P, I, { value: saved.value, writable: false }); const s = each([1, 2]); Object.defineProperty(P, I, saved); return s + each([3]);`,
  "an iterator that is no function": `${SAVED} let s = ""; for (const no of [undefined, null, 1]) { P[I] = no; try { each([1]); s += "none"; } catch (e) { s += e instanceof TypeError; } P[I] = saved.value; } return s + each([1]);`,
  "another next": `${NEXT} let s = each([1, 2]); N.next = function () { const r = saved.value.call(this); if (!r.done) r.value += "n"; return r; }; s += each([1, 2]) + [...[3]]; N.next = saved.value; return s + each([1, 2]);`,
  "a next defined as a getter": `${NEXT} let n = 0; Object.defineProperty(N, "next", { configurable: true, get() { n++; return saved.value; } }); const s = each([1, 2, 3]); Object.defineProperty(N, "next", saved); return s + n + each([4]) + n;`,
  "next deleted": `${NEXT} let s = each([1]); delete N.next; try { each([1]); } catch (e) { s += e instanceof TypeError; } Object.defineProperty(N, "next", saved); return s + each([1]);`,
  "an iterator changed inside the loop": `${SAVED} let s = ""; for (const x of [1, 2, 3]) { s += x; P[I] = function* () { yield "in"; }; } s += each([1]); P[I] = saved.value; return s + each([1]);`,
  "an iterator of its own": `const a = [1, 2]; let s = each(a); a[Symbol.iterator] = function* () { yield "own"; }; s += each(a); delete a[Symbol.iterator]; return s + each(a);`,
  "more than a length": `const a = [1, 2]; a.tag = 1; return each(a) + each(Object.freeze([4, 5])) + each(Object.assign([], { 5: 6 }));`,
  "other prototypes": `const a = [1], b = [2], c = [3]; Object.setPrototypeOf(a, { *[Symbol.iterator]() { yield "proto"; } }); Object.setPrototypeOf(b, null); Object.setPrototypeOf(c, Object.create(Array.prototype)); let s = each(a) + each(c); try { each(b); } catch (e) { s += e instanceof TypeError; } return s;`,
  "Array.prototype and what inherits from an array": `return each(Array.prototype) + each(Object.create([1, 2])) + each(function () { return arguments; }(7, 8));`,
  subclasses: `class A extends Array {} class B extends Array { *[Symbol.iterator]() { yield "b"; } } return each(A.of(1, 2)) + each(B.of(1, 2));`,
  "an array that changes in its loop": `const a = [1, 2, 3], b = [1, 2, 3, 4]; let s = ""; for (const x of a) { s += x; if (x < 3) a.push(x + 10); } for (const x of b) { s += x; b.pop(); } return s;`,
  "spreads, patterns and collections": `${SAVED} const all = (a) => { const [x, ...y] = a; return [...a, x, y.length, Math.max(...a), new Set(a).size, Array.from(a).length].join(); }; let s = all([1, 2, 2]); P[I] = function* () { yield 9; yield 8; }; s += "|" + all([1, 2, 2]); P[I] = saved.value; return s + "|" + all([1, 2, 2]);`,
  "leaving early": `let s = ""; const f = (a) => { for (const x of a) if (x > 1) return x; return 0; }; try { for (const x of [1, 2]) { s += x; throw s; } } catch (e) { s += "c" + e; } return s + f([1, 2, 3]) + f([1]);`,
  "other iterables": `return each("ab") + each(new Map([[1, 2]])) + each(new Set([3])) + each(new Uint8Array([4, 5])) + each((function* () { yield 6; })());`,
};

const names = Object.keys(BODIES);
/** One program for all bodies: each call of `run` answers the hash of what the next body returns. */
const PROGRAM = `function each(o) { let text = ""; for (const x of o) text += String(x) + ","; return text + ";"; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }
${names.map((name, index) => `function body${index}() { ${BODIES[name]} }`).join("\n")}
const bodies = [${names.map((_, index) => `body${index}`).join()}];
let at = 0;
export function run() { return numberOf(bodies[at++]()); }`;
/** What the calls of `run` answer in the JS engine. */
const EXPECTED = names.map((_, index) => expectedNumber(PROGRAM.replace("at = 0", `at = ${index}`)));

/** Programs that iterate and make no array, so that their realm has none. */
const WITHOUT_ARRAYS = {
  "a typed array": `const xs = new Int32Array(4); export function run() { xs[1] = 5; let s = 0; for (const x of xs) s += x; return s; }`,
  "a text or a typed array": `let n = 1; export function run() { let s = 7; for (const x of n-- ? new Uint8Array(2) : "12") s += Number(x); return s; }`,
  "a pattern": `const xs = new Float64Array(2); export function run() { xs[0] = 3; const [a, b] = xs; return a + b; }`,
};

describe.each<Backend>(["wasmgc", "linear"])("#10062 iterating arrays (%s)", (backend) => {
  const program = buildNumberProgram(PROGRAM, backend);
  const answers = program.then(({ value, run }) => [value, ...names.slice(1).map(() => run())]);

  it("tests an array without the searches", async () => {
    expect((await program).testsIteration).toBe(true);
  });

  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await answers)[index]).toBe(EXPECTED[index]);
  });

  it.each(Object.entries(WITHOUT_ARRAYS))("%s in a program without arrays (#10142)", async (_, source) => {
    const { value } = await buildNumberProgram(source, backend);
    expect(value).toBe(expectedNumber(source));
  });
});
