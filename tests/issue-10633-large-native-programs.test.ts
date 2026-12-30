// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import * as commands from "../src/native/command-modules.js";
import { translateModule, wholeModule } from "../src/native/module-to-llvm.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const input = () =>
  assemble(`(module
  (memory 1)
  (global $n (mut i32) (i32.const 5))
  (data (i32.const 0) "\\07")
  (type $addition (func (result i32)))
  (table 1 funcref)
  (elem (i32.const 0) $add)
  (func $add (result i32) (i32.add (global.get $n) (i32.load8_u (i32.const 0))))
  (func $invoke (result i32) (call_indirect (type $addition) (i32.const 0)))
  (func (export "_start")
    (global.set $n (call $invoke))
    (if (i32.ne (call $invoke) (i32.const 19)) (then unreachable))))`);

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps ordinary LLVM commands byte-identical", async () => {
  const module = translateModule(await input(), { names: ["_start"] });
  expect(commands.commandModules(module)).toEqual([wholeModule(module)]);
});

it("keeps the C exception alias with its definition and assigns each function once", async () => {
  const module = translateModule(await input(), { names: ["_start"], thrown: "error" });
  const units = commands.commandModules(module, 1);
  expect(units.length).toBeGreaterThan(1);
  expect(units[0]).toContain("@js2_thrown = alias");
  expect(units[0]).toContain("@thrown = hidden global");
  for (const fn of module.functions) {
    expect(units.filter((text) => text.includes("define hidden " + fn.head))).toHaveLength(1);
    expect(units.filter((text) => text.includes("declare hidden " + fn.head))).toHaveLength(units.length - 1);
  }
});

it.each([false, true])(
  "links a table, calls, state and data across files with optimization %s",
  { timeout: 60000 },
  async (optimize) => {
    const split = commands.commandModules;
    const calls = vi.spyOn(commands, "commandModules").mockImplementation((module) => split(module, 1));
    const program = nativeProgram(await input(), { optimize });
    try {
      expect(calls.mock.results[0]!.value.length).toBeGreaterThan(3);
      expect(program.run()).toMatchObject({ status: 0, stderr: "" });
    } finally {
      program.remove();
    }
  },
);

it("reports an indivisible frame without hiding other errors", async () => {
  const module = translateModule(await input(), { names: ["_start"] });
  function build(message: string) {
    return commands.commandModules(
      {
        ...module,
        frame(lines) {
          if (lines.length) throw new RangeError(message);
          return "";
        },
      },
      1,
    );
  }
  expect(() => build("Invalid string length")).toThrow("exceeds the host string limit");
  expect(() => build("bad operand")).toThrow("bad operand");
});
