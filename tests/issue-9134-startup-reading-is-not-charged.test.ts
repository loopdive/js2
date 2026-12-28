// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9134) The step limit of a start that runs while compiling is for the program. Reading the objects it made is not charged:
// a program that uses its steps to the last one still gets a module that begins with its objects.
import { expect, it } from "vitest";
import { evaluateStartup } from "../src/backend/wasmgc/startup/evaluated-startup.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type WasmModule } from "../src/ir/types.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import type { StartModule } from "../src/wasm/physical/started-module.js";

/** Its start makes one record with a 7, which `run` reads. */
const PROGRAM: WasmModule = {
  ...createEmptyModule(),
  types: [
    { kind: "struct", name: "box", fields: [{ name: "value", type: { kind: "i32" }, mutable: true }] },
    { kind: "func", name: "start", params: [], results: [] },
    { kind: "func", name: "run", params: [], results: [{ kind: "i32" }] },
  ],
  globals: [
    {
      name: "box",
      type: { kind: "ref_null", typeIdx: 0 },
      mutable: true,
      init: [{ op: "ref.null", typeIdx: 0 }],
    },
  ],
  functions: [
    {
      name: "start",
      typeIdx: 1,
      locals: [],
      body: [
        { op: "i32.const", value: 7 },
        { op: "struct.new", typeIdx: 0 },
        { op: "global.set", index: 0 },
      ],
      exported: false,
    },
    {
      name: "run",
      typeIdx: 2,
      locals: [],
      body: [
        { op: "global.get", index: 0 },
        { op: "struct.get", typeIdx: 0, fieldIdx: 0 },
      ],
      exported: true,
    },
  ],
  exports: [{ name: "run", desc: { kind: "func", index: 1 } }],
  startFuncIdx: 0,
};

/** Starts a module that may take `steps` steps. */
const startWith =
  (steps: bigint): StartModule =>
  (module) => {
    const globals = module.globals.map((global) =>
      global.name === "steps" ? { ...global, init: [{ op: "i64.const" as const, value: steps }] } : global,
    );
    const binary = emitBinary({ ...createEmptyModule(), ...module, globals });
    try {
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      return { exports, size: binary.length };
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) return undefined;
      throw error;
    }
  };

it("reads the objects of a start that took all its steps", () => {
  const program = packModule(PROGRAM, false);
  let steps = 1n;
  while (evaluateStartup(program, startWith(steps)) === program) steps++;
  expect(steps).toBeGreaterThan(1n);

  const evaluated = unpackModule(evaluateStartup(packModule(PROGRAM, false), startWith(steps)));
  // The start of the program is done, so its code is gone.
  expect(evaluated.functions[0]!.body).toEqual([{ op: "unreachable" }]);
  const { run } = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(evaluated) as BufferSource)).exports;
  expect((run as () => number)()).toBe(7);
});
