// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, onTestFinished } from "vitest";
import { nativeSources } from "../src/native/build-executable.js";
import { translateModule, wholeModule } from "../src/native/module-to-llvm.js";
import { splitProgram } from "./helpers/split-native-program.js";
import { assemble, nativeProgram, writtenInV8 } from "./native-helpers.js";

const start = { names: ["_start"] };
const update = (index: number, fn = "step", dst = index) =>
  `(global.set $g${dst} (call $${fn} (global.get $g${index})))`;
const step = "(func $step (param i32) (result i32) local.get 0 i32.const 1 i32.add)";
const root = "(global $g0 (mut i32) (i32.const 0))";

function run(bytes: Uint8Array) {
  // The program traps on a wrong value. Check the same assertions in V8 first.
  writtenInV8(bytes);
  const program = nativeProgram(bytes);
  onTestFinished(() => program.remove());
  expect(program.run()).toMatchObject({ status: 0, stderr: "" });
}

it.each(["i32", "i64"])(
  "reads %s roots in order, even after writes by the callee",
  { timeout: 60000 },
  async (type) => {
    const delta = type === "i32" ? 1 : 4294967297;
    const indices = Array.from({ length: 16 }, (_, i) => i);
    // Force multi-byte indices for both the globals and the callee in the i64 case.
    const padding = "(global i32 (i32.const 0)) (func)".repeat(type === "i64" ? 128 : 0);
    // The second call sees 11 and overwrites its own increment. Seventeen later calls each add ten.
    const bytes = await assemble(`(module
    ${padding}
    ${indices.map((i) => `(global $g${i} (mut ${type}) (${type}.const ${i}))`).join("\n")}
    (func $step (param ${type}) (result ${type})
      (global.set $g1 (${type}.add (global.get $g1) (${type}.const 10)))
      (${type}.add (${type}.mul (local.get 0) (${type}.const 2)) (${type}.const ${delta})))
    (func (export "_start")
      ${type}.const 7
      ${indices.map((i) => update(i)).join("\n")}
      ${update(0).repeat(2)}
      ${update(15, "step", 14)}
      (if (${type}.ne (${type}.const 7)) (then unreachable))
      (if (${type}.ne (global.get $g0) (${type}.const ${7 * delta})) (then unreachable))
      (if (${type}.ne (global.get $g1) (${type}.const ${192 + delta})) (then unreachable))
      (if (${type}.ne (global.get $g14) (${type}.const ${60 + 3 * delta})) (then unreachable))
      (if (${type}.ne (global.get $g15) (${type}.const ${30 + delta})) (then unreachable))))`);
    const text = nativeSources(bytes, "")["program.ll"];
    expect(text).toContain("@walk.0.list = internal constant [18 x ptr]");
    expect(text).toContain("call fastcc void @walk.0()");
    const parts = Object.values(splitProgram(translateModule(bytes, start)).files);
    expect(parts.filter((s) => s.includes("@walk.0.list = hidden constant [18 x ptr]"))).toHaveLength(1);
    expect(parts.join("\n")).toContain("@walk.0.list = external hidden constant [18 x ptr]");
    run(bytes);
  },
);

it("keeps 15 calls inline and separates adjacent 16-call runs by target", { timeout: 60000 }, async () => {
  const bytes = await assemble(`(module
    ${root}
    (func $add (param i32 i32) (result i32) local.get 0 local.get 1 i32.add)
    (func $step (param i32) (result i32) local.get 0 i32.const 1 return_call $add)
    (func $dec (param i32) (result i32) local.get 0 i32.const 1 i32.sub)
    (func (export "_start")
      ${update(0).repeat(15)}
      ${update(0, "dec").repeat(16)}
      ${update(0).repeat(16)}
      (if (i32.ne (global.get $g0) (i32.const 15)) (then unreachable))))`);
  const text = nativeSources(bytes, "")["program.ll"]!;
  expect(text.match(/^@walk\..* = internal constant \[\d+ x ptr\]/gm)).toEqual([
    "@walk.0.list = internal constant [16 x ptr]",
    "@walk.1.list = internal constant [16 x ptr]",
  ]);
  // Fifteen ordinary calls and one in the second loop share the target's convention.
  expect(text.match(/call tailcc i32 @fn_step\./g)).toHaveLength(16);
  run(bytes);
});

it("leaves interrupted runs, mismatched destinations, floating values and throwing callees alone", async () => {
  const bytes = await assemble(`(module
    ${root}
    (global $g1 (mut i32) (i32.const 6))
    (global $g2 (mut f64) (f64.const 1))
    (tag $problem)
    ${step}
    (func $number (param f64) (result f64) local.get 0)
    (func $bad (param i32) (result i32) throw $problem)
    (func $relay (param i32) (result i32) local.get 0 call $bad)
    (func (export "_start")
      ${update(0).repeat(15)} nop ${update(0).repeat(15)}
      ${update(0, "step", 1).repeat(16)}
      ${update(2, "number").repeat(16)}
      ${update(0, "relay").repeat(16)}
      ${update(0, "bad").repeat(16)}))`);
  expect(wholeModule(translateModule(bytes, start))).not.toContain("@walk.");
});

it("keeps global addresses out of linked programs and native libraries", async () => {
  const bytes = await assemble(`(module ${root} ${step} (func (export "_start") ${update(0).repeat(16)}))`);
  expect(wholeModule(translateModule(bytes, start))).toContain("@walk.0.list");
  expect(wholeModule(translateModule(bytes, { ...start, linked: { throws: () => true } }))).not.toContain("@walk.");
  expect(wholeModule(translateModule(bytes, start, "", "library"))).not.toContain("@walk.");
});

it.each(["host", "guest"])("keeps thread-local addresses out of tables for WASI workers (%s)", async (mode) => {
  const spawn = '(import "wasi" "thread-spawn" (func (param i32) (result i32)))';
  const bytes = await assemble(`(module
    (import "env" "memory" (memory 1 1 shared))
    ${mode === "guest" ? spawn : ""}
    ${root} ${step}
    (func (export "_start"))
    (func (export "wasi_thread_start") (param i32 i32) ${update(0).repeat(16)}))`);
  const mod = translateModule(bytes, mode === "guest" ? start : { names: ["wasi_thread_start"] });
  expect(mod.workers).toBe(mode);
  expect(mod.variables.some((v) => v.kind === "thread_local global")).toBe(true);
  expect(wholeModule(mod)).not.toContain("@walk.");
});
