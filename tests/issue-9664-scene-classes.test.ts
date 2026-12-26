// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9664: classes written as those of a three.js scene have structs: an empty parent, `super.m()`, branches for tools of a browser. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

type Row = [name: string, code: string, answers: string, sealed: string[]];

const testOf = (code: string, answers: string): string =>
  `var log = ""; function tried(f) { try { return f(); } catch (e) { return e instanceof TypeError; } }
   ${code} function test() { return [${answers}].join(); }`;

const A = `class A { constructor(a) { this.a = a; this.b = 1; } sum() { return this.a + this.b; } }`;
const USES = "new A(3).sum(), new A(4).a, new A(5).b, new A(6).sum()";

const EMPTY_PARENTS: Row[] = [
  [
    "a parent with methods alone",
    `class E { m() { return this.a; } } class A extends E { constructor(a) { super(); this.a = a; } }`,
    "new A(3).m(), new A(4) instanceof E",
    ["A"],
  ],
  [
    "one in the middle hands its arguments on",
    `class R { constructor(a, b) { this.a = a; this.b = b; } } class E extends R { m() { return this.a + this.b; } }
     class A extends E { constructor(a) { super(a, (log += "x", 5), (log += "y")); this.c = 1; } }`,
    "new A(3).m(), log, new A(1).c",
    ["A"],
  ],
  [
    "fields below it, and arguments that nothing takes",
    `class E { m() { return this.f; } } class A extends E { f = 7; constructor(a) { super((log += "z")); this.a = a; } }`,
    "new A(3).m(), new A(3).a, log",
    ["A"],
  ],
  [
    "two of them",
    `class E {} class F extends E { m() { return 2; } } class A extends F { constructor(a) { super(); this.a = a; } }`,
    "new A(3).m(), new A(3).a",
    ["A"],
  ],
  [
    "an instance of the parent itself",
    `class E { m() { return 5; } } class A extends E { constructor(a) { super(); this.a = a; } }`,
    "new E().m(), new A(3).a",
    ["A"],
  ],
];

const parentAndHeir = (parent: string, heir: string): string =>
  `class E { constructor(a) { this.a = a; } ${parent} } class A extends E { constructor(a) { super(a); this.b = a; } ${heir} }`;

const SUPER: Row[] = [
  [
    "a method",
    parentAndHeir("up() { return this.a; }", "up() { return super.up() + this.b; }"),
    "new A(3).up(), new E(1).up()",
    ["A", "E"],
  ],
  [
    "a getter",
    parentAndHeir("get up() { return this.a; }", "get up() { return super.up + this.b; }"),
    "new A(3).up, new E(1).up",
    ["E"],
  ],
  [
    "a store",
    parentAndHeir("up() { return 1; }", "go() { super.up = 5; return this.up; }"),
    "new A(3).go(), new E(1).up()",
    ["E"],
  ],
  [
    "a field, which is not on the prototype",
    parentAndHeir("", "go() { return super.a; }"),
    "new A(3).go(), new A(2).b",
    ["A"],
  ],
];

const guarded = (condition: string, code = `Object.keys(new A(1));`): string => `${A} if (${condition}) { ${code} }`;

const BRANCHES: Row[] = [
  ["a name that nothing declares", guarded(`typeof TOOLS !== "undefined"`), USES, ["A"]],
  ["with the text first", guarded(`"undefined" !== typeof TOOLS`), USES, ["A"]],
  ["as one part of `&&`", guarded(`typeof TOOLS !== "undefined" && TOOLS.on`), USES, ["A"]],
  ["a variable without a value", `var tools; ${guarded(`typeof tools !== "undefined"`)}`, USES, ["A"]],
  ["a conditional expression", `${A} var k = typeof TOOLS !== "undefined" ? Object.keys(new A(1)) : 0;`, USES, ["A"]],
  [
    "a global that is stored later",
    `${guarded(`typeof TOOLS !== "undefined"`, "log = Object.keys(new A(1)).join('');")} TOOLS = 1;
    function again() { if (typeof TOOLS !== "undefined") log += Object.keys(new A(1)).join(""); return log; }`,
    `${USES}, again()`,
    [],
  ],
  [
    "a global stored on the global object",
    `globalThis.TOOLS = 1; ${guarded(`typeof TOOLS !== "undefined"`, "log = Object.keys(new A(1)).join('');")}`,
    `${USES}, log`,
    [],
  ],
  [
    "a global stored under a computed key",
    `globalThis["TO" + "OLS"] = 1; ${guarded(`typeof TOOLS !== "undefined"`, "log = Object.keys(new A(1)).join('');")}`,
    `${USES}, log`,
    [],
  ],
  [
    "a global made by a define",
    `Object.defineProperty(globalThis, "TOOLS", { value: 1 }); ${guarded(`typeof TOOLS !== "undefined"`, "log = Object.keys(new A(1)).join('');")}`,
    `${USES}, log`,
    [],
  ],
  [
    "a value of Object.prototype",
    `Object.prototype.TOOLS = 1; ${guarded(`typeof TOOLS !== "undefined"`, "log = 'reached';")}`,
    `${USES}, log`,
    ["A"],
  ],
  [
    "the other branch",
    `${A} if (typeof TOOLS === "undefined") log = Object.keys(new A(1)).join("");`,
    `${USES}, log`,
    [],
  ],
  [
    "a variable that gets its value in the branch",
    `var tools; function arm(on) { if (on) tools = 1; if (typeof tools !== "undefined") log += Object.keys(new A(1)).join(""); } ${A} arm(false); arm(true);`,
    `${USES}, log`,
    [],
  ],
];

const definedBy = (define: string, more = ""): string =>
  `var count = 0; class A { constructor(a) { this.a = a; ${define} } ${more} }`;
const ONE = `Object.defineProperty(this, "id", { value: count++ });`;
const IDS = "new A(3).id, new A(4).id, new A(5).a";

const DEFINITIONS: Row[] = [
  ["one property", definedBy(ONE), IDS, ["A"]],
  [
    "several, whose values run in order before the first define",
    `${definedBy(`Object.defineProperties(this, { p: { configurable: true, enumerable: true, value: l(this.a) }, "q": { value: new V(l(2)) }, r: { value: l(3), writable: true } });`)}
     function l(v) { log += v; return v; } class V { constructor(x) { this.x = x; } }`,
    "new A(1).p, new A(5).q.x, new A(6).r, log",
    ["A", "V"],
  ],
  [
    "the values of a local",
    definedBy(`const v = a + 0.5; Object.defineProperties(this, { v: { value: v } });`),
    "new A(3).v, new A(4).v",
    ["A"],
  ],
  [
    "heirs",
    `${definedBy(ONE)} class B extends A { constructor(a) { super(a); this.b = this.id; } }`,
    `${IDS}, new B(1).b, new B(2).id`,
    ["A", "B"],
  ],
  [
    "an heir that is no struct",
    `${definedBy(ONE)} class B extends A { constructor(a) { super(a); this.b = this.id; } }`,
    `${IDS}, new B(1).b, Object.keys(new B(2))`,
    ["A"],
  ],
  ["a read before the define", definedBy(`this.b = this.id; ${ONE}`), "String(new A(1).b), new A(2).id", ["A"]],
  ["a define that is not reached", definedBy(`if (a > 3) return; ${ONE}`), "String(new A(5).id), new A(2).id", ["A"]],
  ["a method on the prototype that it covers", definedBy(ONE, "id() {}"), IDS, ["A"]],
  ["a getter on the prototype that it covers", definedBy(ONE, "get id() { return 'getter'; }"), IDS, []],
  [
    "a later store, which throws",
    `${definedBy(ONE, "set(v) { this.id = v; return this.id; }")}`,
    `${IDS}, tried(() => new A(1).set(9))`,
    [],
  ],
  ["a later step", definedBy(ONE, "next() { this.id++; return this.id; }"), `${IDS}, tried(() => new A(1).next())`, []],
  [
    "a later store under a computed key",
    definedBy(ONE, "set(k, v) { this[k] = v; return this.id; }"),
    `${IDS}, tried(() => new A(1).set("i" + "d", 9))`,
    [],
  ],
  [
    "a store before the define",
    definedBy(`this.id = 7; ${ONE}`, "set(v) { this.id = v; return this.id; }"),
    `${IDS}, tried(() => new A(1).set(9))`,
    [],
  ],
  ["a field of an heir", `${definedBy(ONE)} class B extends A { id = 5; }`, `${IDS}, tried(() => new B(1).id)`, ["A"]],
  [
    "two defines",
    definedBy(`${ONE} try { again(this); } catch (e) { log += e instanceof TypeError; }`) +
      ` function again(o) { Object.defineProperty(o, "id", { value: 1 }); }`,
    `${IDS}, log`,
    [],
  ],
  [
    "a define in a loop",
    definedBy(`for (var i = 0; i < 2; i++) Object.defineProperty(this, "id", { value: i, configurable: true });`),
    IDS,
    [],
  ],
  ["a getter", definedBy(`Object.defineProperty(this, "id", { get() { return 8; } });`), IDS, []],
  ["a descriptor made elsewhere", definedBy(`var d = { value: 8 }; Object.defineProperty(this, "id", d);`), IDS, []],
  [
    "another function under the name",
    `var real = Object.defineProperty; Object.defineProperty = function (o, k, d) { return real(o, k, { value: d.value + 100 }); }; ${definedBy(ONE)}`,
    IDS,
    [],
  ],
  ...["Object(Object)", "new Object(Object)", "Object.prototype.valueOf.call(Object)", "Object.assign(Object, {})"].map(
    (object): Row => [
      `the same through ${object}`,
      `var real = Object.defineProperty; ${object}.defineProperty = function (o, k, d) { return real(o, k, { value: d.value + 100 }); }; ${definedBy(ONE)}`,
      IDS,
      [],
    ],
  ),
  ["Object.keys", definedBy(ONE), `${IDS}, Object.keys(new A(1))`, []],
  [
    "methods defined on a prototype",
    `${A} Object.defineProperty(A.prototype, "twice", { value: function () { return this.a * 2; } });`,
    `${USES}, new A(4).twice()`,
    ["A"],
  ],
];

describe("#9664 classes of a scene", { timeout: 120_000 }, () => {
  describe.each([
    ["an empty parent", EMPTY_PARENTS],
    ["a read through super", SUPER],
    ["a branch behind typeof", BRANCHES],
    ["a define on this", DEFINITIONS],
  ])("%s", (_, rows) => {
    it.each(rows)("%s", async (_name, code, answers, sealed) => {
      const source = testOf(code, answers);
      const { answer, sealed: made } = await run(source);
      expect(answer).toBe(engineAnswerOf(source));
      expect(made).toEqual(sealed);
      expect(checkStructs(`${source} test();`).wrong).toEqual([]);
    });
  });
});
