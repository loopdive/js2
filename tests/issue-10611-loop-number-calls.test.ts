// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const signature = "(param i64 i32) (result f64)";
const load = "(f64.load (local.get 1))";
const padding = "nop ".repeat(400);
const read = "(call $read (i64.const 0) (i32.const 0))";
const calls = (text: string) =>
  text.split("\n").filter((line) => line.includes("call ") && line.endsWith(" alwaysinline"));

it("inserts the reader inside a loop and its single load, keeping the catch and ordinary calls", async () => {
  const binary = await assemble(`(module
    (memory (export "memory") 1) (tag $missing)
    (func $direct ${signature} ${padding} ${load})
    (func $probe ${signature}
      (if (local.get 1) (then (throw $missing)))
      ${load})
    (func $read ${signature} (call $probe (local.get 0) (local.get 1)))
    (func (export "_start")
      (f64.store (i32.const 0) (f64.const -1.5))
      (drop ${read})
      (loop
        (if (f64.ne (call $direct (i64.const 0) (i32.const 0)) (f64.const -1.5)) (then unreachable))
        (loop (if (f64.ne ${read} (f64.const -1.5)) (then unreachable)))
        (block $caught
          (try_table (catch_all $caught) (drop (call $read (i64.const 0) (i32.const 8))))
          unreachable))
      (drop ${read})))`);
  const text = moduleToLlvm(binary);
  expect(calls(text)).toHaveLength(4);
  expect(text.match(/call fastcc double @fn_read\.0\(.*\) alwaysinline/g)).toHaveLength(2);
  expect(text.match(/call fastcc double @fn_read\.0\(.*\)$/gm)).toHaveLength(2);
  const program = nativeProgram(binary);
  try {
    expect(program.run()).toMatchObject({ status: 0, stderr: "" });
  } finally {
    program.remove();
  }
});

async function hints(body: string, count = 1) {
  return calls(
    moduleToLlvm(
      await assemble(`(module
    (memory (export "memory") 1)
    (func $read ${signature} ${body})
    (func (export "_start") (loop ${`(drop ${read})`.repeat(count)})))`),
    ),
  );
}

it("bounds the copies of a direct scalar load", async () => {
  expect(await hints(load, 9)).toHaveLength(4);
});

// local.get, f64.load with two immediates, end.
const atLimit = "nop ".repeat(512 - 6) + load;

it("copies a direct load up to its byte limit", async () => {
  expect(await hints(atLimit, 5)).toHaveLength(4);
});

it.each([
  ["a constant", "(f64.const 0)"],
  ["a loop", "(loop) " + load],
  ["one byte over the direct load limit", "nop " + atLimit],
  ["a write", "(i32.store (i32.const 0) (i32.const 1)) " + load],
  ["recursion", "(drop " + read + ") " + load],
  ["a tail call", "(drop " + load + ") (return_call $read (local.get 0) (local.get 1))"],
])("declines %s", async (_, body) => {
  expect(await hints(body)).toEqual([]);
});

it("charges all wrappers to the same load, leaving calls to a different signature alone", async () => {
  const wrappers = [0, 1, 2, 3, 4];
  const text = moduleToLlvm(
    await assemble(`(module
    (memory (export "memory") 1)
    (func $convert (param f64) (result f64) (local.get 0))
    (func $probe ${signature} (call $convert ${load}))
    ${wrappers.map((i) => `(func $wrap${i} ${signature} (call $probe (local.get 0) (local.get 1)))`).join("\n")}
    (func (export "_start") (loop
      ${wrappers.map((i) => `(drop (call $wrap${i} (i64.const 0) (i32.const 0)))`).join("\n")})))`),
  );
  const selected = calls(text);
  expect(selected).toHaveLength(4);
  expect(selected.filter((line) => line.includes("@fn_probe."))).toHaveLength(2);
  expect(selected.filter((line) => line.includes("@fn_wrap"))).toHaveLength(2);
});

it("keeps the original budget for a load shared with a short wrapper in either declaration order", async () => {
  const probe = `(func $probe ${signature} ${padding} ${load})`;
  const wrapper = `(func $read ${signature} (call $probe (local.get 0) (local.get 1)))`;
  const direct = "(drop (call $probe (i64.const 0) (i32.const 16)))";
  for (const pair of [
    [probe, wrapper],
    [wrapper, probe],
  ]) {
    const binary = await assemble(`(module
      (memory (export "memory") 1)
      ${pair.join(" ")}
      (func (export "_start") (loop ${direct.repeat(4)} (drop ${read}) (drop ${read}))))`);
    const selected = calls(moduleToLlvm(binary));
    expect(selected.filter((line) => line.includes("@fn_read."))).toHaveLength(2);
    const probes = selected.filter((line) => line.includes("@fn_probe."));
    expect(probes).toHaveLength(1);
    expect(probes[0]).not.toContain("i32 16");
  }
});

it("requires a way around a further call after the probe", async () => {
  async function selected(after: string, before = "") {
    return calls(
      moduleToLlvm(
        await assemble(`(module
      (memory (export "memory") 1)
      (func $convert (param f64) (result f64) (local.get 0))
      (func $probe ${signature} ${load})
      (func $read ${signature} ${before} (block (result f64)
        (call $probe (local.get 0) (local.get 1)) ${after} call $convert))
      (func (export "_start") (loop (drop ${read}))))`),
      ),
    );
  }
  expect(await selected("")).toHaveLength(0);
  expect(await selected("local.get 1 br_if 0")).toHaveLength(2);
  expect(await selected("local.get 1 br_if 0", padding)).toHaveLength(0);
});

it("keeps the indirect tail convention and lets the callee throw past the caller's catch", async () => {
  const text = moduleToLlvm(
    await assemble(`(module
    (type $noArgs (func (result i32)))
    (tag $oops)
    (table 1 funcref)
    (elem (i32.const 0) $fail)
    (func $fail (type $noArgs) (throw $oops))
    (func $relay (param i32) (result i32)
      (block $caught (try_table (catch_all $caught)
        (return_call_indirect (type $noArgs) (local.get 0))))
      (i32.const 0))
    (func (export "_start") (drop (call $relay (i32.const 0)))))`),
  );
  expect(text).toContain("musttail call tailcc i32");
  expect(text).toMatch(/call tailcc i32 @fn_relay.*\n.*load i32, ptr @thrown/);
  expect(calls(text)).toEqual([]);
});
