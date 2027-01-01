// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10808: a class, `let` or `const` of a function that runs once is known as one at the top of a file is. */
import { describe, expect, it } from "vitest";
import { agrees, check, engineAnswerOf, namesInGlobals, programOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };
const VEC = "class Vec { constructor(x) { this.x = x; } plus(o) { return new Vec(this.x + o.x); } }";

describe("#10808 the classes of a function that runs once have structs", TIMEOUT, () => {
  it.each([
    ["a class", `${VEC} get = () => new Vec(1).plus(new Vec(2)).x;`, ["Vec"], ["Vec"]],
    [
      "classes that use each other",
      `class Big extends Vec2 { twice() { return new Pair(this, this).sum(); } } class Pair { constructor(a, b) { this.a = a; this.b = b; } sum() { return this.a.x + this.b.x; } } get = () => new Big(3).twice();`,
      ["Big", "Pair"],
      ["Big", "Pair"],
    ],
    [
      "names of built-in classes",
      "class Set { constructor() { this.n = 0; } add(v) { this.n += v; return this; } } class Map extends Set { size() { return this.n; } } get = () => new Map().add(2).add(3).size();",
      ["Map"],
      ["Map"],
    ],
    [
      "class expressions in constants",
      "const Vec = class { constructor(x) { this.x = x; } next() { return new Last(this.x); } }; const Last = class { constructor(x) { this.y = x + 1; } }; get = () => new Vec(1).next().y;",
      ["Last", "Vec"],
      ["Last", "Vec"],
    ],
    [
      "a class from a pattern",
      `const { Vec: Own } = { Vec: ${VEC} }; class Two { constructor() { this.v = new Own(2); } } get = () => new Two().v.plus(new Own(1)).x;`,
      ["Two", "Vec"],
      ["Own", "Two", "Vec"],
    ],
  ])("%s", async (_, body, sealed, inGlobals) => {
    const first = body.includes("Vec2") ? "class Vec2 { constructor(x) { this.x = x; } }" : "";
    await check(
      `var get; (function () { "use strict"; ${first} ${body} })(); function test() { return get(); }`,
      sealed,
    );
    expect(namesInGlobals()).toEqual(inGlobals);
  });
  it("in a module that a bundler keeps in a function", async () => {
    const source =
      programOf(`var cjs = (run, mod) => () => (mod || run((mod = { exports: {} }).exports, mod), mod.exports);
      var vec = cjs((exports) => { ${VEC} exports.Vec = Vec; });
      var big = cjs((exports) => { const { Vec } = vec(); class Big extends Vec { twice() { return new Pair(this).sum(); } } class Pair { constructor(a) { this.a = a; } sum() { return this.a.plus(this.a).x; } } exports.make = (n) => new Big(n); });
      const { make } = big(); see(make(4).twice());`);
    for (const target of ["standalone", "linear"])
      expect(await run(source, "real", { target })).toEqual({
        answer: engineAnswerOf(source),
        sealed: ["Big", "Pair", "Vec"],
      });
  });
});

/** `name()` says what the code finds: a type, or the name of the error. */
const TRY = "const look = (read) => { try { return read(); } catch (e) { return e.name; } };";

/** With the names that have a global of their own. */
const PROGRAMS: readonly (readonly [what: string, body: string, inGlobals: string])[] = [
  ["a class read too early", "const is = () => look(() => typeof Late); see(is()); class Late {} see(is());", "look"],
  [
    "a class made too early",
    "class First { make() { return new Late().v; } } see(look(() => new First().make())); class Late { v = 1; } see(new First().make());",
    "First",
  ],
  ["a constant read too early", "see(look(() => late)); const late = list.length; see(look(() => late));", ""],
  [
    "a store that comes too early",
    "const put = () => look(() => (n = 5)); see(put()); let n = 1; see(n); see(put()); see(n);",
    "look",
  ],
  [
    "a sum that comes too early",
    "const add = () => look(() => (n += 5)); see(add()); let n = 1; see(add()); see(n);",
    "look",
  ],
  [
    "a pattern that comes too early",
    "const put = () => look(() => { [n] = list; return n; }); see(put()); let n = 1; see(put());",
    "look",
  ],
  [
    "a loop that comes too early",
    "const put = () => look(() => { for (n of list); return 1; }); see(put()); let n = 1; see(put()); see(n);",
    "look",
  ],
  [
    "a loop over keys that comes too early",
    "const put = () => look(() => { for (n in given); return 1; }); see(put()); let n = 1; see(put()); see(n);",
    "look",
  ],
  [
    "a loop over a constant that comes too early",
    "const put = () => look(() => { for (c of list); return 1; }); see(put()); const c = 1; see(put()); see(c);",
    "look",
  ],
  [
    "a declaration called too early",
    "see(look(() => size())); function size() { return n + 1; } let n = 2; see(size());",
    "size",
  ],
  [
    "a store in a constant",
    "const c = 1; const put = () => look(() => { c = 2; }); see(put()); see(c); const { d } = { d: 3 }; see(look(() => { d++; })); see(d);",
    "c d look",
  ],
  [
    "a store in a class",
    "class A { me() { return A; } } const First = A; A = null; see(new First().me() === First); see(A);",
    "A",
  ],
  [
    "a static field that looks from outside",
    "const is = () => look(() => typeof A); class A { static seen = is(); static own = typeof A; static { see(is()); } } see(A.seen + A.own + is());",
    "look",
  ],
  [
    "a static field that makes one",
    "class A { static one = new A(4); constructor(v) { this.v = v; } next() { return new A(this.v + 1); } } see(A.one.next().v);",
    "A",
  ],
  [
    "a field that names its class in a block",
    "const all = []; if (list.length) { class A { v = A.n; static n = 4; } all.push(new A().v); } see(all.join());",
    "",
  ],
  [
    "a field that names its class, which a function above makes",
    "see(typeof make); class A { id = A.next++; static next = 5; } const both = () => make().id + make().id; see(both()); function make() { return new A(); }",
    "make",
  ],
  [
    "a parent that is itself",
    "see(look(() => { class A extends A {} return 1; })); class B { static x = look(() => B.name); } see(B.x);",
    "B",
  ],
  [
    "a computed name that looks early",
    "const is = () => look(() => typeof A); class A { [is()]() { return 1; } } see(Object.getOwnPropertyNames(A.prototype).join());",
    "is look",
  ],
  [
    "a throw before the class",
    "var keep; try { (() => { keep = () => look(() => typeof Late); throw 1; class Late {} })(); } catch (e) { see(e); } see(keep());",
    "keep look",
  ],
  [
    "a return before the class",
    "const keep = (() => { const is = () => look(() => typeof Late); if (list.length) return is; class Late {} return is; })(); see(keep());",
    "look",
  ],
  [
    "a name of an inner block",
    "const v = 1; const get = () => v; { const v = 2; see(get() + v); { class v {} see(typeof v); } } see(get());",
    "",
  ],
  [
    "constants of loops",
    "const all = []; for (const v of list) all.push(() => v); for (let i = 0; i < 2; i++) all.push(() => i); see(all.map((f) => f()).join());",
    "",
  ],
  [
    "a class of a loop",
    "const all = []; for (let i = 0; i < 2; i++) { class A { get() { return i; } } all.push(new A()); } see(all.map((a) => a.get()).join() + (all[0].constructor === all[1].constructor));",
    "",
  ],
  [
    "numbers",
    "let n = list.length, sum = 0.5; const add = (v) => { n += v; sum *= n; return sum; }; see(add(1)); see(add(given.p)); see(n);",
    "n sum",
  ],
  [
    "a number that becomes a text",
    "let n = 1; const add = (v) => (n += v); see(add(1)); see(add('x')); see(typeof n);",
    "n",
  ],
  [
    "a variable without a value",
    "let cache, count = 0; const get = () => (cache ??= { at: ++count }); see(typeof cache); see(get().at); see(get().at); see(count);",
    "cache count",
  ],
  [
    "patterns",
    "const { p, q: [a, b = p] = [7], ...rest } = given; const [x, , y = x] = list; const get = () => [p, a, b, x, y, Object.keys(rest).join()].join('/'); see(get());",
    "a b p rest x y",
  ],
  [
    "variables that get a value later",
    "let first, sum; const get = () => first; see(get()); first = list; sum = 4; const add = () => (sum += get()[0]); see(add()); see(add());",
    "first get sum",
  ],
  ["a pattern that throws", "see(look(() => { const { a: { b } } = given; return () => b; }));", "b"],
  [
    "functions in constants",
    "const square = (x) => x * x; const fact = (n) => (n < 2 ? 1 : n * fact(n - 1)); let sum = 0; for (const v of list) sum += square(v) + fact(v); see(sum); see(square.name + fact.name);",
    "fact",
  ],
  [
    "names of classes",
    "const A = class {}; const B = class Own { static who() { return Own.name; } }; class C extends A { who() { return new.target; } } see(A.name + B.name + B.who() + C.name); see(new C() instanceof A);",
    "Own",
  ],
  [
    "private names",
    "class Count { static #all = 0; #own; constructor() { this.#own = ++Count.#all; } get own() { return this.#own; } static get all() { return Count.#all; } } new Count(); see(new Count().own + Count.all);",
    "Count",
  ],
  ["text that reads names", "const secret = 4; class Hidden { v = secret; } see(eval('new Hidden().v + secret'));", ""],
  [
    "a generator",
    "const steps = function* () { yield typeof First; yield new First().v; }; const walk = steps(); class First { v = 1; } see(walk.next().value); see(walk.next().value);",
    "",
  ],
  [
    "a switch",
    "switch (given.p) { case 1: class A {} default: see(look(() => typeof A)); } const A = 1; see((() => A)());",
    "",
  ],
];

/** Names have globals only in a program with structs. */
const POINT = "class Point { constructor(x) { this.x = x; } up(o) { return new Point(this.x + o.x); } }";

describe(
  "#10808 a program answers as in the engine, in functions called in place and in a module, with",
  TIMEOUT,
  () => {
    it.each(PROGRAMS)("%s", async (_, body, inGlobals) => {
      await agrees(
        programOf(`${POINT} see(new Point(1).up(new Point(2)).x); var list = [4, 5, 6], given = { p: 3, z: 1 };
        (function () { "use strict"; ${TRY} ${body} })();
        (() => { ${TRY} ${body} })();
        var cjs = (run, mod) => () => (mod || run((mod = { exports: {} }).exports, mod), mod.exports);
        var load = cjs((exports) => { ${TRY} ${body} }); load(); load();`),
      );
      expect([...new Set(namesInGlobals())].join(" ")).toBe(inGlobals);
    });
  },
);
