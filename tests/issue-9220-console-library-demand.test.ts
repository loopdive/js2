// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9220 — a program that prints values of unknown type gets the console library only when one may be an object, and
// prints what node prints either way.
import { expect, it } from "vitest";
import {
  compileMulti,
  requiredPreparedUnsupportedCode,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const SLOW = 120_000;
/** The realm and the program take less, the library alone more. */
const WITHOUT_LIBRARY = 30_000;

async function build(source: string, options: Test262CompileOptions = {}) {
  await yieldToRpc();
  const result = await compileMulti({ "main.js": source }, "main.js", {
    allowJs: true,
    target: "standalone",
    unsupportedCode: "throw",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    ...options,
  });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

it("leaves the library out where the program ends without printing an object", { timeout: SLOW }, async () => {
  const result = await build(`
    function same(value) { return value; }
    const data = JSON.parse('{"name":"n","list":[1,2]}');
    console.log(same(1), data.name, data.list[1]);
    same(Promise.resolve(null)).then((value) => console.log(value));`);
  expect(printedBy(result.binary)).toBe("1 n 2\nnull\n");
  expect(result.startedWhileCompiling).toBe(true);
  expect(result.binary.length).toBeLessThan(WITHOUT_LIBRARY);
  expect(requiredPreparedUnsupportedCode(result)).not.toContainEqual(
    expect.objectContaining({ reason: expect.stringMatching(/^console/) }),
  );
});

it("prints an object where the program would catch the failure to print it", { timeout: SLOW }, async () => {
  const { binary } = await build(`
    function same(value) { return value; }
    try { console.log(same({ a: 1 })); } catch { console.log("caught"); }
    (async () => { await 1; console.log(same([1, "x"])); })().catch(() => {});`);
  expect(printedBy(binary)).toBe("{ a: 1 }\n[ 1, 'x' ]\n");
});

it("prints an object from a function that is called after the start", { timeout: SLOW }, async () => {
  const { binary, startedWhileCompiling } = await build(`
    let value = JSON.parse("1");
    export function next() { console.log(value); value = { a: 1 }; }`);
  expect(startedWhileCompiling).toBe(true);
  const printed = printedBy(binary, ({ next }) => {
    (next as () => void)();
    (next as () => void)();
  });
  expect(printed).toBe("1\n{ a: 1 }\n");
});
