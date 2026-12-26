// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9727: an exported variable is a Wasm global that the host can store in, so nothing is known of its value.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

const STORED = 2 ** 40 + 0.5;

const PREPARED = { wholeProgram: { kind: "prepared-program-required", version: 1 } };

interface Exports {
  readonly J: WebAssembly.Global;
  read(): number;
}

async function exportsOf(source: string, target: string): Promise<Exports> {
  const result = await compile(source, { fileName: "stores.ts", target, ...PREPARED } as never);
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return instance.exports as unknown as Exports;
}

describe.each(["standalone", "linear"])("#9727 stores of the host in exported variables, %s", (target) => {
  it.each([
    ["a let", "export let J = 4;", "J * 2", 8, STORED * 2],
    ["a let under another name", "let K = 4; export { K as J };", "K * 2", 8, STORED * 2],
    ["the comparison of a let", "export let J = 4;", "J < 10 ? 1 : 2", 1, 2],
    ["the integer of a let", "export let J = 4;", "(J | 0) + 0.25", 4.25, 0.25],
    ["the integer of a var", "export var J = 4;", "(J | 0) + 0.25", 4.25, 0.25],
  ])("reads %s", async (_, declaration, value, before, after) => {
    const { J, read } = await exportsOf(`${declaration} export function read(): number { return ${value}; }`, target);
    expect(read()).toBe(before);
    J.value = STORED;
    expect(read()).toBe(after);
  });

  it("hands a negative zero to the host", async () => {
    const { J, read } = await exportsOf(
      "export let J = 4; export function read(): number { J = (J * -31) % 4; return 0; }",
      target,
    );
    read();
    expect(J.value).toBe(-0);
  });
});
