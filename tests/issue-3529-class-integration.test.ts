// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

describe("#3529 exact local-class integration", () => {
  it("lowers exact class-typed constructor and method signatures", async () => {
    const result = await compile(
      `class Value {
         n: number;
         constructor(n: number) { this.n = n; }
       }
       class Picker {
         constructor(seed: Value) {}
         choose(value: Value): Value { return value; }
       }
       export function run(): number {
         const picker = new Picker(new Value(1));
         return picker.choose(new Value(42)).n;
       }`,
      { fileName: "class-signature-overrides.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const instance = await instantiateWithRuntime(result);
    expect((instance.exports.run as () => number)()).toBe(42);
  });

  it("lowers exact class-typed getter and setter signatures", async () => {
    const result = await compile(
      `class Value {
         n: number;
         constructor(n: number) { this.n = n; }
       }
       class Holder {
         get value(): Value { return new Value(42); }
         set value(next: Value) { return; }
       }
       export function run(): number {
         const holder = new Holder();
         holder.value = new Value(1);
         return holder.value.n;
       }`,
      { fileName: "class-accessor-overrides.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    const instance = await instantiateWithRuntime(result);
    expect((instance.exports.run as () => number)()).toBe(42);
  });
});
