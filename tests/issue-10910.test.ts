// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildTrainedExecutable } from "../src/native/build-executable.js";
import { PROGRAM_SUFFIX, profileReader, selectClang } from "../src/native/clang.js";
import { assemble } from "./native-helpers.js";

vi.mock("node:child_process", async (original) => {
  const commands = await original<typeof import("node:child_process")>();
  return { ...commands, execFile: vi.fn(commands.execFile) };
});

it("reuses instrumented and plain LLVM separately but always retrains and applies fresh counts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 training "));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "trained" + PROGRAM_SUFFIX);
  const control = join(dir, "plain" + PROGRAM_SUFFIX);
  const reader = profileReader(selectClang(process.env.CC?.trim()));
  const [tool, ...prefix] = existsSync(reader) ? [reader] : reader.split(/\s+/);
  const saved = new Map<string, Uint8Array>();
  const store = { read: (k: string) => saved.get(k), write: (k: string, v: Uint8Array) => saved.set(k, v) };
  const main = {
    entries: { names: ["value"] },
    text: `double js2_value(void);
      int main(int argc, char **argv) {
        js2_prepare(argc, argv);
        double total = 0;
        for (int i = 1; i < argc; ++i) total += js2_value();
        printf("%.0f", total);
        return 0;
      }`,
  };
  const sources = new Map<string, string>();
  async function check(value: number, repeats: number) {
    const wasm = await assemble(`(module (memory (export "memory") 1)
      (global $n (mut i32) (i32.const 0))
      (func $increment (global.set $n (i32.add (global.get $n) (i32.const 1))))
      (func $init ${"(call $increment) ".repeat(120)})
      (start $init)
      (func (export "value") (result f64) (f64.const ${value})))`);
    const run = (exe: string, env = process.env) =>
      expect(execFileSync(exe, Array<string>(repeats).fill("x"), { env, encoding: "utf8" })).toBe(
        String(value * repeats),
      );
    const changed: string[] = [];
    const train = vi.fn((exe: string, folder: string) => {
      for (const name of readdirSync(folder).filter((n) => /^program.*\.ll$/.test(n))) {
        const text = readFileSync(join(folder, name), "utf8");
        if (sources.get(name) !== text) changed.push(name);
        sources.set(name, text);
      }
      const raw = join(folder, "training.profraw");
      run(exe, { ...process.env, LLVM_PROFILE_FILE: raw });
      return [raw];
    });
    const jobs = vi.mocked(execFile).mockClear();
    const options = {
      train,
      jobs: 1,
      maxTrainingBodyBytes: 1200,
      control,
      controlObjects: store,
      trainingObjects: store,
      onProfileObjects: vi.fn(() => {
        const used = jobs.mock.calls
          .flatMap(([, args]) => args as string[])
          .find((s) => s.startsWith("-fprofile-use="));
        const profile = used!.slice("-fprofile-use=".length);
        const counts = execFileSync(tool!, [...prefix, "show", "--counts", "--function=js2_value", profile], {
          encoding: "utf8",
        });
        expect(counts).toMatch(new RegExp(`Block counts: .*\\b${repeats}\\b`));
      }),
    };
    await buildTrainedExecutable(wasm, output, options, main);
    expect(train).toHaveBeenCalledOnce();
    expect(options.onProfileObjects).toHaveBeenCalledOnce();
    run(control);
    run(output);
    const calls = jobs.mock.calls.map(([, args]) => args as string[]);
    const inputs = (flag: string) =>
      calls
        .filter((args) => args.some((s) => s.startsWith(flag)))
        .map((args) => basename(args.at(-3)!))
        .sort();
    const misses = ["runtime.c", ...changed].sort();
    expect(inputs("-fprofile-generate")).toEqual(misses);
    expect(inputs("-w")).toEqual(misses);
    expect(inputs("-static-func-full-module-prefix=false")).toEqual([...misses, ...sources.keys(), "runtime.c"].sort());
    expect(inputs("-fprofile-use=")).toEqual(["runtime.c", ...sources.keys()].sort());
    return changed.length;
  }
  expect(await check(5, 3)).toBeGreaterThan(1);
  expect(await check(5, 7)).toBe(0);
  const changed = await check(6, 5);
  expect(changed).toBeGreaterThan(0);
  expect(changed).toBeLessThan(sources.size);
}, 90000);
