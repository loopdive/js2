// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10770) What js2's own functions, which nothing in the source declares, answer with counts as a value.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { FUNCTION_PARENT } from "../src/ir/program/dynamic-realm-code.js";

async function run(source: string, backend: object): Promise<unknown> {
  const result = await compile(source, { fileName: "input.js", ir: true, hostBridge: "off", ...backend });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports.run as () => unknown)();
}

const targets = [{ target: "standalone" }, { target: "linear" }];

it.each(targets)("a new realm and an object literal reach the same parameter, $target", async (backend) => {
  const source = `
    import vm from "node:vm";
    export function run() {
      const context = vm.createContext(vm.constants.DONT_CONTEXTIFY);
      return !vm.isContext(context) || vm.isContext({}) ? 1 : 2;
    }`;
  expect(await run(source, backend)).toBe(2);
});

it.each(targets)("the parent of a class and an object literal reach the same parameter, $target", async (backend) => {
  const source = `
    class Base { static size = 40; }
    class Derived extends Base {}
    const sizeOf = (object) => object.size;
    export function run() { return sizeOf(${FUNCTION_PARENT}(Derived)) + sizeOf({ size: 2 }); }`;
  expect(await run(source, backend)).toBe(42);
});
