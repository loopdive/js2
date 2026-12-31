// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6642: a bigint that a dynamically called method answers stays a bigint.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const STANDALONE = { target: "standalone" as const, hostBridge: "off" as const };

/** Compile one standalone module and call its exported `f`. */
async function runStandalone(src: string): Promise<unknown> {
  const result = await compile(src, STANDALONE as never);
  expect(result.success, result.errors.map((item) => item.message).join("\n")).toBe(true);
  const mod = new WebAssembly.Module(result.binary!);
  const instance = await WebAssembly.instantiate(mod, {});
  return (instance.exports as unknown as Record<string, () => unknown>).f!();
}

describe("#6642 a BigInt survives dynamic dispatch in a standalone module", () => {
  it(
    "a bigint returned by a dynamically dispatched METHOD compares === against a matching literal",
    { timeout: 600_000 },
    async () => {
      expect(
        await runStandalone(`
          const NS = Object.freeze({
            __proto__: null,
            giveBigInt() { return 217175010_123_456_789n; },
          });
          export function f(): number {
            return NS.giveBigInt() === 217175010123456789n ? 1 : 0;
          }
        `),
      ).toBe(1);
    },
  );

  it(
    "a bigint read from a dynamically dispatched PROPERTY compares === against a matching literal",
    { timeout: 600_000 },
    async () => {
      expect(
        await runStandalone(`
          const NS = Object.freeze({
            __proto__: null,
            bigVal: 217175010_123_456_789n,
          });
          export function f(): number {
            return NS.bigVal === 217175010123456789n ? 1 : 0;
          }
        `),
      ).toBe(1);
    },
  );

  it(
    "a NON-matching literal still compares false (the fix is not a blanket `true`)",
    { timeout: 600_000 },
    async () => {
      expect(
        await runStandalone(`
          const NS = Object.freeze({
            __proto__: null,
            giveBigInt() { return 217175010_123_456_789n; },
          });
          export function f(): number {
            return NS.giveBigInt() === 217175010123456788n ? 1 : 0;
          }
        `),
      ).toBe(0);
    },
  );

  it(
    "a native (UNBRANDED) i64 method result keeps the legacy number box — no behaviour change",
    { timeout: 600_000 },
    async () => {
      expect(
        await runStandalone(`
          type i64 = number;
          const NS = Object.freeze({
            __proto__: null,
            giveNative(): i64 { return 42; },
          });
          export function f(): number {
            return NS.giveNative() === 42 ? 1 : 0;
          }
        `),
      ).toBe(1);
    },
  );
});

describe("#6642 a bigint of another file", () => {
  it("is the same value as its literal", async () => {
    const provider = `export const NS = Object.freeze({ __proto__: null, giveBigInt() { return 217175010_123_456_789n; } });`;
    const main = `export function f() { return Object.is(NS.giveBigInt(), 217175010123456789n) ? 1 : 0; }`;
    expect((await exportsOfTwoFiles(provider, "NS", main)).f!()).toBe(1);
  });
});
