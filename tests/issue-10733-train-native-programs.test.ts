// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10733) `--native --train`: the program is built with counters, a script uses it, and clang gets what it has counted.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { loadNativeTraining } from "../src/cli/training.js";
import { buildTrainedExecutable, nativeSources } from "../src/native/build-executable.js";
import { PROGRAM_SUFFIX, profileReader, selectClang } from "../src/native/clang.js";
import { assemble } from "./native-helpers.js";

const LINUX = "x86_64-pc-linux-gnu";

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "js2-10733-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function training(text: string) {
  const file = join(folder(), "train.mjs");
  writeFileSync(file, text);
  return loadNativeTraining(file);
}

/** Runs until a signal ends it, or exits with 22 where it gets an argument. */
const waits = () =>
  assemble(`(module
    (import "wasi_snapshot_preview1" "args_sizes_get" (func $args (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
    (memory (export "memory") 1)
    (func (export "_start")
      (drop (call $args (i32.const 0) (i32.const 4)))
      (if (i32.eq (i32.load (i32.const 0)) (i32.const 1))
        (then (loop $on (i32.store (i32.const 8) (i32.add (i32.load (i32.const 8)) (i32.const 1))) (br $on))))
      (call $exit (i32.const 22))))`);

/** Some systems have the counters of clang in a package of their own. */
function canCount(): boolean {
  const { compiler, version } = selectClang(process.env.CC?.trim());
  const probe = ["-fprofile-generate", "-x", "c", "-", "-o", join(folder(), "probe")];
  return (
    spawnSync(compiler, probe, { input: "int main(void) { return 0; }" }).status === 0 &&
    spawnSync(profileReader({ compiler, version }), ["--version"]).status === 0
  );
}

describe("#10733 the training script of a native program", () => {
  it("runs with a place for the counters in its environment, which it leaves as it was", async () => {
    const before = process.env.LLVM_PROFILE_FILE;
    const train = await training(`import { writeFileSync } from "node:fs";
      export default async (program) => {
        const place = process.env.LLVM_PROFILE_FILE;
        await null;
        for (const id of [1, 2]) writeFileSync(place.replace("%p", id), program);
      };`);
    const place = folder();
    expect(await train("a program", place)).toEqual([join(place, "1.profraw"), join(place, "2.profraw")]);
    expect(process.env.LLVM_PROFILE_FILE).toBe(before);
  });

  it("says what failed, and leaves the environment as it was", async () => {
    const before = process.env.LLVM_PROFILE_FILE;
    const train = await training(`export default async () => { throw new Error("no answer"); };`);
    await expect(train("a program", folder())).rejects.toThrow(/train\.mjs failed: no answer/);
    expect(process.env.LLVM_PROFILE_FILE).toBe(before);
  });

  it("has to end the program, and to be a function", async () => {
    const idle = await training("export default () => {};");
    await expect(idle("a program", folder())).rejects.toThrow(/by SIGTERM/);
    await expect(training("export const other = 1;")).rejects.toThrow(/default export/);
  });
});

describe("#10733 programs with counters", { timeout: 60_000 }, () => {
  it("writes what it counted when a signal ends it, and the result keeps its own signals", async ({ skip }) => {
    if (process.platform === "win32" || !canCount()) skip("no counters of clang here");
    const output = join(folder(), "app" + PROGRAM_SUFFIX);
    const train = async (program: string, place: string) => {
      const counters = join(place, "a.profraw");
      const running = spawn(program, { env: { ...process.env, LLVM_PROFILE_FILE: counters } });
      const ended = new Promise<unknown[]>((done) => running.on("exit", (...how) => done(how)));
      setTimeout(() => running.kill("SIGTERM"), 300);
      expect(await ended).toEqual([0, null]);
      expect(existsSync(counters)).toBe(true);
      return [counters];
    };
    await buildTrainedExecutable(await waits(), output, { train });
    expect(spawnSync(output, ["x"]).status).toBe(22);
    expect(spawnSync(output, { timeout: 300 }).signal).toBe("SIGTERM");
  });

  it("gives clang a large program in parts, and only the counting one an end by signal", async () => {
    const sum = "(i32.add (i32.mul (local.get 0) (i32.const 3)) (local.get 1))";
    const functions = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        const steps = `(local.set 0 ${sum})`.repeat(200);
        return `(func (export "f${i}") (param i32 i32) (result i32) ${steps} (local.get 0))`;
      }).join("\n");
    const partsOf = async (count: number, options: Parameters<typeof nativeSources>[3]) =>
      nativeSources(
        await assemble(`(module (memory 1) ${functions(count)} (func (export "_start")))`),
        LINUX,
        undefined,
        options,
      );
    const profile = { kind: "generate" } as const;
    const [small, large, plain] = [
      await partsOf(2, { profile }),
      await partsOf(1300, { profile }),
      await partsOf(2, {}),
    ];
    expect(Object.keys(small).filter((name) => name.endsWith(".ll"))).toEqual(["program.ll"]);
    // A second code file distinguishes a partitioned command from an entry or data file alone.
    expect(large).toHaveProperty(["code-1.ll"]);
    expect(Object.keys(large).filter((name) => name.endsWith(".ll")).length).toBeGreaterThan(3);
    expect([small, plain].map((sources) => sources["runtime.c"]!.includes("JS2_COUNTS"))).toEqual([true, false]);
  });
});
