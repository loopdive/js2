// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9410: `new F(…)`, `F.call(this, …)` and `F.superConstructor.call(this, …)` of a function declaration, and a call
 * through a `this` that is one object, go to a typed body. Each program runs with such calls, without them, and in the
 * JS engine; the three answers are the same.
 */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { checkCalls, directConstructions, engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

const INHERIT = `
Object.defineProperty(Object.prototype, "inheritsFrom", { value: function (shuper) {
  function Inheriter() { }
  Inheriter.prototype = shuper.prototype;
  this.prototype = new Inheriter();
  this.superConstructor = shuper;
} });
`;
/** A base class and one that calls it as Octane's deltablue does. */
const CLASSES = `${INHERIT}
function Base(n) { this.n = n; this.log = "b"; }
Base.prototype.sum = function () { return this.n + 1; };
function Derived(n, m) { Derived.superConstructor.call(this, n); this.m = m; }
Derived.inheritsFrom(Base);
Derived.prototype.both = function () { return this.sum() + this.m; };
`;
const SUPER = "Derived.superConstructor.call";
/** The program gives every function that method. */
const INHERITS = "Derived.inheritsFrom";

/** The answer is the engine's, and no claim about the program is wrong in a run. */
async function agrees(source: string): Promise<void> {
  const { wrong } = checkStructs(source.replace("function test", "export function test"), "test();");
  expect(wrong).toEqual([]);
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
}

describe("#9410 direct calls of function declarations", { timeout: 120_000 }, () => {
  it("run a declared constructor and the one it calls", async () => {
    const source = `${CLASSES} function test() { var d = new Derived(1.5, 2), b = new Base(7);
      return [d.both(), d.log, d.n, b.sum(), d instanceof Base, d instanceof Derived, b instanceof Derived,
        Derived.length].join(); }`;
    await checkCalls(source, [INHERITS, SUPER, "d.both", "b.sum", "this.sum"]);
    expect(await directConstructions(source)).toEqual(["new Derived(1.5, 2)", "new Base(7)"]);
  });

  it("run a chain of three, in the order of the source", () =>
    checkCalls(
      `${CLASSES} var log = "";
      function Third(n) { log += "3"; Third.superConstructor.call(this, n, n * 2); log += this.m; this.n += 1; }
      Third.inheritsFrom(Derived);
      function test() { var t = new Third(4), u = new Third(0.5); return log + t.both() + u.both() + (t instanceof Base); }`,
      [INHERITS, "Third.inheritsFrom", SUPER, "Third.superConstructor.call", "t.both", "u.both", "this.sum"],
    ));

  it("call another function through a `this` that is one object", () =>
    checkCalls(
      `function S(v) { this.v = v; }
      S.weaker = function (a, b) { return a.v > b.v; };
      S.weakest = function (a, b) { return this.weaker(a, b) ? a : b; };
      function test() { var a = new S(1), b = new S(2); return S.weakest(a, b).v + "," + S.weakest(b, a).v; }`,
      ["S.weakest", "this.weaker"],
    ));

  it("run a method that is a declaration, which other calls reach as a function", () =>
    checkCalls(
      `function P(x) { this.x = x; this.f = null; }
      /** @param {number} n @return {number} */
      function scaled(p, n) { return p.x * n; }
      function keep(n) { var self = this; this.f = function () { return self.x + n; }; return this; }
      function count(n) { return n > 0 ? this.count(n - 1) + 1 : 0; }
      P.prototype.scaled = scaled; P.prototype.keep = keep; P.prototype.count = count;
      function test() { var p = new P(3), q = new P(4), f = scaled, o = { scaled: scaled };
        return [p.scaled(q, 2), scaled(p, 2), scaled.call(null, q, 3), f(p, 5), o.scaled(p, 6), [q].map(scaled).join(),
          p.keep(1).f(), q.keep(2).f(), p.f(), p.count(5), scaled.length, scaled.name].join(); }`,
      ["o.scaled", "p.count", "p.keep", "p.scaled", "q.keep", "scaled.call", "this.count"],
    ));

  it.each([
    ["a declaration", "P.prototype.f = f; function f(n, o) { o = first; return o.x + n; }"],
    ["an expression", "P.prototype.f = function (n, o) { o = first; return o.x + n; };"],
  ])("copy the body of %s that stores an instance in its parameter", (_, method) =>
    checkCalls(
      `function P(x) { this.x = x; } ${method} var first = new P(1);
      function test() { return first.f(2, first) + first.f.call(first, 3, new P(9)); }`,
      ["first.f", "first.f.call"],
    ),
  );

  it("throw from a declaration that direct and other calls run", () =>
    checkCalls(
      `function P(x) { this.x = x; } function fail(n) { if (n > this.x) throw new TypeError("big" + n); return n; }
      P.prototype.fail = fail;
      function test() { var p = new P(2), s = "";
        for (var i = 1; i < 4; i++) try { s += p.fail(i); s += fail.call(p, i + 1); } catch (e) { s += e.message; }
        return s; }`,
      ["fail.call", "p.fail"],
    ));

  it("give undefined for a missing argument, and drop one too many", () =>
    checkCalls(
      `${CLASSES} function test() { var a = new Derived(1), b = new Derived(1, 2, 3), c = new Derived();
        return [a.m, b.m, c.n, c.m, a.both(), b.both()].join(); }`,
      [INHERITS, SUPER, "a.both", "b.both", "this.sum"],
    ));

  it("let an exception of either constructor through", () =>
    checkCalls(
      `${INHERIT} var made = 0;
      function Base(n) { this.n = n; if (n < 0) throw new RangeError("low"); made++; }
      Base.prototype.get = function () { return this.n; };
      function Derived(n) { this.m = 1; Derived.superConstructor.call(this, n); this.m = 2; if (n > 9) throw this; }
      Derived.inheritsFrom(Base);
      function test() { var out = [];
        for (var n = -1; n < 20; n += 10) try { out.push(new Derived(n).get()); } catch (e) {
          out.push(e instanceof Derived ? "own" + e.m : e.name + e.message); }
        return out.join() + made; }`,
      [INHERITS, SUPER],
    ));

  it.each([
    ["returns another object", "function F(n) { this.n = n; if (n > 1) return { n: 0 }; }"],
    ["returns another instance", "var last = null; function F(n) { this.n = n; if (last) return last; last = this; }"],
    ["returns a number", "function F(n) { this.n = n; return 5; }"],
    ["makes a function", "function F(n) { this.n = n; this.f = function () { return n + 1; }; }"],
    ["uses `arguments`", "function F(n) { this.n = arguments.length + n; }"],
    ["stores in its parameter", "function F(n) { n = n + 1; this.n = n; for (; n < 9; n++) this.n += n; }"],
    ["reads its own name", "function F(n) { this.n = n; F.count = (F.count || 0) + 1; this.count = F.count; }"],
    ["tests `new.target`", "function F(n) { this.n = new.target === F ? n : -1; }"],
    ["has a default", "function F(n, m = n + 1) { this.n = m; }"],
  ])("agree where a constructor %s", (_, declaration) =>
    expect(
      agrees(`${declaration} function test() { var a = new F(1), b = new F(2), c = new F(3);
        return [a.n, b.n, c.n, a.count, c.count, a.f && a.f(), a === b, b === c, b instanceof F].join(); }`),
    ).resolves.toBeUndefined(),
  );

  it.each([
    ["is replaced", "Derived.superConstructor = Other;"],
    ["is replaced on a condition", "if (out.length > 0) Derived.superConstructor = Other;"],
    ["is deleted", "delete Derived.superConstructor;"],
    ["has a getter", "Object.defineProperty(Derived, 'superConstructor', { get: function () { return Other; } });"],
    ["is reached through a computed key", "var k = 'super' + 'Constructor'; Derived[k] = Other;"],
    ["gets a `call` of its own", "Base.call = function (self, n) { self.n = n * 100; };"],
    ["loses `call` for every function", "Function.prototype.call = function (self, n) { self.n = -n; };"],
    ["is a reassigned declaration", "Base = Other; Derived.superConstructor = Base;"],
  ])("agree where the called constructor %s", (_, change) =>
    expect(
      agrees(`${CLASSES} ${REPORT} function Other(n) { this.n = n * 10; }
        function make(n) { var d = new Derived(n, 1); return [d.n, d.m, d.log, d instanceof Base].join(); }
        function test() { t(function () { return make(1); }); ${change} t(function () { return make(2); }); return out.join(";"); }`),
    ).resolves.toBeUndefined(),
  );

  it("agree where a prototype method changes after the first instance", () =>
    agrees(`${CLASSES} function test() { var d = new Derived(1, 2), s = d.both();
      Base.prototype.sum = function () { return 100; }; s += "," + d.both() + "," + new Derived(3, 4).both();
      Derived.prototype = { both: function () { return "new"; } }; return s + "," + d.both() + "," + new Derived(5, 6).both(); }`));

  it("agree where a constructor is called before its `inheritsFrom`, and after", () =>
    agrees(`${REPORT} ${INHERIT} function Base(n) { this.n = n; }
      function Derived(n) { Derived.superConstructor.call(this, n); }
      t(function () { return new Derived(1).n; });
      Derived.inheritsFrom(Base);
      Base.prototype.get = function () { return this.n; };
      function test() { t(function () { return new Derived(2).get(); }); return out.join(); }`));

  it("agree where a constructor also runs as a function, and with another `this`", () =>
    agrees(`${CLASSES} function test() { var o = {}, d = new Derived(1, 2); Base.call(o, 5); Base.apply(o, [6]);
      var f = Base; f.call(d, "text"); return [o.n, o.log, d.n, d.both(), typeof f].join(); }`));

  it("agree where `this` is no longer one object", () =>
    agrees(`function S(v) { this.v = v; }
      S.weaker = function (a, b) { return a.v > b.v; };
      S.weakest = function (a, b) { return this.weaker(a, b) ? a : b; };
      function test() { var a = new S(1), b = new S(2), f = S.weakest, other = { weaker: function () { return true; }, f: f };
        var s = [S.weakest(b, a).v, other.f(b, a).v, f.call(other, b, a).v];
        S.weaker = function () { return false; }; s.push(S.weakest(a, b).v, S.weakest(b, a).v); return s.join(); }`));
});
