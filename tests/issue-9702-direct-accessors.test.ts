// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9702: getters and setters on prototypes run as direct calls, and their constructors make structs. */
import { describe, expect, it } from "vitest";
import { randomAccessorProgram } from "./helpers/random-accessor-program.js";
import { check, checkAccessors, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TIMEOUT = { timeout: 120_000 };
const P = `function P(x) { this._x = x; }`;
const on = (target: string, key: string, descriptor: string): string =>
  `Object.defineProperty(${target}.prototype, "${key}", { ${descriptor} });`;
const GET = `get: function () { return this._x * 2; }`;
const SET = `set: function (v) { this._x = v + 1; }`;
const caught = (code: string): string =>
  `(function () { try { return ${code}; } catch (e) { return e instanceof TypeError ? "TypeError" : e; } })()`;

describe("#9702 accessors as direct calls", TIMEOUT, () => {
  it.each([
    ["a getter and a setter", on("P", "x", `${GET}, ${SET}`)],
    ["one after the other", on("P", "x", `configurable: true, ${GET}`) + on("P", "x", SET)],
    ["a function that runs once", `(function () { ${on("P", "x", `${GET}, ${SET}`)} })();`],
  ])("reads and stores with %s", (_, definition) =>
    checkAccessors(
      `${P} ${definition} function test() { var p = new P(3), a = p.x; p.x = 5; p.x += 1; p.x++; return [a, p.x, p._x, (p.x = 9)].join(); }`,
      ["p.x"],
    ),
  );

  it("does so for a class and its heirs", () =>
    checkAccessors(
      `class P { constructor(x) { this._x = x; } get x() { return this._x; } set x(v) { this._x = v; } }
      class Q extends P { constructor(x) { super(x); this.y = 1; } }
      function f(o) { return (o.x += 1); } function test() { return [f(new P(1)), f(new Q("a"))].join(); }`,
      ["o.x"],
    ));

  it("finds the accessor of an heir before that of its parent", () =>
    checkAccessors(
      `class A { constructor() { this.v = 1; } get x() { return this.v; } } class B extends A { constructor() { super(); } set x(v) { this.v = v; } }
      function test() { var b = new B(); b.x = 3; return [b.x, b.v].join(); }`,
      ["b.x"],
    ));

  it("tells receivers with an accessor, with a field and with nothing apart", () =>
    checkAccessors(
      `${P} ${on("P", "x", `${GET}, ${SET}`)} function Q(x) { this.x = x; } function R() { this._x = "r"; } ${on("R", "x", `get: function () { return this._x; }`)}
      function read(o) { return o.x; } function store(o) { o.x = 8; }
      function test() { return [new P(1), new Q(2), new R(), { x: 4 }].map(function (o) { store(o); return read(o); }).join(); }`,
      ["o.x"],
    ));

  it("throws for null and undefined", () =>
    checkAccessors(
      `${P} ${on("P", "x", `${GET}, ${SET}`)} function read(o) { return o.x; } function store(o) { o.x = 8; }
      function test() { store(new P(1)); return [read(new P(1)), ${caught("read(null)")}, ${caught("store(undefined)")}].join(); }`,
      ["o.x"],
    ));

  it.each([
    ["a getter", GET, ["p.x"]],
    ["a setter", SET, ["o.x", "p.x"]],
  ])("reads undefined, or stores nothing, where there is only %s", (_, accessor, accesses) =>
    checkAccessors(
      `${P} ${on("P", "x", accessor)} function strict(o) { "use strict"; o.x = 4; return "stored"; }
      function test() { var p = new P(3); p.x = 5; return [p.x, p._x, ${caught("strict(p)")}, p._x].join(); }`,
      accesses,
    ),
  );

  it("gives a throw of the accessor to the caller, and drops what a setter returns", () =>
    checkAccessors(
      `${P} ${on("P", "x", `get: function () { throw "no"; }, set: function (v) { if (v > 2) throw "big"; return 77; }`)}
      function test() { var p = new P(1); return [${caught("p.x")}, ${caught("(p.x = 5)")}, (p.x = 1)].join(); }`,
      ["p.x"],
    ));

  it("calls what a getter gives, on the receiver", () =>
    checkAccessors(
      `${P} function add(y) { return this._x + y; } ${on("P", "f", `get: function () { this._x++; return add; }`)}
      function test() { var p = new P(4); return [p.f(3), p.f(3)].join(); }`,
      ["p.f"],
    ));

  it("has fields of accessors' types", () =>
    check(
      `${P} ${on("P", "next", `get: function () { return this._n; }, set: function (v) { this._n = v; }`)}
      function test() { var a = new P(1), s = 0; a.next = new P(2); for (var c = a; c; c = c.next) s += c._x; return s; }`,
      ["P"],
    ));
});

describe("#9702 what stays general", TIMEOUT, () => {
  const program = (then: string, before = on("P", "x", `configurable: true, ${GET}`)): string =>
    `${P} ${before} function test() { var p = new P(1), r = [p.x]; ${then} r.push(p.x, Object.keys(p)); return r.join(); }`;
  it.each([
    ["an accessor that comes later", on("P", "x", GET), ""],
    ["another accessor", on("P", "x", `get: function () { return 7; }`)],
    ["delete", "delete P.prototype.x; p.x = 3;"],
    ["a property of the instance itself", `Object.defineProperty(p, "x", { value: 7 });`],
    ["another object above", "Object.setPrototypeOf(p, { x: 5 });"],
    [
      "a key that the file does not spell",
      `["x"].forEach(function (k) { Object.defineProperty(P.prototype, k, { value: 6 }); });`,
    ],
    ["Object.defineProperties", "", `Object.defineProperties(P.prototype, { x: { ${GET} } });`],
    ["a definition that a test decides", "", `if (P.length > 0) ${on("P", "x", GET)}`],
    ["one in `try`", "", `try { ${on("P", "x", GET)} } catch (e) {}`],
    ["one that `Reflect` makes", "", on("P", "x", GET).replace("Object", "Reflect")],
    [
      "a getter that can be missing",
      "",
      `var d = {}; if (P.length > 0) d.get = function () { return 5; }; Object.defineProperty(P.prototype, "x", d);`,
    ],
    ["one that takes a getter away", "", on("P", "x", `configurable: true, ${GET}`) + on("P", "x", "get: undefined")],
    ["one that makes a value of it", "", on("P", "x", `configurable: true, ${GET}`) + on("P", "x", "writable: true")],
    ["a getter that looks at its call", "", on("P", "x", "get: function () { return arguments.length; }")],
  ])("%s", (_, then, before?: string) => checkAccessors(program(then, before), []));
});

describe("#9702 methods that Object.defineProperty makes", TIMEOUT, () => {
  it.each([
    ["read-only", ""],
    ["writable", ", writable: true"],
  ])("answers for a %s one", (_, flag) =>
    check(
      `${P} ${on("P", "m", `value: function (a) { return this._x + a; }${flag}`)} function test() { return new P(3).m(2) + new P("q").m(1); }`,
      ["P"],
    ),
  );

  it("does not store over a read-only one", () =>
    check(
      `${P} ${on("P", "m", `value: function (a) { return this._x + a; }`)} function test() { var p = new P(3); p.m = 4; return p.m(2); }`,
      [],
    ));
});

describe("#9702 random programs", TIMEOUT, () => {
  it.each([1, 2])("states no type that a value does not have: %i", async (part) => {
    const wrong: string[] = [];
    for (let seed = part * 1_000; seed < part * 1_000 + 40; seed++)
      wrong.push(
        ...(await checkClaims(`${randomAccessorProgram(seed)} test();`)).wrong.map((claim) => `${seed}: ${claim}`),
      );
    expect(wrong).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("answers as the engine does: %i", async (seed) => {
    const source = randomAccessorProgram(seed);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
