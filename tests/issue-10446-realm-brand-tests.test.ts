// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { calledIntrinsic, forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { type Backend, expectSameNumber } from "./helpers/number-programs.js";

const examples = {
  "primitive inputs and absent argument": `
    return Array.isArray() || Array.isArray("x") || Array.isArray(null) || Array.isArray(4);`,
  "mixed layouts and detached calls": `
    const values = [[], {}, null, undefined, "a", true, 1, new Error(), new Uint8Array(2), function () {}];
    const held = Array.isArray;
    let n = 0;
    for (const x of values) n = n * 8 + (held(x) ? 1 : 0) + (Array.isArray(x) ? 2 : 0)
      + (ArrayBuffer.isView(x) ? 4 : 0);
    return n;`,
  "extra arguments run before the test": `
    let x = [], calls = 0;
    const first = Array.isArray(x, x = {}, ++calls);
    try { Array.isArray(x, (() => { throw 7; })()); } catch (e) { calls += e; }
    return calls * 4 + first * 2 + Array.isArray(x);`,
  "replacement through an alias, local binding and spread": `
    const alias = Array;
    alias.isArray = function (v) { return this === alias ? arguments.length : -1; };
    function f(Array) { return Array.isArray(1); }
    return Array.isArray([], 2) * 100 + Array.isArray(...[[]]) * 10 + f({isArray(){return 4;}});`,
  "computed writer through a constructor": `
    const write = "define" + "Property", field = "is" + "Array";
    Object[write]([].constructor, field, {value() {return 8;}});
    return Array.isArray(7);`,
  "accessor before argument side effects": `
    let n = 0;
    Object.defineProperty(Array, "isArray", {get() { n = n * 10 + 1; return function () { return n; }; }});
    return Array.isArray(n = n * 10 + 2);`,
  "nested and revoked proxies": `
    const p = Proxy.revocable([], {});
    const outer = new Proxy(p.proxy, {});
    let n = Array.isArray(outer) ? 1 : 0;
    try { Array.isArray(outer, p.revoke()); } catch (e) { if (e instanceof TypeError) n += 2; }
    return n + (ArrayBuffer.isView(new Proxy(new Uint8Array(1), {})) ? 4 : 0);`,
};

describe.each<Backend>(["wasmgc", "linear"])("#10446 realm brand tests (%s)", (backend) => {
  it.each(Object.entries(examples))("%s", async (_, body) => expectSameNumber(["", body], backend));
  it("uses one layout check without reading the pristine method", () => {
    const { ir } = finalIr(
      "input.js",
      "export function test(o, k) { return !!o[k]; } export function run(x) { return Array.isArray(x); }",
      backend,
    );
    const calls: string[] = [];
    forEachBodyInstruction(ir.functions.find((f) => f.name === "run")!, (i) => {
      const name = calledIntrinsic(i);
      if (name) calls.push(name);
    });
    expect(calls.filter((n) => n.startsWith("js.object.") || n.includes(".is_"))).toEqual(["js.object.has-brand"]);
  });
});
