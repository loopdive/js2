// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A Proxy, and the variable that holds its target, are two objects over the same properties, however the program names
// `Proxy` and hands over the target.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it.each([
  [
    "Proxy written with an escape",
    String.raw`var target: any = { value: 1 }; var proxy = new P\u0072oxy(target, {});
      export function test() { target.value = 2; proxy.value += 5; return target.value; }`,
  ],
  [
    "a target behind a type assertion",
    `var target = { value: 1 }; var record = Proxy.revocable((target as unknown as { value: number }), {});
      export function test() { target.value = 2; record.proxy.value += 5; return target.value; }`,
  ],
  [
    "a proxy made in a function",
    `var target = { value: 1 }; function wrap() { return new Proxy(target, {}); }
      export function test() { target.value = 2; wrap().value += 5; return target.value; }`,
  ],
  [
    "a variable in an inner function named like the target",
    `export function test(): number {
      const target = { value: 1 };
      const proxy = new Proxy(target, { get() { return 10; } });
      function readInner(): number {
        const target = { value: 2 };
        return target.value;
      }
      return proxy.value + readInner();
    }`,
  ],
])("%s", async (_, source) => {
  const { js2, node } = await allAnswers(source);
  expect(js2).toEqual(node);
});
