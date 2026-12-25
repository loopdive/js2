// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9367) Reads of built-in functions and objects, SameValue, and locals that collect a text answer what the JS engine does. */
import { describe, expect, it } from "vitest";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** Bodies that return a text; those of one group are functions of one program. */
const GROUPS: Record<string, Record<string, string>> = {
  "reads of built-ins": {
    "a method of a constructor": `return typeof Number.isFinite + Number.isFinite(1) + Object.keys({ a: 1 });`,
    "a name no built-in has": `return String(own(Object, "isBuffer")) + own(Number, "nothing") + own(Math, "nothing");`,
    "an inherited name": `return typeof own(Object, "call") + typeof own(Array, "hasOwnProperty") + own(Number, "length") + own(Number, "name");`,
    "replaced, deleted, made again": `const before = Number.isInteger; Number.isInteger = 7; let text = "" + own(Number, "isInteger"); delete Number.isInteger; text += own(Number, "isInteger"); Number.isInteger = before; return text + Number.isInteger(3);`,
    "a new name on a built-in": `Array.extra = "x"; const text = "" + own(Array, "extra") + Array.extra; delete Array.extra; return text + own(Array, "extra");`,
    "an accessor on a built-in": `Object.defineProperty(String, "seen", { configurable: true, get() { return this === String ? "self" : "other"; } }); const text = "" + own(String, "seen"); delete String.seen; return text + own(String, "seen");`,
    "a name set on Function.prototype": `Function.prototype.shared = 5; const text = "" + own(Object, "shared") + own(own, "shared"); delete Function.prototype.shared; return text + own(Object, "shared");`,
    "a constructor through an instance": `return String([].constructor === Array) + ({}).constructor.isBuffer + typeof [].constructor.isArray + (function () {}).constructor.name;`,
    "a computed name": `let text = ""; for (const name of ["is" + "Array", "of", "from", "no" + "ne"]) text += typeof own(Array, name); return text;`,
    "a bound function": `const f = function (a) { return a; }.bind(null, 1); f.x = 2; return "" + own(f, "x") + own(f, "length") + own(f, "y");`,
  },
  SameValue: {
    "every pair of kinds": `const other = {}; const f = function () {}; const s = Symbol("s");
      const all = [undefined, null, true, false, 0, -0, 1, 1.5, NaN, 0 / 0, 2 ** 40, Infinity, "", "1", "a" + "b", "ab", 1n, 2n ** 70n, 2n ** 70n, s, Symbol("s"), other, {}, [], f, Object, Math];
      let text = ""; for (const a of all) for (const b of all) text += Object.is(a, b) ? "1" : "0"; return text;`,
    "Map keys and includes": `const m = new Map([[NaN, 1], [0, 2], ["ab", 3]]); return "" + m.get(0 / 0) + m.get(-0) + m.get("a" + "b") + [NaN].includes(NaN) + [NaN].indexOf(NaN);`,
  },
  "collected text": {
    "a var of a loop head": `for (var i = 0, n = ""; i < 4; i++) { var part = value(i); if (part) { if (n) n += " "; n += part; } } return n;`,
    "read before it is written": `let text = "" + hoisted; if (value(1)) { var hoisted = "x"; } hoisted += value(2); return text + hoisted;`,
    "written on one way only": `for (var i = 0; i < 3; i++) { if (i === 1) { var found = "at"; } } if (i > 5) found = 4; return found + i;`,
    "a number, then a text": `for (var i = 0, sum = 0; i < 4; i++) sum += i; var late = sum; sum = "" + sum; for (i = 0; i < 2; i++) sum += value(i); return sum + late;`,
    "undefined in a sum": `for (var i = 0; i < 3; i++) { var total; total += i; } return String(total) + typeof total;`,
    "stores in a try": `var text = ""; try { text = 5; value(99).x.y; text = "never"; } catch (error) { text += 1; } finally { text += "f"; } return text;`,
    "a loop with continue and break": `var text = ""; outer: for (var i = 0; i < 5; i++) { for (var j = 0; j < 3; j++) { if (j === 2) continue outer; if (i === 3) break outer; var pair = value(i) + j; text += pair; } } return text;`,
    "an object with toString": `for (var i = 0, n = ""; i < 2; i++) n += { toString() { return "o" + i; } }; return n;`,
    "a captured local": `var text = ""; const add = (x) => { text += x; }; for (var i = 0; i < 3; i++) add(value(i)); text += 1; return text;`,
    "a generator's local": `function* g() { var n = ""; for (var i = 0; i < 3; i++) { n += value(i); yield n; } } return [...g()].join("|");`,
    "a character's code": `for (var i = 0, n = 0, s = "abc"; i < s.length; i++) { var code = s.charCodeAt(i); n = n + code; } return n + "|" + code;`,
  },
};
const HELPERS = `function own(target, name) { return target[name]; }
function value(at) { return at === 0 ? "" : at === 1 ? "one" : at === 2 ? 2 : at === 3 ? { toString() { return "three"; } } : undefined; }
function numberOf(text) { let n = 0; for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 1000000007; return n; }`;
/** A compile takes seconds, and much longer on a machine that is busy. */
const SLOW = 180_000;

describe.each(["standalone", "linear"] as const)("#9367 on %s", (target) => {
  it.each(Object.keys(GROUPS))(
    "%s",
    async (group) => {
      const bodies = Object.entries(GROUPS[group]!);
      const names = bodies.map((_, index) => `body${index}`);
      const source = `${HELPERS}\n${bodies.map(([, body], index) => `export function body${index}() { return numberOf(String((() => { ${body} })())); }`).join("\n")}`;
      const { values } = await runAll(source, names, target);
      const byTitle = (all: readonly unknown[]) => Object.fromEntries(bodies.map(([title], at) => [title, all[at]]));
      expect(byTitle(values)).toEqual(byTitle(names.map((name) => expected(source, name))));
    },
    SLOW,
  );
});
