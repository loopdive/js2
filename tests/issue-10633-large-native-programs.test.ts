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

it("bounds repeated direct calls only within a large split caller", async () => {
  const { frame } = translateModule(await input(), { names: ["_start"] });
  const fast = "  call fastcc void @helper()";
  const tail = "  %v = call tailcc i32 @second.0()";
  const leaf = "  call fastcc void @leaf()";
  const nested = "  call fastcc void @leaf()\n  ret void";
  const helpers = [
    "define hidden fastcc void @helper() {\n" + nested + "\n}",
    "define hidden tailcc i32 @second.0() {\n" + leaf + "\n  ret i32 1\n}",
    "define hidden fastcc void @leaf() {\n  ret void\n}",
    "declare hidden fastcc void @external()",
  ];
  const repeat = (call: string, n = 4096) => (call + "\n").repeat(n);
  const hits = repeat(fast) + Array.from({ length: 4096 }, (_, i) => tail.replace("%v", "%v." + i) + "\n").join("");
  const other = repeat(leaf) + repeat("  call fastcc void @external()") + repeat("  call fastcc void %p()");
  const padding = "  ; padding\n".repeat(90000);
  const caller = (body: string) => "define hidden fastcc void @large(ptr %p) {\n" + body + "  ret void\n}";
  const sibling = "define hidden fastcc void @small() {\n" + fast + "\n  ret void\n}";
  const suffix = other + fast + " alwaysinline\n  tail call fastcc void @helper()\n";
  const large = caller(padding + hits + suffix);
  const text = frame([...helpers, large, sibling]);
  expect(text.match(/ noinline$/gm)).toHaveLength(8192);
  expect(text).toContain(fast + " noinline\n");
  expect(text).toContain(tail.replace("%v", "%v.4095") + " noinline\n");
  expect(text).toContain(sibling);
  expect(text).toContain(fast + " alwaysinline\n  tail call fastcc void @helper()\n");
  expect(frame([...helpers, caller(padding + repeat(fast, 4095) + suffix), sibling])).not.toContain(" noinline");
  expect(frame([...helpers, caller(hits)])).not.toContain(" noinline");
  expect(frame([...helpers, large.replace("define hidden", "define internal")])).not.toContain(" noinline");
});
