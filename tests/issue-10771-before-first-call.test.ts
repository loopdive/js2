// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10771: a variable of a function is set before any function that it creates runs, or a read can find undefined. */
import { describe, expect, it } from "vitest";
import { agrees, check, engineAnswerOf, programOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** The body of a function that runs several times, and in which `Late` is set after functions that use it. */
const inFunction = (body: string): string =>
  programOf(`function make(hold, n) { ${body} } see(make([], 1)); see(make([], 2));`);
const LATE = "var Late = class { constructor(v) { this.v = v; } };";

describe("#10771 a class that others use before it is set", TIMEOUT, () => {
  it("has a struct and direct calls in code that runs once", async () => {
    await check(
      `var get; (function () { "use strict"; var other = JSON.parse("1"); var First = class { constructor() { this.f = other; } make() { return new Late(this.f + 1); } }; ${LATE} get = function () { return new First().make().v; }; })(); function test() { return get(); }`,
      ["First", "Late"],
    );
  });
  it("is known in an arrow function that is called in place", async () => {
    await check(
      `var get; (() => { var First = class { constructor() { this.f = 1; } make() { return new Late(this.f + 1); } }; ${LATE} get = () => new First().make().v; })(); function test() { return get(); }`,
      ["First", "Late"],
    );
  });
});

/** Each has code that gets to a function before `Late` or `late` is set, or looks as if it did. */
const EARLY: readonly (readonly [what: string, body: string])[] = [
  [
    "a call",
    `var First = class { is() { return typeof Late; } }; var seen = new First().is(); ${LATE} return seen + new First().is();`,
  ],
  [
    "a call in the same list",
    "var First = class { is() { return typeof late; } }, seen = new First().is(), late = 1; return seen + new First().is();",
  ],
  ["a call of a declaration", `var seen = is(); ${LATE} function is() { return typeof Late; } return seen + is();`],
  ["a static field", `var First = class { static seen = typeof Late; }; ${LATE} return First.seen;`],
  [
    "a static field that calls",
    `var First = class { static is() { return typeof Late; } static seen = this.is(); }; ${LATE} return First.seen;`,
  ],
  [
    "a static block",
    `var First = class { static is() { return typeof Late; } static { hold.push(this.is()); } }; ${LATE} return hold[0] + First.is();`,
  ],
  [
    "a static field that makes one by the class's own name",
    "var First = class _First { constructor() { this.v = late; } static one = new _First(); }; var late = n; return First.one.v + `,${new First().v}`;",
  ],
  [
    "a static field that makes one of a declared class",
    "class First { constructor() { this.v = late; } static one = new First(); } var late = n; return First.one.v + `,${new First().v}`;",
  ],
  [
    "a static block with the class's own name",
    `var First = class _First { static is() { return typeof Late; } static { hold.push(_First.is()); } }; ${LATE} return hold[0] + First.is();`,
  ],
  [
    "a computed name",
    `var First = class { static is() { return typeof Late; } }; var Other = class { [First.is()]() { return 1; } }; ${LATE} return Object.getOwnPropertyNames(Other.prototype).join();`,
  ],
  [
    "a computed name that reads",
    `var First = class { [typeof late]() { return 1; } }; var late = 1; return Object.getOwnPropertyNames(First.prototype).join();`,
  ],
  [
    "a computed name of a field",
    `var First = class { [typeof late] = typeof late; }; var late = 1; return JSON.stringify(new First());`,
  ],
  [
    "a parent",
    `var mix = function (Base) { return class extends Base { seen = this.is(); }; }; var First = class { is() { return typeof Late; } }; var Both = mix(First); var seen = new Both().seen; ${LATE} return seen + new Both().seen;`,
  ],
  [
    "a getter of a literal",
    `var box = { get is() { return typeof Late; } }; var seen = box.is; ${LATE} return seen + box.is;`,
  ],
  [
    "a literal that is read apart",
    `var { is } = { get is() { return is2(); } }; var is2 = function () { return typeof Late; }; ${LATE} return is;`.replace(
      "return is2();",
      "return typeof is2;",
    ),
  ],
  ["a conversion", `var box = { valueOf() { return typeof Late; } }; var seen = box + ""; ${LATE} return seen + box;`],
  [
    "a template",
    `var box = { toString() { return typeof Late; } }; var seen = \`\${box}\`; ${LATE} return seen + box;`,
  ],
  [
    "other code that got the function",
    `var First = class { is() { return typeof Late; } }; hold.push(First); var seen = new hold[0]().is(); ${LATE} return seen + new First().is();`,
  ],
  [
    "other code that got it in a literal",
    `var box = { is() { return typeof Late; } }; var around = [box]; var seen = around[0].is(); ${LATE} return seen + box.is();`,
  ],
  [
    "a setter of the holder",
    `Object.defineProperty(hold, "is", { set(fn) { hold.push(fn()); }, configurable: true }); hold.is = function () { return typeof Late; }; ${LATE} return hold[0];`,
  ],
  ["a call back", `var seen = [1].map(function () { return typeof Late; }); ${LATE} return seen[0];`],
  [
    "an exception",
    `try { var First = class { is() { return typeof Late; } }; hold.push(First); throw 1; ${LATE} } catch (e) { return new hold[0]().is(); }`,
  ],
  [
    "a text",
    `var First = class { is() { return typeof Late; } }; var seen = eval("new First().is()"); ${LATE} return seen + new First().is();`,
  ],
  [
    "the function itself",
    `var is = function () { return typeof Late; }; if (n < 5) { var inner = make([is], n + 10); } var seen = hold.length ? hold[0]() : "-"; ${LATE} return seen + inner + is();`,
  ],
  [
    "a default of a parameter",
    `var is = function (v = typeof Late) { return v; }; var seen = is(); ${LATE} return seen + is();`,
  ],
  [
    "an exit",
    `var First = class { is() { return typeof Late; } }; if (n === 1) return typeof Late; ${LATE} return new First().is();`,
  ],
  [
    "a field",
    `var First = class { seen = typeof Late; }; var one = new First(); ${LATE} return one.seen + new First().seen;`,
  ],
  [
    "a loop",
    `for (var i = 0; i < 2; i++) { var is = function () { return typeof Late; }; hold.push(is()); ${LATE} } return hold.join();`,
  ],
  [
    "a generator",
    `var walk = function* () { yield typeof Late; yield typeof Late; }; var steps = walk(); var seen = steps.next().value; ${LATE} return seen + steps.next().value;`,
  ],
  [
    "a name of the same text",
    `var is = function () { return typeof Late; }; var other = (function (is) { return is(); })(function () { return 3; }); ${LATE} return other + is();`,
  ],
];

/** Nothing gets to a function before the variable is set. */
const SETTLED: readonly (readonly [what: string, body: string])[] = [
  ["a number", "var add = function (v) { return v + late; }; var late = n + 0.5; return add(1);"],
  [
    "a number that is stored later",
    "var late; var add = function (v) { return v + late; }; late = n + 0.5; return add(1);",
  ],
  [
    "a number that a function changes",
    "var add = function () { late += 1; return late; }; var late = n; add(); late *= 2; return add() + late;",
  ],
  ["a text", 'var add = function (v) { return v + late; }; var late = "x" + n; return add("a");'],
  [
    "what other code gives",
    'var add = function (v) { return v + late.length; }; var late = JSON.parse("[1,2]"); return add(n);',
  ],
  [
    "a class that makes itself",
    "var Late = class { constructor(v) { this.v = v; } next() { return new Late(this.v + 1); } }; return new Late(n).next().next().v;",
  ],
  [
    "a class with a parent",
    `var First = class extends Array { late() { return new Late(this.length).v; } }; ${LATE} return new First(n + 2).late();`,
  ],
  [
    "literals with functions",
    `var box = { inner: { make: (v) => new Late(v) }, one: 1 }; var same = box; ${LATE} return same.inner.make(n).v + same.one;`,
  ],
  [
    "fields",
    `var First = class { made = new Late(n); static none; static one = 1; }; ${LATE} return new First().made.v + First.one;`,
  ],
];

describe("#10771 a read in a function agrees with the engine where", TIMEOUT, () => {
  it.each(EARLY)("something gets to the function early: %s", (_, body) => agrees(inFunction(body)));
  it.each(EARLY)("something gets early to the function of a module: %s", (_, body) =>
    agrees(
      programOf(
        `var cjs = (run, mod) => () => (mod || run((mod = { exports: {} }).exports, mod), mod.exports);
         function make() { return "again"; }
         var load = cjs((exports, module) => { var hold = [], n = 1; module.exports = (function () { ${body} })(); }); see(load()); see(load());`,
      ),
    ),
  );
  it.each(SETTLED)("nothing does: %s", (_, body) => agrees(inFunction(body)));
});

describe("#10771 `new` of a class that may be missing", TIMEOUT, () => {
  it.each([
    ["is there", "{ Vec }"],
    ["is undefined", "{}"],
    ["is null", "{ Vec: null }"],
  ])("throws after its arguments unless it %s", async (_, holder) => {
    const source = programOf(
      `var Vec = class { constructor(x) { this.x = x; } plus(o) { return new Vec(this.x + o.x); } };
       function pick(way) { return way ? { Vec } : ${holder}; }
       function make(way) { try { return new (pick(way).Vec)((see("argument"), 2)).plus(new Vec(1)).x; } catch (e) { return e instanceof TypeError; } }
       see(make(true)); see(make(false));`,
    );
    for (const target of ["standalone", "linear"])
      expect(await run(source, "real", { target })).toEqual({ answer: engineAnswerOf(source), sealed: ["Vec"] });
  });
});
