// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10084) A loop over `[x]`, or over `c ? xs : [x]`, makes no array while arrays are iterated by the realm. */
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const SAVED = `const P = Array.prototype, I = Symbol.iterator, saved = Object.getOwnPropertyDescriptor(P, I);`;
const NEXT = `const N = Object.getPrototypeOf([][Symbol.iterator]()), saved = Object.getOwnPropertyDescriptor(N, "next");`;

/** Bodies that return a text; each is a function of one program, and puts back what it changes in the realm. */
const BODIES: Record<string, string> = {
  "a list or one value": `return each([1, 2]) + each(3) + each([]) + each(undefined) + each(null) + each("ab") + each({ toString: () => "o" });`,
  "a literal": `let s = ""; for (const x of [id(7)]) s += x; for (const x of [undefined]) s += x; for (const [a, b] of [[id(1), 2]]) s += a + b; return s;`,
  "one value in the first arm, and in both": `let s = ""; for (const v of [1, [2, 3]]) { for (const x of !Array.isArray(v) ? [v] : v) s += x + ","; for (const x of Array.isArray(v) ? [v.length] : [v]) s += x + ";"; } return s;`,
  "other literals": `let s = ""; for (const x of id(1) ? [,] : [5]) s += x; for (const x of id(0) ? [1, 2] : [3, 4]) s += x; for (const x of [...id([8, 9])]) s += x; for (const x of id(1) ? [] : [5]) s += x; return s;`,
  "another iterator in the realm": `${SAVED} let s = each(1); P[I] = function* () { yield "p" + this.length + this[0]; }; s += each(1) + each([4, 5]); P[I] = saved.value; return s + each(1);`,
  "another next in the realm": `${NEXT} let s = each(1); N.next = function () { const r = saved.value.call(this); if (!r.done) r.value += "n"; return r; }; s += each(1); N.next = saved.value; return s + each(1);`,
  "no iterator in the realm": `${SAVED} let s = ""; delete P[I]; try { each(1); } catch (e) { s += e instanceof TypeError; } Object.defineProperty(P, I, saved); return s + each(1);`,
  "an iterator changed inside the loop": `${SAVED} let s = ""; for (const x of [id(1)]) { s += x; P[I] = function* () { yield "in"; }; } s += each(1); P[I] = saved.value; return s + each(1);`,
  "leaving early": `let s = ""; const f = (v) => { for (const x of Array.isArray(v) ? v : [v]) { if (x === 1) continue; if (x === 2) break; if (x === 3) return "r"; s += x; } return "e"; }; s += f(1) + f(2) + f(3) + f(4) + f([1, 4, 3]); try { for (const x of [id(5)]) throw x; } catch (e) { s += "c" + e; } return s;`,
  "continue after a recursive walk": `let s = "";
    function walk(v) {
      outer: for (const x of Array.isArray(v) ? v : [v]) {
        try {
          if (x === 3) { walk(1); continue outer; }
          if (x === 2) break;
          s += x;
        } finally { s += "!"; }
      }
    }
    walk([3, 4, 2, 5]); walk(3); walk(2); return s;`,
  "changing the guard on reentry": `${SAVED} let s = "";
    function visit(v) {
      for (const x of Array.isArray(v) ? v : [v]) {
        s += x;
        if (x === 1) {
          P[I] = function* () { try { yield 2; yield 3; } finally { s += "c"; } };
          visit(4);
          P[I] = saved.value;
        }
      }
    }
    visit(1); visit(5); return s;`,
  "a throwing call closes the fallback once": `${SAVED} let s = "";
    function fail(x) { s += x; throw "t"; }
    function visit(v) {
      try { for (const x of Array.isArray(v) ? v : [v]) fail(x); }
      catch (e) { s += e; }
    }
    visit(1);
    P[I] = function* () { try { yield 2; yield 3; } finally { s += "c"; } };
    visit(4); P[I] = saved.value; visit(5);
    return s;`,
  "loops in loops": `let s = ""; for (const a of [id(1)]) for (const b of id(1) ? [a + 1] : a) for (const c of [b, a]) s += a + b + c + ","; return s;`,
  "the value changed in the loop": `let v = 1, s = ""; for (const x of [v]) { v = 2; s += x + v; } const o = { n: 1 }; for (const x of id(1) ? [o] : 0) { x.n++; s += o.n; } return s;`,
  "closures over the variable": `const all = []; for (const v of [1, [2, 3], 4]) for (const x of Array.isArray(v) ? v : [v]) all.push(() => x); return all.map((f) => f()).join();`,
  "the order of evaluation": `let s = ""; const say = (x) => { s += x; return x; }; for (const x of say(0) ? say(1) : [say(2)]) s += "b" + x; for (const x of [say(3)]) s += "b" + x; return s;`,
  "what is not iterable": `let s = ""; for (const c of [true, false]) try { for (const x of c ? id(5) : [5]) s += x; } catch (e) { s += e instanceof TypeError; } return s;`,
  patterns: `const [a, b = 3] = [id(1)], [...c] = [id(2)], [d] = id(0) ? [1, 2] : [id(4)], [] = [id(5)]; let e; [e] = [id(6)]; return [a, b, c.length, c[0], d, e].join();`,
  "a generator that waits in the loop": `const g = function* (v) { for (const x of Array.isArray(v) ? v : [v]) { const r = yield x; if (r) return r; } yield* [id(8)]; yield* id(0) ? [1, 2] : [9]; }; const i = g(1); return [...g(1), ...g([2, 3])].join() + i.next().value + i.next("r").value + i.next().done;`,
  "a generator left in the loop": `let s = ""; const g = function* () { try { for (const x of [id(1)]) yield x; } finally { s += "f"; } }; for (const x of g()) { s += x; break; } return s;`,
  "the array seen elsewhere": `let s = ""; const a = [id(1)]; for (const x of a) { s += x; if (a.length < 3) a.push(a.length + 1); } let k; for (const x of id(1) ? (k = [2]) : 0) { s += x; if (k.length < 2) k.push(5); } return s;`,
  "setters and values on the prototype": `Object.defineProperty(Array.prototype, 0, { configurable: true, set() { throw 1; }, get() { return "g"; } }); let s = ""; for (const x of [id(1)]) s += x; for (const x of id(1) ? [,] : 0) s += x; delete Array.prototype[0]; return s;`,
};
const SHARED = `const id = (x) => x;
function each(v) { let text = ""; for (const x of Array.isArray(v) ? v : [v]) text += String(x) + ","; return text + ";"; }`;

/** Programs that make no object before the loop. */
const ALONE: Record<string, string> = {
  "a literal": `const id = (x) => x; export function run() { let s = 0; for (const x of id(1) ? [id(2)] : 0) s += x; return s; }`,
  "a list or one value": `const id = (x) => x; function f(v) { let s = 0; for (const x of typeof v === "object" ? v : [v]) s += x; return s; }
    export function run() { return f(id(1)); }`,
};

const names = Object.keys(BODIES);
const program = textProgram(SHARED, Object.values(BODIES));
const expected = expectedTexts(program, names.length);

describe.each<Backend>(["wasmgc", "linear"])("#10084 iterating one value (%s)", (backend) => {
  const built = buildNumberProgram(program, backend);
  const answers = built.then(({ value, run }) => [value, ...names.slice(1).map(() => run())]);

  it("asks for the methods of arrays alone", async () => {
    expect((await built).testsIterationMethods).toBe(true);
  });

  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await answers)[index]).toBe(expected[index]);
  });

  it.each(Object.entries(ALONE))("%s, as the first use of the realm", async (_name, source) => {
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
