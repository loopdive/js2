// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it } from "vitest";
import { commandLiterals } from "../src/compiler/command-literals.js";
import { optimizeCommand } from "../src/compiler/command-optimization.js";
import { BRANCH_HINT_SECTION } from "../src/emit/branch-hint-section.js";
import { withCustomSection } from "../src/emit/wasm-sections.js";
import { useBuildStore } from "../src/ir-option/build-store.js";
import type { OptimizeResult } from "../src/optimize.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";
import { assemble } from "./native-helpers.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useBuildStore(undefined);
  setPreparedValidation(checking);
});

function command(body: string, extra = "", name = "<module-init>") {
  return assemble(`(module
    (memory (export "memory") 1)
    (data (i32.const 0) "abc")
    (global $state (mut i32) (i32.const 8))
    (func $id (param i32) (result i32) local.get 0)
    (func $bits (param f64) (result i64) local.get 0 i64.reinterpret_f64)
    (func $${name} (export "run") (result i64) ${body})
    ${extra})`);
}

function run(binary: Uint8Array) {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary)));
  expect(Object.keys(instance.exports).some((key) => key.startsWith("__js2_literal_"))).toBe(false);
  return (instance.exports.run as () => bigint)();
}

const pair = (a: number, b: number) =>
  command(`i32.const ${a} call $id i32.const ${b} call $id i32.sub i64.extend_i32_s`);

it("shares optimized startup code across widths and keeps repeated literals independent", async () => {
  const cache = new Map<string, OptimizeResult>();
  const build = async (input: Uint8Array) => {
    useBuildStore({
      read: () => undefined,
      write: () => {},
      optimize: async (bytes, _, compile) => {
        const key = Buffer.from(bytes).toString("base64");
        if (!cache.has(key)) cache.set(key, await compile());
        return cache.get(key)!;
      },
    });
    const result = await optimizeCommand(input, { level: 3 });
    useBuildStore(undefined);
    expect(result.optimized).toBe(true);
    expect(run(result.binary)).toBe(run(input));
    return result.binary;
  };
  await build(await pair(7, 7));
  expect(cache.size).toBe(2);
  const input = await pair(-2147483648, 76543);
  const edited = await build(input);
  expect(cache.size).toBe(2);
  expect(edited).toEqual((await optimizeCommand(input, { level: 3 })).binary);
  await build(await command("f64.const -0 call $bits"));
  expect(cache.size).toBe(3);
});

it("preserves the bit pattern of floating-point arguments and leaves boxing in the code", async () => {
  const negative = commandLiterals(await command("f64.const -0 call $bits"))!;
  const nan = commandLiterals(await command("f64.const nan:0x4000000000001 call $bits"))!;
  expect(negative.code).toEqual(nan.code);
  expect(run(negative.bind(nan.code)!)).toBe(-(1n << 63n));
  expect(run(nan.bind(negative.code)!)).toBe(0x7ff4000000000001n);
  const boxed = (n: number) =>
    command(
      `i32.const ${n} i32.const 1 i32.shl i32.const 1 i32.or i64.extend_i32_u call $box`,
      "(func $box (param i64) (result i64) local.get 0)",
    );
  const first = commandLiterals(await boxed(-1))!;
  const second = commandLiterals(await boxed(2147483647))!;
  expect(first.code).toEqual(second.code);
  expect(run(first.bind(second.code)!)).toBe(4294967295n);
});

it("only removes private constant writes with no reader anywhere in the command", async () => {
  const program = async (n: number, extra: string) =>
    commandLiterals(await command(`i32.const ${n} global.set $state i32.const 1 call $id i64.extend_i32_u`, extra))!;
  expect((await program(2, "")).code).toEqual((await program(3, "")).code);
  const reader =
    '(func (export "read") (result i32) i32.const 1 if (result i32) global.get $state else i32.const 0 end)';
  const one = await program(2, reader);
  const two = await program(3, reader);
  expect(one.code).not.toEqual(two.code);
  const { run: init, read } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(two.bind(two.code)!)))
    .exports;
  (init as () => bigint)();
  expect((read as () => number)()).toBe(3);
});

it("shares the code when only an unread store changes without introducing any arguments", async () => {
  const write = async (n: number) => commandLiterals(await command(`i32.const ${n} global.set $state i64.const 42`))!;
  const plan = await write(7);
  expect(plan.code).toEqual((await write(-812)).code);
  expect(run(plan.bind(plan.code)!)).toBe(42n);
});

it("binds by name even if the optimizer reorders globals and removes a use", async () => {
  const plan = commandLiterals(await pair(31, 42))!;
  const reordered = await assemble(`(module
    (global (export "__js2_literal_1") (mut i32) (i32.const 0))
    (global (export "__js2_literal_0") (mut i32) (i32.const 0))
    (func (export "run") (result i64) global.get 0 i64.extend_i32_u))`);
  expect(run(plan.bind(reordered)!)).toBe(42n);
  expect(plan.bind(await pair(1, 2))).toBeUndefined();
});

it("leaves non-startup bodies, export collisions, branch metadata and unrelated immediates alone", async () => {
  const body = "i32.const 1 call $id i64.extend_i32_u";
  for (const input of [
    await command(body, "", "ordinary"),
    await command(body, '(export "__js2_literal_0" (func $id))'),
    await command(body, '(export "shared" (global $state))'),
    await command("i64.const 0x104141"),
    withCustomSection(await command(body), BRANCH_HINT_SECTION, Uint8Array.of(0)),
  ])
    expect(commandLiterals(input)).toBeUndefined();
});

it("falls back to the original code when the optimizer loses the temporary exports", async () => {
  const input = await pair(-5, 600);
  await withFakeWasmOpt(
    `
    const b = fs.readFileSync(args[0]);
    const pos = b.indexOf("__js2_literal_");
    if (pos >= 0) b[pos] = 65;
    fs.writeFileSync(args[args.indexOf("-o") + 1], b);
  `,
    async () => {
      const result = await optimizeCommand(input, { level: 3 });
      expect(result.binary).toEqual(input);
      expect(run(result.binary)).toBe(-605n);
    },
  );
});
