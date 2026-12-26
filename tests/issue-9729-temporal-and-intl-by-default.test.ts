// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9729 — `compile` without an option gives a program Temporal and Intl, says where Intl lacks a language, and leaves a
// program that names neither without them.
import { setImmediate } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compile, type CompileOptions, type CompileResult } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

const SLOW = 240_000;
/** More than the program, less than either library. */
const SMALL = 200_000;

// The tests of the direct path need it as their default.
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());

async function load(result: CompileResult) {
  const imports = buildCompiledImports(result, { dateNow: () => 0 });
  const { instance } = await WebAssembly.instantiate(
    result.binary as BufferSource,
    imports as unknown as WebAssembly.Imports,
  );
  imports.setInstance?.(instance);
  return wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
}

const build = async (source: string, options: CompileOptions = {}) => {
  // A compile blocks the worker, which has to answer vitest in between.
  await setImmediate();
  const result = await compile(source, options);
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result;
};

const messages = ({ errors }: CompileResult) => errors.map(({ line, message }) => `${line}: ${message}`);

describe.each(["standalone", "linear"] as const)("a program on %s", (target) => {
  it(
    "has Temporal, also as types",
    async () => {
      const result = await build(
        `export function later(text: string, days: number): string {
  const date: Temporal.PlainDate = Temporal.PlainDate.from(text);
  return date.add({ days }).toString() + " " + new Date(5).toTemporalInstant().epochMilliseconds;
}
export function now(): string { return Temporal.Now.instant().toString(); }`,
        { target },
      );
      expect(result.errors).toEqual([]);
      const api = await load(result);
      expect(api.later!("2024-02-28", 2)).toBe("2024-03-01 5");
      expect(api.now!()).toBe("1970-01-01T00:00:00Z");
    },
    SLOW,
  );

  it(
    "has Intl with the languages that it spells",
    async () => {
      const result = await build(
        `export function price(value: number): string {
  return new Intl.NumberFormat("de", { style: "currency", currency: "EUR" }).format(value);
}`,
        { target },
      );
      expect(result.errors).toEqual([]);
      expect((await load(result)).price!(1234.5)).toBe("1.234,50\u00a0€");
    },
    SLOW,
  );
});

it(
  "a program hears where Intl may use English in place of its language",
  async () => {
    const result = await build(`export const finnish = (n: number): string => new Intl.NumberFormat("fi").format(n);
export const either = (n: number): string => new Intl.NumberFormat(["fi", "de"]).format(n);
export const any = (n: number, tag: string): string => new Intl.NumberFormat(tag).format(n);
export const none = (n: number): string => new Intl.NumberFormat(undefined).format(n);`);
    expect(messages(result)).toEqual([
      expect.stringMatching(/^1: Intl has no data for the language 'fi' and uses English/),
      expect.stringMatching(/^3: This locale is known only at run time/),
    ]);
    const api = await load(result);
    expect([api.finnish!(1234.5), api.either!(1234.5), api.any!(1234.5, "de"), api.any!(1234.5, "sv")]).toEqual([
      "1,234.5",
      "1.234,5",
      "1.234,5",
      "1,234.5",
    ]);
  },
  SLOW,
);

it("a program that names neither has neither", async () => {
  const { binary } = await build("export const next = (n: number): string => String(new Date(n).getTime() + 1);");
  expect(binary.length).toBeLessThan(SMALL);
});
