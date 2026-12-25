// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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

  // (#9111) The receiver reads the head's name after its own effects, and a closure keeps the uninitialized binding.
  it("throws on a receiver's read where it happens, and on one a closure makes later", async () => {
    await agreesWithNode(
      `
      var calls = 0, read, out = "";
      try { for (let x in {first: ++calls, x}) out += "bad"; } catch (e) { out += e instanceof ReferenceError; }
      for (let x in (read = function () { return x; }, {a: 1})) out += x;
      try { read(); out += "bad"; } catch (e) { out += e instanceof ReferenceError; }
      out += calls;
    `,
      true,
      runnerOptions(),
    );
  });

  it("is the binding an eval in the loop reads, uninitialized in the head", () =>
    agreesWithNode(
      `var out = "";
for (let x in {a:1}) out += eval("x");
try { for (let x in {a:eval("x")}) {} } catch (e) { out += e.name; }`,
      true,
      runnerOptions(),
    ));
});
