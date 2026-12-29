// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { keptBuild, useBuildStore } from "../src/ir-option/build-store.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { optimizeModule } from "../src/native/webassembly/optimize-module.js";
import { FLATTEN_OMITTED, OPTIMIZER_WARNING } from "../src/shared/contracts/optimizer-warning.js";
import { assemble } from "./native-helpers.js";

describe("LLVM local values and control flow", () => {
  it("uses arguments and initial values directly when there is no join", async () => {
    const binary = await assemble(`(module (memory 1)
      (func (export "f") (param i32) (result i32) (local i32)
        (block (local.set 1 (i32.add (local.get 0) (local.get 1))))
        (local.get 1)))`);
    const text = moduleToLlvm(binary, { names: ["f"] });
    expect(text).toContain("add i32 %p0, 0");
    expect(text).not.toContain(" = alloca i32");
    expect(text).not.toContain("phi i32");
  });

  it("keeps slots across joins and loop back edges and passes implicit else values", async () => {
    const binary = await assemble(`(module
      (func (export "f") (param i32) (result i32) (local i32)
        (local.set 1 (i32.const 5))
        (block $end
          (br_if $end (i32.eqz (local.get 0)))
          (loop $again
            (local.set 1 (i32.add (local.get 1) (local.get 0)))
            (br_if $again (local.tee 0 (i32.sub (local.get 0) (i32.const 1))))))
        (local.get 1))
      (func (export "g") (param i32) (result i32)
        i32.const 22 local.get 0
        if (param i32) (result i32)
          i32.const 20 i32.add
        end)
      (func (export "h") (param i32) (result i32) (local i32)
        (if (local.get 0) (then (local.set 1 (i32.const 42))))
        (local.get 1)))`);
    const run = (bytes: Uint8Array) => {
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes as BufferSource));
      return ["f", "g", "h"].map((name) => [0, 1, 3].map((n) => (exports[name] as (i: number) => number)(n)));
    };
    expect(run(binary)).toEqual([
      [5, 6, 11],
      [22, 42, 42],
      [0, 42, 42],
    ]);
    expect(run(optimizeModule(binary, "-O2"))).toEqual(run(binary));
  });
});

describe("completed O4 retries", () => {
  afterEach(() => useBuildStore(undefined));
  it("keeps only successful retries, with their original diagnostic", async () => {
    const program = { entry: "f.ts", files: { "f.ts": "export function f():number {return 1;}" } };
    const made = await compile(program.files["f.ts"], { target: "linear", optimize: false });
    expect(made.success).toBe(true);
    const write = vi.fn();
    useBuildStore({ read: () => undefined, write });
    const request = { program, options: { optimize: 4 as const } };
    const diagnostic = (message: string) => ({
      code: OPTIMIZER_WARNING,
      severity: "warning" as const,
      line: 0,
      column: 0,
      message,
    });
    const run = (...messages: string[]) =>
      keptBuild(request, async () => ({ ...made, errors: messages.map(diagnostic) }));
    for (const message of Object.values(FLATTEN_OMITTED)) {
      const result = await run(message);
      expect(write).toHaveBeenCalledWith(request, result);
      expect(result.errors).toEqual([diagnostic(message)]);
    }
    write.mockClear();
    await run("timeout");
    await run(FLATTEN_OMITTED.tryTable + "\nfailed second round");
    await run(FLATTEN_OMITTED.brOn, "timeout");
    expect(write).not.toHaveBeenCalled();
  }, 60000);
});
