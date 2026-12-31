// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10754: a class expression that is evaluated once is known as well as a class declaration. */
import { describe, expect, it } from "vitest";
import { check, directCalls, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** The parts of programs that use a class `A`, which `NAME` names in its own code. */
const CLASSES: readonly (readonly [what: string, heritage: string, members: string, use: string])[] = [
  [
    "methods that make others",
    "",
    "constructor(x) { this.x = x; } plus(o) { return new NAME(this.x + o.x); } static zero() { return new NAME(0); }",
    "new A(3).plus(A.zero()).plus(new A(4)).x",
  ],
  [
    "fields and a getter",
    "",
    "x = 2; y = this.x + 1; get sum() { return this.x + this.y; } next() { const o = new NAME(); o.x = this.sum; return o; }",
    "new A().next().sum",
  ],
  [
    "private elements",
    "",
    "#x; constructor(x) { this.#x = x; } #twice() { return 2 * this.#x; } is(o) { return o instanceof NAME; } get x() { return this.#twice(); }",
    "new A(4).x + ':' + new A(1).is(new A(2))",
  ],
  [
    "a parent",
    "extends Base",
    "constructor(x) { super(x); this.z = x; } copy() { return new NAME(this.z + this.y()); }",
    "new A(5).copy().copy().z",
  ],
  [
    "a static field that is an instance",
    "",
    "static first = new NAME(7); constructor(x) { this.x = x; } last() { return NAME.first; }",
    "new A(1).last().x",
  ],
];
const BASE = "class Base { constructor(x) { this.b = x; } y() { return this.b + 1; } }";

describe("#10754 a class expression", TIMEOUT, () => {
  it.each(CLASSES)("has a struct and direct calls as a declaration has: %s", async (_, heritage, members, use) => {
    const bodyOf = (name: string): string => `${heritage} { ${members.replaceAll("NAME", name)} }`;
    const callsWith = async (define: (body: string) => string, name: string): Promise<readonly string[]> => {
      const definition = define(bodyOf(name));
      await check(`${BASE} ${definition} function test() { return ${use}; }`, [name]);
      return directCalls().map((call) => call.replace(/\b(A|Own)\b/g, "It"));
    };
    const calls = await callsWith((body) => `class A ${body}`, "A");
    expect(await callsWith((body) => `const A = class A ${body};`, "A")).toEqual(calls);
    expect(await callsWith((body) => `var A = class Own ${body};`, "Own")).toEqual(calls);
    const run = "(function () { var A = class Own BODY; get = function () { return USE; }; })();";
    await check(
      `${BASE} var get; ${run.replace("BODY", () => bodyOf("Own")).replace("USE", () => use)} function test() { return get(); }`,
      ["Own"],
    );
  });
});

/** The program answers as in the JS engine, whatever structs it has. */
const agrees = async (source: string): Promise<void> => {
  for (const target of ["standalone", "linear"])
    expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
};

/** Runs the code, and gives what it passes to `see`. */
const programOf = (code: string): string =>
  `var out = []; function see(v) { out.push(String(v)); } ${code} function test() { return out.join(); }`;

describe("#10754 the own name of a class", TIMEOUT, () => {
  it.each([
    [
      "is another than the variable's",
      "var A = class B { me() { return B; } }; var a = new A(), C = A; A = null; see(a.me() === C);",
    ],
    [
      "is there once for each class of a loop",
      "var all = []; for (var i = 0; i < 2; i++) all.push(class B { me() { return B; } }); see(new all[0]().me() === all[0]); see(new all[1]().me() === all[1]);",
    ],
    [
      "is there once for each call",
      "function make(n) { return class B { me() { return B.n; } static n = n; }; } var A = make(1), C = make(2); see(new A().me()); see(new C().me());",
    ],
    [
      "hides a variable of the function around",
      "(function () { var B = 5, A = class B { me() { return typeof B; } }; see(new A().me()); see(B); })();",
    ],
    [
      "hides a variable that changes",
      "(function () { let B = 1; const A = class B { me() { return () => typeof B; } }; B++; see(new A().me()()); see(B); })();",
    ],
    [
      "is hidden by a parameter",
      "var A = class B { me(B) { return B; } other() { return typeof B; } }; see(new A().me(3)); see(new A().other());",
    ],
    [
      "cannot be written",
      "var A = class B { me() { try { B = 1; } catch (e) { return e.name + typeof B; } } }; see(new A().me());",
    ],
    [
      "is not there for its keys",
      "try { var A = class B { [B.name]() {} me() { return B; } }; } catch (e) { see(e.name); }",
    ],
    [
      "is not there for its parent",
      "try { var A = class B extends (() => B)() { me() { return B; } }; } catch (e) { see(e.name); }",
    ],
    [
      "is there for a parent's function later",
      "var get, A = class B extends (get = () => typeof B, Object) { me() { return B.name; } }; see(new A().me()); see(get());",
    ],
    [
      "is there for static code",
      "var A = class B { static n = B.name; static { see(typeof B + B.n); } me() { return B.n; } }; see(new A().me());",
    ],
    [
      "is known to `eval`",
      "var A = class B { me() { return eval('typeof B'); } two() { return B.name; } }; see(new A().me()); see(new A().two());",
    ],
    [
      "belongs to a class that may not be there",
      "var A = see.length > 5 ? class B { me() { return B; } } : class B { me() { return B.name; } }; see(new A().me());",
    ],
    [
      "stands twice in a file",
      "var A = class B { me() { return B.n; } static n = 1; }, C = class B { me() { return B.n; } static n = 2; }; see(new A().me()); see(new C().me());",
    ],
    [
      "stands in another class",
      "var A = class B { static C = class B { me() { return B.n; } static n = 2; }; me() { return B.n; } static n = 1; }; see(new A().me()); see(new A.C().me());",
    ],
  ])("%s", (_, code) => agrees(programOf(code)));
});

/** (#10754) Several class expressions belong to one unit, and none of these has a constructor that is one of its own. */
describe("#10754 several classes in one place", TIMEOUT, () => {
  const TWO = "var a = new A(), c = new C(); see(a.x + a.n(1)); see(c.x + c.n(2)); see(a.x + c.x);";
  it.each([
    [
      "variables",
      `var A = class _A { x = 1; n(v) { return this.x + v; } }; var C = class _C { x = 2; n(v) { return this.x * v; } }; ${TWO}`,
    ],
    [
      "classes without names",
      `var A = class { x = 1; n(v) { return this.x + v; } }, C = class { x = 2; n(v) { return this.x * v; } }; ${TWO}`,
    ],
    [
      "private fields",
      `var A = class { #y = 3; x = 1; n(v) { return this.#y + v; } }, C = class { #y = 4; x = 2; n(v) { return this.#y * v; } }; ${TWO}`,
    ],
    [
      "a child and its parent",
      `var A = class { x = 1; n(v) { return this.x + v; } }, C = class extends A { y = 2; n(v) { return super.n(v) + this.y; } }; ${TWO}`,
    ],
    ["a child without fields", `var A = class { x = 1; n(v) { return this.x + v; } }, C = class extends A {}; ${TWO}`],
    [
      "a function that runs once",
      `(function () { var A = class _A { x = 1; n(v) { return this.x + v; } }, C = class _C { x = 2; n(v) { return this.x * v; } }; ${TWO} })();`,
    ],
    [
      "values of an object literal",
      `var o = { A: class { x = 1; n(v) { return this.x + v; } }, C: class { x = 2; n(v) { return this.x * v; } } }, { A, C } = o; ${TWO}`,
    ],
    [
      "values of an array",
      `var [A, C] = [class { x = 1; n(v) { return this.x + v; } }, class { x = 2; n(v) { return this.x * v; } }]; ${TWO}`,
    ],
    [
      "a class and a literal",
      `var A = class { x = 1; n(v) { return this.x + v; } }, C = class { x = 2; n(v) { return { x: this.x * v }.x; } }; ${TWO}`,
    ],
    [
      "fields of a class",
      `class Outer { static A = class { x = 1; n(v) { return this.x + v; } }; static C = class { x = 2; n(v) { return this.x * v; } }; } var { A, C } = Outer; ${TWO}`,
    ],
    [
      "classes with the same prototype for every key",
      "var A = class { x = 1 }, C = class { x = 2 }; A.prototype.k = 5; C.prototype.k = 6; see(new A().k + new A().x); see(new C().k + new C().x);",
    ],
    [
      "a constructor beside them",
      `var A = class { constructor() { this.x = 1; } n(v) { return this.x + v; } }, B = class { x = 5; }, C = class { x = 2; n(v) { return this.x * v + new B().x; } }; ${TWO}`,
    ],
    [
      "one that a loop makes again",
      "var all = []; for (var i = 0; i < 2; i++) all.push(new (class { x = i; n() { return this.x; } })(), new (class { x = -i; n() { return this.x; } })()); for (var o of all) see(o.n());",
    ],
    [
      "one that a call makes again",
      "function make(k) { return [class { x = k; n() { return this.x; } }, class { x = -k; n() { return this.x; } }]; } for (var k of [1, 2]) for (var K of make(k)) see(new K().n());",
    ],
  ])("%s", (_, code) => agrees(programOf(code)));

  it("are known one by one", () =>
    check(
      "var A = class _A { x = 1; n() { return this.x; } }, C = class _C { x = 2; n() { return this.x; } }; function test() { return new A().n() + ':' + new C().n(); }",
      ["_A", "_C"],
    ));
});

describe("#10754 a class that a built-in makes an instance of", TIMEOUT, () => {
  const C = "var total = 0; class C { constructor(a) { this.n = 1; total += this.n; } exec() { return null; } }";
  it.each([
    ["/,/g", "'a,b'.split(r)"],
    ["/,/g", "[...'a,b'.matchAll(r)]"],
    ["Promise.resolve(1)", "r.then(() => 1)"],
    ["Promise.resolve(1)", "r.catch(() => 1)"],
    ["Promise.resolve(1)", "r.finally(() => 1)"],
  ])("is known to have that one too: %s, %s", (value, use) =>
    check(
      `${C} function test() { const c = new C(), r = ${value}; r["con" + "structor"] = { [Symbol.species]: C };
        try { ${use}; } catch (e) {} return total + ":" + c.n; }`,
      [],
    ),
  );
  it("needs no general path for a plain regular expression", () =>
    check(`${C} function test() { const c = new C(); 'a,b'.split(/,/); return total + ":" + c.n; }`, ["C"]));
});
