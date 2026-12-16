// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

describe("Prepared lexical for-in declarations", () => {
  it("initializes a fresh mutable binding for every iteration and shares it with its closures", async () => {
    await agreesWithNode(
      `
      var k = "outer", first, second, readFirst, readSecond, i = 0;
      for (let k in {a: 0, b: 0}) {
        var read = function () { return k; }, write = function (v) { k = v; };
        if (i++ === 0) { first = write; readFirst = read; }
        else { second = write; readSecond = read; }
      }
      var initial = readFirst() + readSecond();
      first(3); second(7);
      var changed = "";
      for (let k in {a: 0, b: 0}) { changed += k; k = 1; changed += k; }
      var out = initial + ":" + readFirst() + ":" + readSecond() + ":" + changed + ":" + k;
    `,
      true,
      runnerOptions(),
    );
  });

  it("keeps immutable keys in escaped closures and skips deleted keys without reading their value", async () => {
    await agreesWithNode(
      `
      var n = 0, first, second, i = 0;
      var obj = {get a() { n++; return 0; }, b: 1, c: 2};
      for (const key in obj) {
        if (i++ === 0) { first = function () { return key; }; delete obj.b; }
        else second = function () { return key; };
      }
      var out = first() + second() + n + ":" + typeof key;
    `,
      true,
      runnerOptions(),
    );
  });

  it("shadows the outer name in the receiver, including typeof and object initialization", async () => {
    await agreesWithNode(
      `
      var x = {old: 1}, out = "", calls = 0;
      try { for (let x in x) out += "bad"; } catch(e) { out += e instanceof ReferenceError; }
      try { for (const x in typeof x) out += "bad"; } catch(e) { out += e instanceof ReferenceError; }
      try { for (let x in {x, later: ++calls}) out += "bad"; } catch(e) { out += e instanceof ReferenceError; }
      out += calls + ":" + x.old;
    `,
      true,
      runnerOptions(),
    );
  });

  it("refuses observable receiver effects, retained uninitialized environments and immutable writes", async () => {
    for (const source of [
      "var calls=0; for(let x in {first:++calls, x}) {}",
      "var read; for(let x in (read=function(){return x;}, {a:1})) {}",
    ]) {
      expect(await refusal(source, runnerOptions())).toContain("uninitialized lexical binding");
    }
    for (const [program, reason] of [
      ["for(const x in {a:1}) x='changed';", "const-write"],
      [
        "var change; for(const x in {a:1}) change=function(){ x='changed'; }; change();",
        'mutable capture "x" has no cell',
      ],
    ] as const) {
      expect(() => new Function(program)()).toThrow(TypeError);
      expect(await refusal(program, runnerOptions())).toContain(reason);
    }
    expect(await refusal("for(let x in {a:1}) eval('x');", runnerOptions())).toMatch(/eval/);
  });
});
