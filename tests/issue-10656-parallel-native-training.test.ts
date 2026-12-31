// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildExecutable, buildTrainedExecutable } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
import { compileTasks } from "../src/native/compile-tasks.js";
import { assemble } from "./native-helpers.js";

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "js2 training "));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return {
    folder,
    output: join(folder, "trained" + clang.PROGRAM_SUFFIX),
    control: join(folder, "plain" + clang.PROGRAM_SUFFIX),
  };
}

const main = {
  entries: { names: ["value"] },
  text: `double js2_value(double);
    int main(int argc, char **argv) {
      js2_prepare(argc, argv);
      printf("%.0f", js2_value(argc));
      return 0;
    }`,
};
const binary = () =>
  assemble(`(module
  (memory (export "memory") 1)
  (global $n (mut i32) (i32.const 5))
  (func $increment (global.set $n (i32.add (global.get $n) (i32.const 1))))
  (func $init ${"(call $increment) ".repeat(120)})
  (start $init)
  (func (export "value") (param f64) (result f64) (f64.add (local.get 0)(f64.convert_i32_s (global.get $n)))))`);

function train(exe: string, dir: string) {
  const file = join(dir, "train.profraw");
  const env = { ...process.env, LLVM_PROFILE_FILE: file };
  expect(execFileSync(exe, [], { env, encoding: "utf8" })).toEqual("126");
  return [file];
}

it("reuses each quick object in all three stages and links in the original order", async () => {
  const { output, control, folder } = fixture();
  const program = await binary();
  const options = { train, maxTrainingBodyBytes: 1200 };
  buildExecutable(program, output, options, main);
  // The macOS linker signs with a fresh temporary identifier on each invocation.
  const reference = execFileSync(output, ["second"], { encoding: "utf8" });
  expect(reference).toEqual("127");
  const runner = vi.spyOn(clang, "run");
  onTestFinished(() => {
    runner.mockRestore();
  });
  const captured: string[][] = [];
  async function onProfileObjects(paths: readonly string[]) {
    expect(runner.mock.calls.at(-1)?.[1]).toContain("-Werror=profile-instr-out-of-date");
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const path of paths) expect(readFileSync(path).length).toBeGreaterThan(0);
    captured.push([...paths]);
  }
  const opts = { ...options, control, jobs: 2, onProfileObjects };
  const result = await buildTrainedExecutable(program, output, opts, main);
  const calls = runner.mock.calls.map(([, args]) => args);
  const quick = calls.filter((args) => args.includes("-O0") && args.includes("-c"));
  expect(quick.length).toBe(1);
  const object = quick[0]!.at(-1)!;
  const links = calls.filter((args) => args.includes(object) && !args.includes("-c"));
  expect(links.length).toBe(3);
  const inputs = links.map((args) => args.filter((arg) => arg.endsWith(".o")));
  expect(inputs[0]).toEqual(inputs[1]);
  expect(inputs[1]).toEqual(inputs[2]);
  expect(links[0]).toContain("-fprofile-generate");
  expect(links[1]!.some((x) => x.startsWith("-fprofile"))).toBe(false);
  expect(links[2]).toContain("-Werror=profile-instr-out-of-date");
  const optimized = inputs[2]!.filter((path) => path.endsWith(".ll.o") && path !== object);
  expect(optimized.length).toBeGreaterThan(0);
  expect(captured).toEqual([optimized]);
  for (const path of optimized) expect(existsSync(path)).toBe(false);
  expect(result.controlMs).toBeGreaterThan(0);
  for (const exe of [output, control]) expect(execFileSync(exe, ["second"], { encoding: "utf8" })).toEqual(reference);
  expect(readdirSync(folder)).toHaveLength(2);
}, 90000);

it.each([
  { step: "training", message: "no training profiles" },
  { step: "collection", message: "cannot record weights" },
])(
  "preserves old outputs on failed $step",
  async ({ step, message }) => {
    const { output, control, folder } = fixture();
    for (const path of [output, control]) writeFileSync(path, "old");
    let temporary = "";
    const onProfileObjects = vi.fn(async () => {
      throw new Error("cannot record weights");
    });
    const options = {
      train: (exe: string, dir: string) => {
        temporary = dir;
        return step === "training" ? [] : train(exe, dir);
      },
      jobs: 2,
      maxTrainingBodyBytes: 1200,
      control,
      onProfileObjects,
    };
    await expect(buildTrainedExecutable(await binary(), output, options, main)).rejects.toThrow(message);
    expect(onProfileObjects).toHaveBeenCalledTimes(step === "training" ? 0 : 1);
    expect(temporary).toBeTruthy();
    expect(existsSync(temporary)).toBe(false);
    for (const path of [output, control]) expect(readFileSync(path, "utf8")).toBe("old");
    expect(readdirSync(folder)).toHaveLength(2);
  },
  60000,
);

it("rejects invalid limits and colliding control files before translation", async () => {
  const { output } = fixture();
  const options = { train, maxTrainingBodyBytes: 1200 };
  for (const jobs of [0, -1, 1.5, NaN]) {
    await expect(buildTrainedExecutable(new Uint8Array(), output, { ...options, jobs }, main)).rejects.toThrow(
      /job count/,
    );
  }
  await expect(
    buildTrainedExecutable(new Uint8Array(), output, { ...options, control: output, jobs: 2 }, main),
  ).rejects.toThrow(/separate control/);
});

it("drains both live compilers and leaves pending tasks untouched after failure", async () => {
  const { folder } = fixture();
  const ready = join(folder, "ready");
  const failed = join(folder, "failed");
  // The second process cannot finish before the first callback fails.
  const wait = `
    const fs = require("node:fs");
    if (process.argv[2]) fs.writeFileSync(process.argv[2], "ready");
    const fallback=setTimeout(()=>process.exit(1),10000);
    function check(){if (fs.existsSync(process.argv[1])) clearTimeout(fallback); else setTimeout(check,10);}
    check();`;
  const done: number[] = [];
  const jobs = [
    {
      args: ["-e", wait, ready],
      save() {
        writeFileSync(failed, "failed");
        throw new Error("store failed");
      },
    },
    {
      args: ["-e", wait, failed, ready],
      save() {
        done.push(2);
      },
    },
    {
      args: ["-e", ""],
      save() {
        done.push(3);
      },
    },
  ];
  await expect(compileTasks(process.execPath, jobs, 2)).rejects.toThrow("store failed");
  expect(done).toEqual([2]);
}, 30000);

it("propagates actual compiler failures", async () => {
  await expect(
    compileTasks(process.execPath, [{ args: ["-e", "console.error('compiler error');process.exit(2)"] }], 1),
  ).rejects.toThrow("compiler error");
});
