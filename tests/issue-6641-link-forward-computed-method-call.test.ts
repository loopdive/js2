// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6641: a method with a computed name, called on an object and an instance of another file.

import { describe, expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

/** The provider half: an object-literal method bag AND a class instance. */
const PROVIDER = `
  export const api = {
    add(a, b) { return a + b; },
    countArgs() { return arguments.length; },
    self() { return this; },
    chain() { return api; },
    notAFunction: 42,
  };
  export class Box {
    value = 9;
    get(a) { return this.value + a; }
  }
  export const box = new Box();
`;

const CONSUMER = `
  export function computedTwoArgs() { const k = "add"; return api[k](3, 4); }
  export function computedZeroArgs() { const k = "countArgs"; return api[k](); }
  export function computedThreeArgs() { const k = "countArgs"; return api[k](1, 2, 3); }
  export function computedClassMethod() { const k = "get"; return box[k](1); }
  export function computedChained() { const k = "chain"; const k2 = "add"; return api[k]()[k2](5, 6); }
  export function computedNonFunctionThrows() {
    const k = "notAFunction";
    try { api[k](); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; }
  }
  export function literalTwoArgs() { return api.add(3, 4); }
  export function inModuleComputed() {
    const inner = { m(a) { return a * 2; } };
    const k = "m";
    return inner[k](21);
  }
`;

describe("#6641 a computed-key method call on a linked-provider-owned externref receiver", () => {
  it(
    "dispatches through the generic __extern_method_call arm, matching the literal-key twin",
    { timeout: 600_000 },
    async () => {
      const ex = await exportsOfTwoFiles(PROVIDER, "api, box", CONSUMER);
      expect(ex.computedTwoArgs()).toBe(7);
      expect(ex.computedZeroArgs()).toBe(0);
      expect(ex.computedThreeArgs()).toBe(3);
      expect(ex.computedClassMethod()).toBe(10);
      expect(ex.computedChained()).toBe(11);
      expect(ex.computedNonFunctionThrows()).toBe(1);
      expect(ex.literalTwoArgs()).toBe(7);
      expect(ex.inModuleComputed()).toBe(42);
    },
  );
});
