// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9658: a function that is called where it stands is start-up code, and what its inner functions share is there once. */
import { describe, expect, it } from "vitest";
import { randomStartUpProgram } from "./helpers/random-start-up-program.js";
import { check, directCalls, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TIMEOUT = { timeout: 120_000 };
const POINT = `function P(x) { this.x = x; } P.prototype.plus = function (o) { return new P(this.x + o.x); };`;
/** The program answers as in the JS engine, whatever structs it has. */
const agrees = async (source: string): Promise<void> => expect((await run(source)).answer).toBe(engineAnswerOf(source));

describe("#9658 direct calls in code that runs once", TIMEOUT, () => {
  it("knows the methods that such code stores, and what they share", async () => {
    await check(
      `var NS = {}; (function () { var one = new P(1); ${POINT} NS.make = function (x) { return new P(x); };
        P.prototype.next = function () { return this.plus(one); }; })();
      function test() { return NS.make(4).next().next().x; }`,
      ["P"],
    );
    expect(directCalls()).toEqual(expect.arrayContaining(["this.plus", "NS.make"]));
  });

  it("knows constructors that hand on their arguments, as box2d has them", async () => {
    await check(
      `var NS = {}; (function () { function V() { V.init.apply(this, arguments); this.constructor === V && this.init.apply(this, arguments); } NS.V = V; })();
      (function () { var V = NS.V; V.init = function () { this.x = 0; }; V.prototype.init = function (x) { this.x = x; };
        V.prototype.copy = function () { return new V(this.x); }; })();
      function test() { return new NS.V(3).copy().x; }`,
      ["V"],
    );
    expect(directCalls()).toEqual(expect.arrayContaining(["this.init.apply"]));
  });

  it("knows that a polyfill for `Object.defineProperty` does not run", async () => {
    await check(
      `${POINT} (function () { if (!(Object.defineProperty instanceof Function) && Object.prototype.__defineGetter__ instanceof Function)
          Object.defineProperty = function (o, k, d) { o.__defineGetter__(k, d.get); }; })();
      function Q() {} Object.defineProperty(Q.prototype, "twice", { get: function () { return 2; } });
      function test() { return new P(3).plus(new P(4)).x + new Q().twice; }`,
      ["P", "Q"],
    );
  });

  it.each([
    ["is replaced", "Object.defineProperty = 1;"],
    ["is deleted", "delete Object.defineProperty;"],
  ])("runs the polyfill where the function %s", async (_, change) => {
    await agrees(
      `var out = "none"; ${change} if (!(Object.defineProperty instanceof Function)) out = "own";
      ${POINT} function test() { return out + new P(1).x; }`,
    );
  });
});

describe("#9658 names of one run", TIMEOUT, () => {
  it.each([
    ["read before their store", "see(early()); var a = new P(2); function early() { return a; } see(early().x);"],
    ["with several declarations", "var a = 1; var a = new P(a); function a() {} see((function () { return a.x; })());"],
    [
      "of a function that is replaced",
      "function a() { return 1; } var f = function () { return a(); }; see(f()); a = function () { return new P(5).x; }; see(f());",
    ],
    ["that a parameter has too", "(function (a) { var a; see((function () { return a.x; })()); })(new P(6));"],
    [
      "that a `catch` hides",
      "var e = new P(1); try { throw new P(2); } catch (e) { see(function () { return e.x; }()); } see(function () { return e.x; }());",
    ],
    [
      "that a loop gives values",
      "for (var k in { q: 1 }) keep(function () { return k; }); for (var i = 0; i < 2; i++) { var p = new P(i); keep(function () { return p.x; }); } show();",
    ],
    [
      "of code that returns early",
      "var a = new P(1); keep(function () { return a.x; }); if (a.x) return show(); a = null;",
    ],
    [
      "in a function inside",
      "(function () { var a = new P(7); keep(function () { return a.x; }); })(); (function () { var a = new P(8); keep(function () { return a.x; }); })(); show();",
    ],
    [
      "of code in a loop",
      "for (var i = 0; i < 3; i++) (function () { var a = new P(i); keep(function () { return a.x; }); })(); show();",
    ],
    [
      "of code that calls itself",
      "(function () { var a = new P(kept.length); keep(function () { return a.x; }); if (kept.length < 3) arguments.callee(); })(); show();",
    ],
    [
      "of code that has a name",
      "(function again(n) { var a = new P(n); keep(function () { return a.x; }); if (n) again(n - 1); })(2); show();",
    ],
    [
      "of code that gives a value",
      "var M = (function () { var a = new P(3); return { get: function () { return a.x; } }; })(); see(M.get());",
    ],
  ])("%s", async (_, code) => {
    await agrees(
      `var out = [], kept = []; ${POINT} function see(v) { out.push(typeof v === "object" ? "object" : v); }
      function keep(f) { kept.push(f); } function show() { for (var i = 0; i < kept.length; i++) see(kept[i]()); }
      (function () { ${code} })(); function test() { return out.join() + new P(1).plus(new P(1)).x; }`,
    );
  });

  it.each([
    ["the key of a method", "({ [again()]() {} });"],
    ["the key of a getter", "({ get [again()]() { return 1; } });"],
    ["the key of a class member", "(class { static [again()]() {} });"],
    ["a default value", "(function (x) { })(((x = again()) => x)());"],
  ])("knows that a function can call itself by its `arguments` in %s", (_, code) =>
    agrees(
      `var out = [], n = 0; ${POINT} (function () { var a = new P(n), S = {}; S.k = n; out.push(function () { return a.x + "" + S.k; });
      ${code.replace("again()", "n++ < 2 && arguments.callee()")} })();
      function test() { return out[0]() + "," + out[1]() + "," + out[2](); }`,
    ),
  );

  it("runs through `Function.prototype.call` as often as that does", async () => {
    await agrees(
      `var out = []; ${POINT} var call = Function.prototype.call; Function.prototype.call = function () { this(); this(); };
      (function () { var a = new P(out.length); out.push(function () { return a.x; }); }).call(null); Function.prototype.call = call;
      function test() { return out[0]() + "," + out[1]() + new P(1).x; }`,
    );
  });
});

describe("#9658 random programs", TIMEOUT, () => {
  it.each([1, 2, 3])("states no type that a value does not have: %i", async (part) => {
    const wrong: string[] = [];
    for (let seed = part * 1_000; seed < part * 1_000 + 40; seed++)
      wrong.push(...(await checkClaims(randomStartUpProgram(seed))).wrong.map((claim) => `${seed}: ${claim}`));
    expect(wrong).toEqual([]);
  });

  it.each([2004, 2005, 2006, 2007, 4, 5, 6, 7])("answers as the engine does: %i", async (seed) => {
    await agrees(`${randomStartUpProgram(seed)} function test() { return out; }`);
  });
});
