// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10959: a proven array that can grow is one object and its elements, and `new Array(n)` takes their place at once. */
import { describe, expect, it } from "vitest";
import { answerAndCallsOf, answerIn, compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** What an array of this kind is: the length and the elements of its vector come first, and no object holds another. */
const ONE_OBJECT = /\(type \$ProvenArray \(sub final \$\w+ \(struct \(field \$length [^)]*\)\) \(field \$data /;

/** `all` shows an array and keeps it, as one that nothing keeps is no object at all. */
const SHOW = `
class Dot { constructor(n) { this.n = n; } }
function show(v) { return v === null ? "null" : v instanceof Dot ? "Dot" + v.n : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
const kept = [];
function all(a) { kept.push(a); let s = a.length + ":"; for (let i = 0; i <= a.length && i < 20; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e.name + e.message; } }
function test() { const one = new Dot(1), two = new Dot(answer()); return one.n + two.n + kept.length; }`;

const ARRAYS: readonly (readonly [what: string, code: string])[] = [
  [
    "numbers, and the place behind the last one",
    `function make(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i / 2; return a; }
    function answer() { const a = make(3), b = make(0); a.push(7); a[9] = 1; b[0] = 2; b.push(3, 4); return [all(a), all(b), all(make(1))].join(); }`,
  ],
  [
    "int32s, and a number that is none",
    `function make(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i * 3; return a; }
    function answer() { const a = make(4), b = make(4); a[1] = 2147483648; a[5] = -1; b.length = 2; b.push(5); return [all(a), all(b), a.indexOf(2147483648)].join(); }`,
  ],
  [
    "texts, null and undefined",
    `function make(n) { const a = new Array(n); a[0] = "x"; a[2] = undefined; return a; }
    function answer() { const a = make(4); a[3] = null; return [all(a), all(make(1)), a.indexOf(undefined), a.includes(undefined), a.join("-")].join(); }`,
  ],
  [
    "instances and null",
    `function make(n) { const a = new Array(n); for (let i = 1; i < n; i++) a[i] = i === 2 ? null : new Dot(i); return a; }
    function answer() { const a = make(4); a.push(new Dot(9)); return [all(a), all(make(0)), a[1].n + a[4].n].join(); }`,
  ],
  [
    "arrays in arrays",
    `let made = 0; function tree(depth) { made++; const a = new Array(3); if (depth > 1) for (let i = 0; i < 3; i++) a[i] = tree(depth - 1); return a; }
    function answer() { const t = tree(4); kept.push(t); return [t.length, made, t[2][1][0].length, t[0][0][0][0], 1 in t[0][0][0]].join(); }`,
  ],
  [
    "lengths that are none",
    `function make(n) { return new Array(n); }
    function answer() { return [-1, 1.5, NaN, 4294967296, 4294967295, "3", 0, -0, null, 70000].map((n) => thrown(() => { const a = make(n); kept.push(a); return a.length + show(a[0]); })).join("|"); }`,
  ],
  [
    "a length behind what a vector takes",
    `function answer() { const a = new Array(9000000); a[8999999] = 1; a[0] = 2; a.push(3); return [a.length, a[0], a[8999999], a[9000000], a[5]].join(); }`,
  ],
  [
    "a field that holds an array, null or undefined",
    `class Node { constructor(kids) { this.kids = kids; } size() { return this.kids === undefined ? "none" : this.kids === null ? "null" : this.kids.length; } }
    function answer() { const nodes = [new Node(new Array(2)), new Node(null), new Node(undefined), new Node([1, 2, 3])]; nodes[0].kids[1] = 4; return nodes.map((n) => n.size()).join() + all(nodes[0].kids); }`,
  ],
  [
    "properties beside the elements",
    `function answer() { const a = new Array(2); a[0] = 1; a.name = "n"; a[-1] = "m"; return [all(a), a.name, a[-1], Object.keys(a).join("|")].join(); }`,
  ],
  [
    "methods that replace the elements",
    `function answer() { const a = new Array(5); for (let i = 0; i < 5; i++) a[i] = 5 - i; a.sort((x, y) => x - y); a.reverse(); const b = a.slice(1, 3), c = a.splice(1, 2), d = a.concat(b); a.length = 0; a.push(1.5); return [a, b, c, d].map(all).join(";"); }`,
  ],
  [
    "one array for two names",
    `function answer() { const a = new Array(1), b = a, seen = { a }; a[0] = 1; b.push(2); seen.a.push(3); return [all(a), all(b), a === b, seen.a === a].join(); }`,
  ],
];

describe("#10959 arrays in one object", () => {
  it.each(ARRAYS)("answers like V8: %s", TIMEOUT, async (_, code) => {
    const source = SHOW + code;
    const answer = engineAnswerOf(source);
    const { binary, wat } = await compiled(source, "real", { emitWat: true });
    expect(wat).toMatch(ONE_OBJECT);
    expect(await answerIn(binary)).toBe(answer);
    expect((await run(source, "real", { target: "linear" })).answer).toBe(answer);
  });

  it("`new Array(n)` makes its elements with one call and stores no hole", TIMEOUT, async () => {
    const program = `${SHOW} let size = 3; function answer() { const a = new Array(size); size++; kept.push(a); return a.length; }`;
    const { answer, text } = await answerAndCallsOf(program, "answer");
    expect(answer).toBe(engineAnswerOf(program));
    const making = text.slice(0, text.indexOf("struct.new"));
    expect(making).toContain("$__ir_vec_filled_");
    expect(making).not.toContain("$__ir_vec_elem_set_");
  });
});
