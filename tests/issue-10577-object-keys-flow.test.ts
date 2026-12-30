// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { calledIntrinsic, forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { watFunctionNames } from "./helpers/wat-functions.js";
import {
  type Backend,
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  expectSameNumber,
} from "./helpers/number-programs.js";

const reads = `
  function read(o, k) { return o[k]; }
  function size(o) { var keys = Object.keys(o); return keys.length; }`;
const cases = {
  "own enumerable strings, computed read and an extra argument": `
    const o = { 7: 1, x: 2 };
    let keys = Object.keys(o, o.y = 4);
    return 10 * keys.length + read(o, keys[1]);`,
  "proxy enumeration": `
    let n = 0;
    const o = new Proxy({ a: 2 }, { ownKeys() { n++; return ["a"]; } });
    return size(o) * 10 + n + read(o, "a");`,
  "local constructor": `
    function local(Object) { return Object.keys(3); }
    return local({keys(v) { return v + 1; }}) + size({x:1});`,
  "method replaced through the constructor": `
    ({}).constructor.keys = () => [1,2,3];
    return size({a: 1});`,
  "computed write through a constructor alias": `
    const C = read({}, "constructor");
    C["ke" + "ys"] = () => [1,2,3];
    return size({a: 1});`,
  "computed descriptor writer before argument evaluation": `
    let n = 0;
    const C = ({}).constructor;
    C["define" + "Property"](C,"keys",{get(){ n = 4; return () => [n]; }});
    return Object.keys(n += 2)[0];`,
  "hidden constructor and named store": `
    const C = read({}, ["con", "structor"].join(""));
    C.keys = () => [1,2,3];
    return size({a: 1});`,
  "a nonempty separator and computed writer": `
    const C = read({}, ["co", "structor"].join("n"));
    C["define" + "Property"](C,"keys",{value:()=>[1,2]});
    return size({a: 1});`,
  "a computed pattern and detached writer": `
    const { [["co","structor"].join("n")]: C } = {};
    const { ["define" + "Property"]: define } = C;
    define(C,"keys",{value:()=>[1,2]});
    return size({a: 1});`,
  "a detached computed writer": `
    const C = read({}, "con" + ("structor"));
    const define = C["define" + "Property"];
    define(C,"keys",{value:()=>[1,2]});
    return size({a: 1});`,
  "hidden constructor and computed writer": `
    const C = read({}, ["con", "structor"].join(""));
    C["define" + "Property"](C,"keys",{value:()=>[1,2]});
    return size({a: 1});`,
  "a binary string expression reaching the constructor": `
    const C = read({}, "con" + "structor");
    C.keys = () => [1,2,3];
    return size({a: 1});`,
  "deleted static": `
    delete ({}).constructor.keys;
    try { return size({x:1}); } catch (e) { return e instanceof TypeError ? 5 : 6; }`,
  "global replacement": `
    globalThis.Object = {keys(){return [1,2,3,4];}};
    return size({x:1});`,
};

describe.each<Backend>(["wasmgc", "linear"])("#10577 object key enumeration (%s)", (backend) => {
  it.each(Object.entries(cases))("%s", async (_, body) => expectSameNumber([reads, body], backend));
  it("keeps a replaced static writable alongside another direct call", async () =>
    expectSameNumber(
      [
        "",
        `
      ({}).constructor.keys = () => [1,2,3];
      return Object.keys({a:1}).length + Object.is(1,1);`,
      ],
      backend,
    ));
  it("uses the direct enumeration despite a local keys binding and computed reads", () => {
    const { ir } = finalIr(
      "input.js",
      `
      function read(o, k) { return o[k]; }
      export function run(n) { const o = {x:n,a:2}; var keys = Object.keys(o); return read(o, keys[n]); }`,
      backend,
    );
    const calls: string[] = [];
    forEachBodyInstruction(ir.functions.find((f) => f.name === "run")!, (i) => {
      const name = calledIntrinsic(i);
      if (name) calls.push(name);
    });
    expect(calls).not.toContain("js.object.get");
    expect(calls).toContain("js.object.own-enumerable-names");
  });
});

it.each<Backend>(["wasmgc", "linear"])("keeps receiver layouts across Object.assign on %s", async (backend) => {
  const fields = Array.from({ length: 132 }, (_, i) => `p.f${i} = ${i};`).join("\n");
  const source = numberProgramSource([
    `function C(x) { this.x = x; }
    const p = C.prototype;
    ${fields}
    p.read = function() {
      return this.x + this.f1 + this.f2 + this.f3 + this.f4 + this.f5 + this.f6 + this.f7 + this.f8;
    };`,
    `const o = new C(1);
    const before = o.read();
    Object.assign(o, {x: 2});
    const updated = o.read();
    Object.assign(o, {extra: 3});
    const inserted = o.read() + o.extra;
    Object.assign(o, {x: 4, f1: 9});
    const during = o.read();
    delete o.f1;
    return before*100000000 + updated*1000000 + inserted*10000 + during*100 + o.read();`,
  ]);
  const result = await buildNumberProgram(source, backend, false, { emitWat: true });
  expect(result.value).toBe(expectedNumber(source));
  const names = watFunctionNames(result.wat!);
  expect(names.some((name) => name.endsWith("js.object.try-assign-own"))).toBe(true);
  expect(names).toContain("__bind_layout");
});
