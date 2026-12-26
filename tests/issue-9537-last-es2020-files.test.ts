// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9537) A template names a fixture, time passes in a program without a clock, and a deleted Symbol method of
// %RegExp.prototype% is absent.
import { describe, expect, it } from "vitest";
import { computedFixtureSpecifiers } from "../scripts/test262-fixture-graph.mjs";
import { scriptPrints } from "./helpers/prepared-module-agreement.js";

describe("#9537 the fixtures a template names", () => {
  it("takes a template's text where a specifier is computed", () => {
    expect(computedFixtureSpecifiers("import(tag`./a_FIXTURE.js`);")).toEqual(["./a_FIXTURE.js"]);
  });

  it("takes no template of a comment, none with a substitution, and no import() inside one", () => {
    expect(computedFixtureSpecifiers("import(tag); // `./a_FIXTURE.js`")).toEqual([]);
    expect(computedFixtureSpecifiers("import(tag`./${a}_FIXTURE.js`);")).toEqual([]);
    expect(computedFixtureSpecifiers("eval(`import(name)`); f(`./a_FIXTURE.js`);")).toEqual([]);
  });
});

describe("#9537 the clock of a program without a host", () => {
  it("starts at the epoch and moves on, so that a wait ends", () =>
    scriptPrints(
      `const start = Date.now();
       let last = start, forward = true;
       while (last - start < 3) { const now = Date.now(); forward = forward && now >= last; last = now; }
       console.log(start + " " + last + " " + forward + " " + (new Date().getTime() >= last));`,
      {},
      "0 3 true true\n",
    ));
});

describe("#9537 a deleted Symbol method of RegExp.prototype", () => {
  it("is absent for a read and for the String method that asks for it", () =>
    scriptPrints(
      `const outcome = (run) => { try { return "" + run(); } catch (error) { return error.constructor.name; } };
       const before = typeof /a/[Symbol.matchAll];
       delete RegExp.prototype[Symbol.matchAll];
       delete RegExp.prototype[Symbol.search];
       console.log([before, typeof /a/[Symbol.matchAll], outcome(() => "ab".matchAll(/b/g)),
         outcome(() => "ab".search(/b/)), outcome(() => "ab".match(/b/))].join(" "));`,
      {},
      "function undefined TypeError TypeError b\n",
    ));
});
