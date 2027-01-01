// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10959: a proven array that can grow is one object and its elements, and `new Array(n)` takes their place at once. */
import { describe, expect, it } from "vitest";
import { answerAndCallsOf, answerIn, compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** What the elements are in the arrays that are their vector: its length and its data come first in such a struct. */
function elementsInArrays(wat: string): readonly string[] {
  const names = [...wat.matchAll(/^\s*\(type \$(\S+)/gm)].map(([, name]) => name!);
  const arrays = wat.matchAll(
    /\(type \$ProvenArray \(sub final \$\w+ \(struct \(field \$length [^)]*\)\) \(field \$data \(mut \(ref null (\d+)\)/g,
  );
  return [...arrays].map(([, data]) => names[Number(data)]!.replace("__arr_", ""));
}

/** `all` shows an array and keeps it, as one that nothing keeps is no object at all. */
const SHOW = `
class Dot { constructor(n) { this.n = n; } }
function show(v) { return v === null ? "null" : v instanceof Dot ? "Dot" + v.n : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
const kept = [];
function all(a) { kept.push(a); let s = a.length + ":"; for (let i = 0; i <= a.length && i < 20; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e.name + e.message; } }
function test() { const one = new Dot(1), two = new Dot(answer()); return one.n + two.n + kept.length; }`;

const ARRAYS: readonly (readonly [what: string, elements: string, code: string])[] = [
  [
    "numbers, and the place behind the last one",
    "f64",
    `function make(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i / 2; return a; }
    function answer() { const a = make(3), b = make(0); a.push(7); a[9] = 1; b[0] = 2; b.push(3, 4); return [all(a), all(b), all(make(1))].join(); }`,
  ],
  [
    "int32s, and a number that is none",
    "i32",
    `function make(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; }
    function answer() { const a = make(4), b = make(4); a[1] = a[3] + 2147483647; a[5] = -1; b.length = 2; b.push(5); return [all(a), all(b), a.indexOf(2147483650)].join(); }`,
  ],
  [
    "texts, null and undefined",
    "externref",
    `function make(n) { const a = new Array(n); a[0] = "x"; a[2] = undefined; return a; }
    function answer() { const a = make(4); a[3] = null; return [all(a), all(make(1)), a.indexOf(undefined), a.includes(undefined), a.join("-")].join(); }`,
  ],
  [
    "instances and null",
    "instance",
    `function make(n) { const a = new Array(n); for (let i = 1; i < n; i++) a[i] = i === 2 ? null : new Dot(i); return a; }
    function answer() { const a = make(4); a.push(new Dot(9)); return [all(a), all(make(0)), a[1].n + a[4].n].join(); }`,
  ],
  [
    "arrays in arrays",
    "externref",
    `let made = 0; function tree(depth) { made++; const a = new Array(3); if (depth > 1) for (let i = 0; i < 3; i++) a[i] = tree(depth - 1); return a; }
    function answer() { const t = tree(4); kept.push(t); return [t.length, made, t[2][1][0].length, t[0][0][0][0], 1 in t[0][0][0]].join(); }`,
  ],
  [
    "lengths that are none",
    "externref",
    `function make(n) { return new Array(n); }
    function answer() { return [-1, 1.5, NaN, 4294967296, 4294967295, "3", 0, -0, null, 70000].map((n) => thrown(() => { const a = make(n); kept.push(a); return a.length + show(a[0]); })).join("|"); }`,
  ],
  [
    "a length behind what a vector takes",
    "i32",
    `function answer() { const a = new Array(9000000); a[8999999] = 1; a[0] = 2; a.push(3); return [a.length, a[0], a[8999999], a[9000000], a[5]].join(); }`,
  ],
  [
    "a field that holds an array, null or undefined",
    "i32",
    `class Node { constructor(kids) { this.kids = kids; } size() { return this.kids === undefined ? "none" : this.kids === null ? "null" : this.kids.length; } }
    function answer() { const nodes = [new Node(new Array(2)), new Node(null), new Node(undefined), new Node([1, 2, 3])]; nodes[0].kids[1] = 4; return nodes.map((n) => n.size()).join() + all(nodes[0].kids); }`,
  ],
  [
    "properties beside the elements",
    "externref",
    `function answer() { const a = new Array(2); a[0] = 1; a[-1] = "m"; return [all(a), a[-1], Object.keys(a).join("|")].join(); }`,
  ],
  [
    "methods that replace the elements",
    "f64",
    `function answer() { const a = new Array(5); for (let i = 0; i < 5; i++) a[i] = (5 - i) / 2; a.sort((x, y) => x - y); a.reverse(); const b = a.slice(1, 3), c = a.concat(b); a.fill(2.5, 1, 2); a.push(1.5); return [a, b, c].map(all).join(";"); }`,
  ],
  [
    "one array for two names",
    "i32",
    `function answer() { const a = new Array(1), b = a, seen = { a }; a[0] = 1; b.push(2); seen.a.push(3); return [all(a), all(b), a === b, seen.a === a].join(); }`,
  ],
  [
    "code that fails after it changed the array",
    "f64",
    `function work(x) { let w = 0; for (let i = 0; i < 9; i++) { w += i * x; if (w > 1000) w = Math.sqrt(w); } return w; }
    function make(x) { const w = work(x), a = [x, 0.5], n = a[1]; if (a[0] > 3) { a.push(n); a.push(w); a.push(0.25); kept.push(a); throw new Error("x" + n); } return w + a[0] + n; }
    function answer() { return [1, 4, 5].map((n) => thrown(() => make(n))).join("|") + kept.map(all).join("|"); }`,
  ],
  [
    "typeof, beside instances",
    "f64",
    `function kind(v) { return typeof v === "object" ? "o" : typeof v === "function" ? "f" : "-"; }
    function make(n) { const a = new Array(n); a[0] = 1.5; kept.push(a); return a; }
    function answer() { return [make(2), new Dot(1), null, 1, "x", kind, {}].map(kind).join("") + typeof make(1); }`,
  ],
];

describe("#10959 arrays in one object", () => {
  it.each(ARRAYS)("answers like V8: %s", TIMEOUT, async (_, elements, code) => {
    const source = SHOW + code;
    const answer = engineAnswerOf(source);
    const { binary, wat } = await compiled(source, "real", { emitWat: true });
    expect(elementsInArrays(wat)).toContain(elements);
    expect(await answerIn(binary)).toBe(answer);
    expect((await run(source, "real", { target: "linear" })).answer).toBe(answer);
  });

  it("`new Array(n)` makes its elements with one call and stores no hole", TIMEOUT, async () => {
    const program = `${SHOW} let size = 3; function answer() { const a = new Array(size); size++; kept.push(a); return a.length; }`;
    const { answer, text } = await answerAndCallsOf(program, "answer");
    expect(answer).toBe(engineAnswerOf(program));
    const making = text.slice(0, text.indexOf("struct.new"));
    expect(making).toContain("$__ir_vec_new_filled_");
    expect(making).not.toContain("$__ir_vec_elem_set_");
  });
});
