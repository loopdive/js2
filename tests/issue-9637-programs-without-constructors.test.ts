// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9637: the types of a whole program are known where it makes no object with a constructor of its own, too. Each program
 * answers as the JS engine on both backends.
 */
import { describe, expect, it } from "vitest";
import { counterCheckOf, type NameKind } from "../src/ir/analysis/counter-loop-copies.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { expected, program, runAll } from "./helpers/number-vector-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TARGETS = ["standalone", "linear"] as const;
const FILLED = "const a = []; for (let i = 0; i < 5; i++) a.push(i); let n = 0;";
const COUNT = "if (x === undefined) n++;";
const CONSTRUCTOR = `const k = ["con", "structor"].join("");`;
const PROTOTYPE = `const l = ["proto", "type"].join("");`;
const PUSHED = "const a = []; a.push(1); return a[1] + 0;";
/** Texts under an index of a prototype: a hole finds one, and `+` makes a text of it. */
const LETTER = `const a = [1]; return (a[7] + 1).length;`;
/** The iterator gives texts in place of the numbers of the array. */
const WORDS = `function* () { yield "word"; yield "z"; }`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "a literal in a loop": `let s = 0; for (let i = 0; i < 9; i++) { const o = { a: i, b: i + 1 }; s += o.a * o.b; } return s;`,
  "a literal that loses a property": `const a = { x: 1, y: 2 }; delete a.x; return a.x === undefined ? a.y : 0;`,
  "rows of numbers": `const m = [[1, 2], [3, 4]]; let s = 0; for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) s += m[i][j] * (i + 1); return s;`,
  "a loop over a typed array of a function's parameter": `function sum(a, n) { let s = 0; for (let i = 0; i < n; i++) s += a[i]; return s; }
    const bytes = new Uint8Array(9); bytes.fill(3); return sum(bytes, bytes.length) + sum([1, 2], 2);`,
  "a vector in a function beside a class": `class P { constructor(x) { this.x = x; } get() { return this.x; } }
    class Q { constructor() { this.p = new P(1); } run() { const a = []; a.push(3); return a.length + this.p.get(); } }
    return new Q().run();`,
  "find whose callback takes elements away": `${FILLED} a.find((x) => { a.pop(); ${COUNT} return false; }); return n;`,
  "findLastIndex whose callback takes elements away": `${FILLED} a.findLastIndex((x) => { a.length = 0; ${COUNT} return false; }); return n;`,
  "find in an array with a hole": `const a = [1, , 3]; let n = 0; a.find((x) => { ${COUNT} return false; }); return n;`,
  "an element in an optional call": `const a = []; a.push(5); return a[0]?.toFixed(1).length + (a[7]?.toFixed(1) === undefined ? 1 : 0);`,
  "a method in an optional call": `const a = [5]; return a[0].toFixed?.(2).length;`,
  "a prototype under a computed key": `${PROTOTYPE} Array[l][1] = 9; ${PUSHED}`,
  "a prototype under a computed key, held": `${PROTOTYPE} const all = Array[l]; all[1] = 9; ${PUSHED}`,
  "the prototype of a computed constructor": `${CONSTRUCTOR} [][k].prototype[1] = 9; ${PUSHED}`,
  "a computed constructor in a variable": `${CONSTRUCTOR} const C = [][k]; C.prototype[7] = "z"; ${LETTER}`,
  "a computed constructor from a pattern": `${CONSTRUCTOR} const { [k]: C } = []; C.prototype[7] = "z"; ${LETTER}`,
  "a pattern on a computed constructor": `${CONSTRUCTOR} const { prototype: P } = [][k]; P[7] = "z"; ${LETTER}`,
  "a computed constructor from a call": `${CONSTRUCTOR} const f = (o) => o[k]; f([]).prototype[7] = "z"; ${LETTER}`,
  "two computed keys": `${CONSTRUCTOR} ${PROTOTYPE} [][k][l][7] = "z"; ${LETTER}`,
  "a computed constructor of a date": `${CONSTRUCTOR} new Date(0)[k].prototype.getTime = () => "text"; return (new Date(5).getTime() + 1).length;`,
  "a prototype through the global object": `globalThis.Array.prototype[7] = "z"; ${LETTER}`,
  "a prototype that Object gives": `Object.getPrototypeOf([])[1] = 9; ${PUSHED}`,
  "an array with another iterator": `Array.prototype[Symbol.iterator] = ${WORDS}; const a = [1, 2]; let n = 0; for (const x of a) n += (x + 1).length; return n;`,
  "a pattern with another iterator": `Array.prototype[Symbol.iterator] = ${WORDS}; const [x, y] = [1, 2]; return (x + y).length;`,
  "a spread with another iterator": `Array.prototype[Symbol.iterator] = ${WORDS}; const f = (x, y) => x + y; return f(...[1, 2]).length;`,
  "an iterator that a descriptor gives": `Object.defineProperty(Array.prototype, Symbol.iterator, { value: ${WORDS} }); let n = 0; for (const x of [1, 2]) n += (x + 1).length; return n;`,
  "a set with another iterator": `Set.prototype[Symbol.iterator] = ${WORDS}; let n = 0; for (const x of new Set([1])) n += (x + 1).length; return n;`,
  "another next": `let done = true; Object.getPrototypeOf([].values()).next = () => ({ done: (done = !done), value: "word" }); let n = 0; for (const x of [1, 2]) n += (x + 1).length; return n;`,
  "another next of a generator": `let done = true; function* g() { yield 1; } g.prototype.next = () => ({ done: (done = !done), value: "word" }); let n = 0; for (const x of g()) n += (x + 1).length; return n + (g().next().value + 1).length;`,
  "another next of all generators": `let done = true; const above = Object.getPrototypeOf(function* () {}.prototype); above.next = () => ({ done: (done = !done), value: "word" }); function* g() { yield 1; } return (g().next().value + 1).length;`,
};

describe.each(TARGETS)("#9637 on %s", (target) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, body) => {
    const source = program(body);
    expect((await runAll(source, ["run"], target)).values).toEqual([expected(source)]);
  });
});

const CODELESS = {
  "an empty file": "",
  "a comment": "// nothing",
  "an empty statement": ";",
  "a name": "var x;",
  types: "interface T {}",
};

describe("#9637 a file without code compiles", () => {
  it.each(Object.entries(CODELESS))("%s", async (_, source) => {
    const result = await compile(source, {
      fileName: "codeless.ts",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    } as never);
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
  });
});

describe("#9637 what the program's types decide", () => {
  // Such a key makes the whole library part of the program, which takes long to compile.
  it("a constructor under a computed key of the global object may change its prototype", async () => {
    const change = `globalThis[["Arr", "ay"].join("")].prototype[7] = "z";`;
    const { reached, wrong } = await checkClaims(
      `${change} const a = [1]; const z = a[7]; delete Array.prototype[7]; z;`,
    );
    expect(reached).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  });

  /** Whether the loop is written twice, once with an int32 counter, where `a` is of `kind`. */
  const isDoubled = (kind: NameKind): boolean => {
    const text = "function f(a, n, s) { for (let i = 0; i < n; i++) s += a[i]; return s; }";
    const [code] = ts.createSourceFile("loop.js", text, ts.ScriptTarget.Latest, true).statements;
    const loop = (code as ts.FunctionDeclaration).body!.statements[0] as ts.ForStatement;
    return counterCheckOf(loop, ({ text: name }) => (name === "a" ? kind : "number")) !== undefined;
  };

  it("a loop over the elements of a dynamic value stands once", () => expect(isDoubled("dynamic")).toBe(false));
  it("a loop over an array of numbers may stand twice", () => expect(isDoubled("numbers")).toBe(true));
});
