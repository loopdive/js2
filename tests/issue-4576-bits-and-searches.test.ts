// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4576: searches in texts, bit operators and a method with rest parameters, on known and unknown values.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("answers as Node", async () => {
  const { js2, node } = await allAnswers(
    `
export function literalIncludes() { return "Hello, WebAssembly!".includes("Assembly"); }
export function runtimeIncludes(value: any) { return ("WebAssembly" + value).includes("Assembly1"); }
export function literalIndexOf() { return "Hello, WebAssembly!".indexOf("Wasm"); }
export function runtimeIndexOf(which: any) { return "Hello, WebAssembly!".indexOf(which === 0 ? "Wasm" : "Assembly"); }
export function literalBits() { return [0xff << 8, 0xabcd & 0xff, 0x55 | 0xaa, 0xff ^ 0x0f, ~0].join(); }
export function runtimeBits(value: any) { return [value << 8, value & 0xff].join(); }
export function rest(value: any) {
  const receiver = { total(head: number, ...tail: number[]) { return head + tail[0]! + tail.length; } };
  return receiver.total(40, value);
}
`,
    1,
  );
  expect(js2).toEqual(node);
});
