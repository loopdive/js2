// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, onTestFinished, vi } from "vitest";
import { existsSync, readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as clang from "../src/native/clang.js";
import { programFiles } from "../src/native/program-units.js";
import { translateModule } from "../src/native/module-to-llvm.js";
import { importedBodies } from "../src/native/unit-imports.js";
import { assemble } from "./native-helpers.js";
import { nativeSources, buildExecutable } from "../src/native/build-executable.js";
import { execFileSync } from "node:child_process";

const binary = () =>
  assemble(`(module
(memory (export "memory") 1)
(global $amount (mut i32) (i32.const 0))
(func $load (param i32)(result i32) local.get 0 i32.const 1 i32.add)
(func $once
 (global.set $amount (i32.const 7))
 ${"(global.set $amount (call $load (global.get $amount))) (nop)".repeat(75)})
(start $once)
(func (export "bench") (param f64 f64)(result f64)
 (f64.add (f64.convert_i32_s (global.get $amount))(f64.add (local.get 0)(local.get 1)))))`);
it("isolates individual large definitions only with the explicit budget", async () => {
  const b = await binary();
  const command = { entries: { names: ["bench"] }, text: "" };
  expect(Object.keys(nativeSources(b, "", command)).filter((s) => s.endsWith(".ll"))).toEqual(["program.ll"]);
  const sources = nativeSources(b, "", command, { maxTrainingBodyBytes: 1500 });
  const [entry] = Object.keys(sources).filter((n) => n.startsWith("quick-"));
  expect(entry).toBeDefined();
  expect(sources[entry!]).toMatch(/define hidden (fastcc|tailcc) void @fn_once\.0\(\)/);
  expect(sources[entry!]).toMatch(/declare hidden (fastcc|tailcc) i32 @fn_load\.0/);
});
it("links the same initializer for both builds and trains the remaining functions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2-budget-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const exe = join(dir, "test" + clang.PROGRAM_SUFFIX);
  const b = await binary();
  const build = (limit: number, train?: (file: string, work: string) => string[]) =>
    buildExecutable(
      b,
      exe,
      { train, maxTrainingBodyBytes: limit },
      {
        entries: { names: ["bench"] },
        text: `double js2_bench(double, double);
        int main(int argc, char **argv) {
          js2_prepare(argc, argv);
          return js2_bench(argc, 3) != 82 + argc + 3;
        }`,
      },
    );
  expect(() => build(1500)).toThrow(/requires automatic training/);
  expect(existsSync(exe)).toBe(false);
  let calls = 0;
  const train = (file: string, work: string) => {
    calls++;
    const obj = readdirSync(work).filter((n) => n.startsWith("quick-") && n.endsWith(".o"));
    expect(obj.length).toBe(1);
    expect(readFileSync(join(work, obj[0]!)).byteLength).toBeGreaterThan(0);
    const profileFile = join(work, "training.profraw");
    execFileSync(file, [], {
      env: { ...process.env, LLVM_PROFILE_FILE: profileFile },
    });
    return [profileFile];
  };
  for (const limit of [0, -1, 1.5, NaN]) expect(() => build(limit, train)).toThrow(/positive compiler budget/);
  const driver = vi.spyOn(clang, "run");
  onTestFinished(() => {
    driver.mockRestore();
  });
  build(1500, train);
  const steps = driver.mock.calls.map(([, args]) => args);
  const compile = steps.filter((args) => args.includes("-c") && args.includes("-O0"));
  expect(compile).toHaveLength(1);
  const object = compile[0]![compile[0]!.indexOf("-o") + 1]!;
  expect(object).toMatch(/quick-.*\.ll\.o$/);
  const links = steps.filter((args) => !args.includes("-c") && args.includes(object));
  expect(links).toHaveLength(2);
  expect(links[0]).toContain("-fprofile-generate");
  expect(links[1]!.some((arg) => arg.startsWith("-fprofile-use="))).toBe(true);
  expect(calls).toBe(1);
  execFileSync(exe, ["second"]);
}, 60000);

it("keeps an oversized callee out of a trained caller and an alias with its definition", async () => {
  const b = await assemble(`(module
    (memory 1)
    (tag $problem (export "problem"))
    (func $slow (param i32) (result i32) local.get 0 ${"i32.const 5 i32.add ".repeat(18)})
    (func (export "read") (result i32) i32.const 1 call $slow))`);
  const main = { entries: { names: ["read"], thrown: "problem" }, text: "" };
  const modules = nativeSources(b, "", main, { maxTrainingBodyBytes: 300 });
  const alias = Object.values(modules).find((text) => text.includes("@js2_thrown = alias"));
  expect(alias).toContain("@thrown = hidden global");
  const caller = Object.entries(modules).find(
    ([name, text]) => name.startsWith("program") && text.includes("call ") && text.includes("@fn_slow."),
  );
  expect(caller?.[1]).toMatch(/declare hidden \w+ i32 @fn_slow\./);
  expect(
    Object.values(modules)
      .join("\n")
      .match(/^define .*@fn_slow\./gm),
  ).toHaveLength(1);
});

it("imports direct callees within budget, leaving addresses and transitive calls as declarations", () => {
  const nested = "  %n = call i32 @nested()\n  ret i32 %n";
  const small = new Map([
    ["@wrapper", { head: "i32 @wrapper()", body: nested }],
    [
      "@long",
      {
        head: "i32 @long()",
        body: "  %a = add i32 1, 1\n".repeat(80) + nested,
      },
    ],
    ["@nested", { head: "i32 @nested()", body: "  ret i32 1" }],
  ]);
  const declarations = new Map([["@nested", "declare hidden i32 @nested()"]]);
  const imports = (name: string, calls: number, tiny?: number) =>
    importedBodies(small, new Map([[name, calls]]), new Set(), declarations, tiny);
  expect(imports("@wrapper", 1).get("@wrapper")).toContain("define available_externally hidden");
  expect(imports("@wrapper", 1).get("@nested")).toEqual(declarations.get("@nested"));
  expect(imports("@wrapper", 0).size).toBe(0);
  // (#10713) The copies of a longer body with a call are charged, those of a tiny one only where weights choose its sites.
  expect(imports("@long", 1).has("@long")).toBe(true);
  expect(imports("@long", 65536).size).toBe(0);
  expect(imports("@wrapper", 65536).has("@wrapper")).toBe(true);
  expect(imports("@wrapper", 65536, 0).size).toBe(0);
});

it("preserves ordinary output below the limit and reports oversized frames while training", async () => {
  const module = translateModule(await binary(), { names: ["bench"] });
  expect(programFiles(module, "whole", 1_000_000)).toEqual(programFiles(module, "whole"));
  const build = (message: string) =>
    programFiles(
      {
        ...module,
        frame() {
          throw new RangeError(message);
        },
      },
      "whole",
      1,
    );
  expect(() => build("Invalid string length")).toThrow("exceeds the host string limit");
  expect(() => build("bad operand")).toThrow("bad operand");
});
