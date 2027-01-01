// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildTrainedExecutable } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
import { assemble } from "./native-helpers.js";

vi.mock("node:child_process", async (original) => {
  const commands = await original<typeof import("node:child_process")>();
  return { ...commands, execFile: vi.fn(commands.execFile) };
});

const main = {
  entries: { names: ["value"] },
  text: `double js2_value(void);
    int main(int argc, char **argv) {
      js2_prepare(argc, argv);
      printf("%.0f", js2_value());
      return 0;
    }`,
};

it("only reuses matching plain LLVM jobs and always relinks in input order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 control "));
  const output = join(dir, "trained" + clang.PROGRAM_SUFFIX);
  const control = join(dir, "plain" + clang.PROGRAM_SUFFIX);
  const runner = vi.spyOn(clang, "run");
  onTestFinished(() => {
    runner.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
  const units = new Map<string, Uint8Array>();
  const store = {
    read: vi.fn((key: string) => units.get(key)),
    write: vi.fn((key: string, value: Uint8Array) => units.set(key, value)),
  };
  const jobs = vi.mocked(execFile);
  async function check(value: number, cache: boolean, cpu = "native") {
    const program = await assemble(`(module (memory (export "memory") 1)
      (global $n (mut i32) (i32.const 0))
      (func $increment (global.set $n (i32.add (global.get $n) (i32.const 1))))
      (func $init ${"(call $increment) ".repeat(120)})
      (start $init)
      (func (export "value") (result f64) (f64.const ${value})))`);
    const run = (exe: string, env = process.env) =>
      expect(execFileSync(exe, [], { env, encoding: "utf8" })).toEqual(String(value));
    function train(exe: string, folder: string) {
      const file = join(folder, "training.profraw");
      run(exe, { ...process.env, LLVM_PROFILE_FILE: file });
      return [file];
    }
    jobs.mockClear();
    runner.mockClear();
    store.read.mockClear();
    store.write.mockClear();
    await buildTrainedExecutable(
      program,
      output,
      { cpu, train, jobs: 1, maxTrainingBodyBytes: 1200, control, controlObjects: cache ? store : undefined },
      main,
    );
    run(control);
    run(output);
    const calls = jobs.mock.calls.map(([, args]) => args as string[]);
    const links = runner.mock.calls
      .map(([, args]) => args)
      .filter((args) => !args.includes("-c") && args.some((x) => x.endsWith(".o")));
    expect(links).toHaveLength(3);
    const inputs = links.map((args) => args.filter((x) => x.endsWith(".o")).map((x) => basename(x)));
    expect(inputs[1]).toEqual(inputs[0]);
    expect(inputs[2]).toEqual(inputs[0]);
    const generation = calls.filter((args) => args.includes("-fprofile-generate"));
    const optimized = calls.filter((args) => args.includes("-Werror=profile-instr-out-of-date"));
    const plain = calls.filter((args) => args.includes("-w"));
    const eligible = inputs[0]!.filter((x) => !x.startsWith("quick-"));
    expect(eligible.length).toBe(inputs[0]!.length - 1);
    expect(generation).toHaveLength(eligible.length);
    expect(optimized).toHaveLength(generation.length);
    const flags = [...clang.machineFlags(cpu, false), "-O3", "-w"];
    expect(links[1]!.slice(0, flags.length)).toEqual(flags);
    for (const args of plain) expect(args.slice(0, -3)).toEqual([...flags, "-c"]);
    const misses = plain.filter((args) => args.at(-3)?.endsWith(".ll")).length;
    expect(plain.filter((args) => args.at(-3)?.endsWith("runtime.c"))).toHaveLength(1);
    expect(store.read).toHaveBeenCalledTimes(cache ? eligible.filter((x) => x.endsWith(".ll.o")).length : 0);
    expect(store.write).toHaveBeenCalledTimes(cache ? misses : 0);
    return misses;
  }
  const count = await check(5, false);
  expect(count).toBeGreaterThan(1);
  expect(await check(5, true)).toBe(count);
  expect(units.size).toBe(count);
  expect(await check(5, true)).toBe(0);
  const first = units.keys().next().value!;
  units.set(first, new Uint8Array(64));
  expect(await check(5, true)).toBe(1);
  const changed = await check(6, true);
  expect(changed).toBeGreaterThan(0);
  expect(changed).toBeLessThan(count);
  expect(await check(6, true, process.arch === "x64" ? "x86-64" : "generic")).toBe(count);
}, 90000);
