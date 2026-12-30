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
  "read the method before an argument replaces it": `
    function swap() { Array.isArray = function () { return this === Array ? 7 : 9; }; return []; }
    const first = Array.isArray(swap());
    return (first === true ? 10 : 0) + Array.isArray(null);`,
  "an own getter can reenter the same read": `
    function test() { return Array.isArray([]); }
    let count = test() ? 1 : 0;
    Object.defineProperty(Array, "isArray", {configurable: true, get() {
      count = count * 10 + (this === Array ? 2 : 9);
      Object.defineProperty(Array, "isArray", {value() { return 3; }});
      const inner = test();
      return function () { return 10 * inner + 4; };
    }});
    const result = test();
    return count * 1000 + result * 10 + test();`,
  "delete, inherit, replace and read null": `
    const original = Array.isArray;
    Array.isArray = null;
    let n = Array.isArray === null ? 3 : 7;
    delete Array.isArray;
    Function.prototype.isArray = function () { return this === Array ? 2 : 8; };
    n = 10 * n + Array.isArray([]);
    Array.isArray = original;
    return n * 10 + (Array.isArray([]) ? 4 : 9);`,
  "growth of the constructor's table and overwrite": `
    let n = Array.isArray([]) ? 1 : 0;
    for (let i=0; i<80; i++) Array["extra" + i] = i;
    const C = Array;
    Object.assign(C, {isArray() { return this === C ? 5 : 6; }});
    return n * 10 + Array.isArray(7);`,
  "nested and revoked proxies": `
    const p = Proxy.revocable([], {});
    const outer = new Proxy(p.proxy, {});
    let n = Array.isArray(outer) ? 1 : 0;
    try { Array.isArray(outer, p.revoke()); } catch (e) { if (e instanceof TypeError) n += 2; }
    return n + (ArrayBuffer.isView(new Proxy(new Uint8Array(1), {})) ? 4 : 0);`,
};

function callsInRun(source: string, backend: Backend) {
  const { ir } = finalIr("input.js", source, backend);
  const calls: string[] = [];
  forEachBodyInstruction(ir.functions.find((f) => f.name === "run")!, (i) => {
    const name = calledIntrinsic(i);
    if (name) calls.push(name);
  });
  return calls;
}

describe.each<Backend>(["wasmgc", "linear"])("#10446 realm brand tests (%s)", (backend) => {
  it.each(Object.entries(examples))("%s", async (_, body) => expectSameNumber(["", body], backend));
  it("retains a normal Get on a miss for a replaceable static", () => {
    const calls = callsInRun(
      "export function run(x) { const result = Array.isArray(x); Array.isArray = x; return result; }",
      backend,
    );
    expect(calls).toContain("js.object.try-read-array-test");
    expect(calls).toContain("js.object.get");
  });
  it("uses one layout check without reading the pristine method", () => {
    const calls = callsInRun(
      "export function test(o, k) { return !!o[k]; } export function run(x) { return Array.isArray(x); }",
      backend,
    );
    expect(calls.filter((n) => n.startsWith("js.object.") || n.includes(".is_"))).toEqual(["js.object.has-brand"]);
  });
});
