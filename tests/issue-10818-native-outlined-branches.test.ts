// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { translateModule, wholeModule } from "../src/native/module-to-llvm.js";
import { programFiles } from "../src/native/program-units.js";
import { splitProgram } from "./helpers/split-native-program.js";
import { assemble, nativeProgram } from "./native-helpers.js";

it("keeps an outlined miss out of the caller in every native layout", async () => {
  const wasm = await assemble(`(module
    (global $n (mut i32) (i32.const 5))
    (func $__module_cold_chunk_miss (param i32) (result i32)
      (global.set $n (i32.add (global.get $n) (local.get 0)))
      (global.get $n))
    (func $hot (param i32) (result i32)
      (if (local.get 0) (then (return_call $__module_cold_chunk_miss (local.get 0))))
      (global.get $n))
    (func $other__module_cold_chunk_miss ${"(drop (call $hot (i32.const 0)))".repeat(2000)})
    (func (export "_start")
      (if (i32.ne (call $hot (i32.const 0)) (i32.const 5)) (then unreachable))
      (if (i32.ne (call $hot (i32.const 2)) (i32.const 7)) (then unreachable))
      (if (i32.ne (call $hot (i32.const 0)) (i32.const 7)) (then unreachable))))`);
  const module = translateModule(wasm, { names: ["_start"] });
  const commands = programFiles(module, "incremental").files;
  const split = Object.values(splitProgram(module).files);
  const caller = split.find((unit) => /^define hidden .*@fn_hot\./m.test(unit));
  expect(commands["entry.ll"]).toMatch(/^define available_externally hidden .*@fn_hot\./m);
  for (const unit of [commands["entry.ll"], caller])
    expect(unit).toMatch(/^declare hidden .*@fn__module_cold_chunk_miss\./m);
  for (const text of [wholeModule(module), Object.values(commands).join("\n"), split.join("\n")]) {
    const definitions = text.split("\n").filter((line) => line.startsWith("define "));
    expect(definitions.filter((line) => line.includes("@fn__module_cold_chunk_miss."))).toHaveLength(1);
    expect(definitions.filter((line) => /@fn_.* noinline /.test(line))).toEqual([
      expect.stringContaining("@fn__module_cold_chunk_miss."),
    ]);
    expect(text).toContain("musttail call fastcc i32 @fn__module_cold_chunk_miss.");
  }
  const program = nativeProgram(wasm, { optimize: true });
  try {
    expect(program.run()).toMatchObject({ status: 0, stderr: "" });
  } finally {
    program.remove();
  }
});

it("does not override an outline when a numeric read qualifies for loop inlining", async () => {
  const wasm = await assemble(`(module
    (memory 1)
    (func $__module_cold_chunk_read (param i64 i32) (result f64) (f64.load (local.get 1)))
    (func $read (param i64 i32) (result f64) (f64.load (local.get 1)))
    (func (export "probe") (param i32) (result f64)
      (loop (result f64)
        (f64.add (call $__module_cold_chunk_read (i64.const 0) (local.get 0))
                 (call $read (i64.const 0) (local.get 0))))))`);
  const text = wholeModule(translateModule(wasm, { names: ["probe"] }));
  expect(text).toMatch(/call fastcc double @fn_read\.0\(.*\) alwaysinline/);
  expect(text).toMatch(/call fastcc double @fn__module_cold_chunk_read\.0\(.*\)$/m);
});
