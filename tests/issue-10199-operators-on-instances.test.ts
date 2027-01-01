// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10199: an instance keeps its struct where an operator, a key or a template turns it into text or a number. */
import { describe, it } from "vitest";
import { check, checkScript } from "./helpers/sealed-programs.js";

/** Code that gets instances beside numbers, texts and nothing at all. */
const program = (use: string, prototype: string, value = "p"): string => `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.sum = function () { return this.x + this.y; };
${prototype}
var out = [], log = [];
function use(${value}) { ${use} }
function test() {
  var p = new P(3, 20), q = new P(4, 2), all = [p, 7, "5", null, undefined, true, q];
  for (var i = 0; i < all.length; i++) try { use(all[i]); } catch (e) { out.push(e.name); }
  return out.join() + "|" + log.join() + "|" + p.sum() + "|" + q.sum();
}`;

const TEXT = `P.prototype.toString = function () { log.push("s" + this.x); return "" + this.x; };`;

/** The struct stays. */
const USES: Record<string, string> = {
  comparisons: `out.push(p < 4, p <= 3, p > 3, p >= 4, 4 < p, p < p);`,
  "comparisons with a text": `out.push(p < "4", "30" > p);`,
  "loose equality": `out.push(p == 3, p == "4", p != 4, 3 == p, p == null, p == true);`,
  "strict equality": `out.push(p === 3, p !== p, p === out);`,
  arithmetic: `out.push(p - 1, p * 2, 6 / p, p % 2, p ** 2, 10 - p);`,
  "bit operations": `out.push(p | 1, p & 1, p ^ 1, p << 2, p >> 1, p >>> 1);`,
  "unary operators": `out.push(-p, +p, ~p, !p, typeof p, void p);`,
  addition: `out.push(p + 1, 1 + p, "t" + p, p + p);`,
  "a compound assignment": `var a = p, b = p, c = p, d = 1; a += 1; b -= 1; c *= 2; d += p; out.push(a, b, c, d);`,
  "a counter": `var a = p, b = p; out.push(a++, a, --b, b);`,
  template: "out.push(`<${p}>`, `${p}${p}`);",
  "a key of an array": `var t = [10, 20, 30, 40, 50]; out.push(t[p]); t[p] = "new"; out.push(t[p], t.length);`,
  "a key of an object": `var t = { 3: "three", 4: "four" }; out.push(t[p]); t[p] = "new"; out.push(t[p], delete t[p], t[p]);`,
  "a key of a call": `var t = { 3: function () { return this.n; }, n: "n" }; out.push(t[p]());`,
  "a computed key of a literal": `var t = { [p]: "v" }; out.push(Object.keys(t).join("/"));`,
  "a key of a text": `out.push("abcdefgh"[p]);`,
  "both operands in their order": `out.push(p < { valueOf: function () { log.push("v"); return 9; } });`,
};

/** What instances find under the names that a conversion asks for. */
const METHODS: Record<string, string> = {
  "no methods of its own": "",
  "`valueOf`": `P.prototype.valueOf = function () { log.push("v" + this.x); return this.x; };`,
  both: `${TEXT} P.prototype.valueOf = function () { log.push("v" + this.x); return this.y; };`,
  "`valueOf` that gives an object": `${TEXT} P.prototype.valueOf = function () { log.push("o"); return this; };`,
  "`toString` that gives an object": `P.prototype.toString = function () { log.push("o"); return {}; };`,
  "`toString` that throws": `P.prototype.toString = function () { throw new RangeError("r"); };`,
  "`toString` that stores": `P.prototype.toString = function () { this.x += 1; return "" + this.x; };`,
  "`toString` that is no function": `P.prototype.toString = 5;`,
  "a prototype above": `function Q() {} Q.prototype.toString = function () { return "" + this.y; }; P.prototype = new Q(); P.prototype.sum = function () { return -this.x; };`,
};

describe("#10199 an operator on an instance", () => {
  for (const [name, use] of Object.entries(USES)) it(name, () => check(program(use, TEXT), ["P"]));

  const all = `out.push(p < 4, p - 1, -p, p + 1, p == 3); var t = { 3: "three" }; out.push(t[p]); out.push(\`\${p}\`);`;
  for (const [name, methods] of Object.entries(METHODS)) it(name, () => check(program(all, methods), ["P"]));
  const own = `P.prototype.toString = function () { return "prototype"; };`;
  for (const name of ["toString", "valueOf"])
    for (const [when, from, to] of [
      ["from the constructor", "this.y = y;", `this.y = y; this.${name} = function () { return "own"; };`],
      ["added later", "var p = new P(3, 20),", `var p = own(new P(3, 20)),`],
    ] as const)
      it(`its own \`${name}\` ${when}, beside elements`, () =>
        check(
          program(
            `if (typeof p === "object") { p[1] = "e"; out.push(p[1]); } out.push("" + p, p < 4, \`\${p}\`);`,
            `${own} function own(p) { p.${name} = function () { return "own"; }; return p; }`,
          )
            .replace(from, to)
            .replace(`null, undefined`, `[5]`),
          [],
        ));
  it("in a script", () => checkScript(program(all, TEXT), ["P"]));
  it("where only instances come", () =>
    check(program(all, TEXT).replace(`[p, 7, "5", null, undefined, true, q]`, "[p, q]"), ["P"]));

  it("beside a Date, whose default hint is another one", () =>
    check(program(`out.push(p + 1, p == 3, "" + p, p < 4);`, `${TEXT} var time = new Date(0).getTime();`), ["P"]));

  const elements = `p[1] = "one"; out.push(p[1], p < 4, "" + p);`;
  it("that holds elements", () =>
    check(program(elements, TEXT).replace(`[p, 7, "5", null, undefined, true, q]`, "[p, [5], q]"), ["P"]));

  // V8 turns such a key into text twice, the specification once.
  const compound = `var t = { 3: 30, 4: 40 }; t[p] += 1; t[p]++; out.push(t[p]);`;
  it("a key of a compound assignment", () =>
    check(program(compound, TEXT.replace(`log.push("s" + this.x);`, "")), ["P"]));

  const ordinary: Record<string, string> = {
    "a getter": program(
      `out.push(p + 1, p < 4);`,
      `Object.defineProperty(P.prototype, "toString", { get: function () { log.push("g" + this.x); return function () { return "" + this.y; }; } });`,
    ),
    "a getter of its class": `class A { get valueOf() { var x = this.x; return function () { return x; }; } }
      class P extends A { constructor(x) { super(); this.x = x; } }
      function test() { var p = new P(3); return "" + (p + 1) + (p < 4); }`,
    "a method of its own": program(
      `if (p && p.x) p.toString = function () { return "own"; }; out.push(p + 1, p < 4);`,
      TEXT,
    ),
    "a method of its own from the constructor": program(`out.push(p + 1, p < 4);`, TEXT).replace(
      "this.y = y;",
      `this.y = y; this.valueOf = function () { return y; };`,
    ),
    "a built-in method that looks into it": program(
      `out.push("" + p, p < 4);`,
      `P.prototype.join = function () { return "j" + this.x; }; P.prototype.toString = Array.prototype.toString;`,
    ),
    "right of `in`": program(`out.push("x" in p);`, TEXT),
  };
  for (const [name, source] of Object.entries(ordinary))
    it(`${name}: no struct, the same answer`, () => check(source, []));

  // (#10886)
  it("`Symbol.toPrimitive`: a struct", () =>
    check(
      program(
        `out.push("" + p, p < 4, \`\${p}\`);`,
        `P.prototype[Symbol.toPrimitive] = function (hint) { return hint + this.x; };`,
      ),
      ["P"],
    ));

  /** A method that some of the values have from the language. */
  const calls: Record<string, string> = {
    "`toString`": `out.push(p.toString());`,
    "`toString` with an argument": `var radix = 2; out.push(p.toString(radix), p.toString(2));`,
    "`valueOf`": `out.push(typeof p.valueOf());`,
    "a method that only some have": `out.push(p.toFixed(1));`,
    "a method that is an own function elsewhere": `out.push(p.sum());`,
    "an argument that runs code": `out.push(p.toString(log.push("a")));`,
    "an optional call": `out.push(p?.toString());`,
  };
  const ordinaryCalls = new Set(["`valueOf`", "an argument that runs code", "an optional call"]);
  for (const [name, use] of Object.entries(calls))
    it(`a call of ${name}`, () =>
      check(
        program(use, TEXT.replace("return", `log.push(arguments.length); return`)),
        ordinaryCalls.has(name) ? [] : ["P"],
      ));

  const holding = (use: string): string => `
function P(x) { this.x = x; }
${TEXT}
var log = [];
function test() { var p = new P(3), all = [p, [p, new P(4)], 5], out = [p.x]; ${use} return out.join() + "|" + log.join(); }`;
  const arrays: Record<string, string> = {
    "the text of an array": `out.push("" + all, all.toString(), all.join("-"), \`\${all}\`);`,
    "an array as an operand": `out.push([p] < 4, -[p], [p] * 2, [1, 2, 3, 4][[p]]);`,
    "an array whose method takes them out": `all.join = function () { return this[0].x + "!"; }; out.push("" + all);`,
    "an array that is thrown and caught": `try { throw all; } catch (e) { out.push(e[0].x, "" + e); }`,
  };
  for (const [name, use] of Object.entries(arrays)) it(name, () => check(holding(use), ["P"]));
  it("what an array holds that `Array.from` gets is ordinary", () =>
    check(holding(`out.push(Array.from({ length: 1, 0: p })[0].x);`), []));

  const test = (use: string, before = ""): string => `
function P(x) { this.x = x; }
var Vector = Array;
${before}
function kind(o) { return o instanceof Vector ? "array" : o instanceof P ? "P" : typeof o; }
function test() { var out = []; for (var o of [new P(1), [2], 3, null, {}]) out.push(kind(o)); ${use} return out.join(); }`;
  it("`instanceof` a built-in class", () => check(test(""), ["P"]));
  it("`instanceof` a built-in class that got a property without a spelled name", () =>
    check(
      test("", `function put(k, v) { Vector[k] = v; } put(["a", "b"][log().length], 1); function log() { return []; }`),
      ["P"],
    ));
  it("`instanceof` a class with a test of its own", () =>
    check(
      test("", `Object.defineProperty(Vector, Symbol.hasInstance, { value: function (o) { return o !== null; } });`),
      [],
    ));
});
