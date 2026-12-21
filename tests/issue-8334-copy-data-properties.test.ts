// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("an object spread copies own enumerable properties in order and skips primitives", async () => {
  await agreesWithNode(
    `
    var log = "";
    var s = Symbol("s");
    var src = { a: 1, get b() { log += "g"; return 2; }, [s]: 3 };
    Object.defineProperty(src, "hidden", { value: 9, enumerable: false });
    var o = { z: 0, ...src, a: 7, ...null, ...undefined, ...5, ...true };
    var out = Object.keys(o).join() + "|" + o.a + o.b + o[s] + "|" + log + "|" + ("hidden" in o);
    var copied = Object.getOwnPropertyDescriptor(o, "b");
    out += "|" + copied.writable + copied.enumerable + copied.configurable + (copied.get === undefined);
    // CreateDataProperty defines: a setter on the prototype chain or an earlier accessor is not called.
    Object.defineProperty(Object.prototype, "q", { set: function () { log += "setter"; }, configurable: true });
    var defined = { set a(v) { log += "own"; }, ...{ a: 1, q: 2 } };
    out += "|" + defined.a + defined.q + log;
    delete Object.prototype.q;
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("an object rest element takes the keys its pattern did not read, in every pattern position", async () => {
  await agreesWithNode(
    `
    var k = "c";
    var { a, [k]: c, 1: one, ...rest } = { a: 1, b: 2, c: 3, d: 4, 1: 5, 2: 6 };
    var out = a + "|" + c + one + "|" + Object.keys(rest).join();
    var r2;
    ({ b: a, ...r2 } = { a: 1, b: 2, e: 5 });
    out += "|" + a + Object.keys(r2).join();
    var holder = {};
    ({ ...holder.inner } = { m: 1 });
    out += "|" + holder.inner.m;
    function f({ x, ...others }) { return x + ":" + Object.keys(others).join(); }
    out += "|" + f({ x: 1, y: 2, w: 3 });
    class C { m({ p, ...q }) { return p + Object.keys(q).join(); } static s([{ ...all }]) { return all.v; } }
    out += "|" + new C().m({ p: 1, t: 2 }) + C.s([{ v: 8 }]);
    for (var { h, ...tail } of [{ h: 1, i: 2 }]) out += "|" + h + Object.keys(tail).join();
    var { ...nested } = { deep: { ...{ n: 1 } } };
    out += "|" + nested.deep.n + (Object.getPrototypeOf(nested) === Object.prototype);
    try { var { ...none } = null; } catch (e) { out += "|" + (e instanceof TypeError); }
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("a string source ends at the named abort", async () => {
  const options = { ...runnerOptions(), deferTopLevelInit: true };
  await expect(
    abortsAtRunTime(
      `var o = { ...String("ab") };`,
      options,
      "CopyDataProperties of a string: needs its index properties",
    ),
  ).resolves.toBeDefined();
}, 180000);
