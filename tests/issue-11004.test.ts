// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildTrainedExecutable, nativeSources } from "../src/native/build-executable.js";
import { madeFor, PROGRAM_SUFFIX, selectClang } from "../src/native/clang.js";
import { compileTasks } from "../src/native/compile-tasks.js";
import { assemble } from "./native-helpers.js";

// Inspect the files at dispatch, before the next worker can finish. Still compile and link with real clang.
const observe = vi.hoisted(() => vi.fn<(args: string[]) => void>());
vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  return {
    ...child,
    execFile(...args: Parameters<typeof child.execFile>) {
      if (Array.isArray(args[1])) observe(args[1]);
      return child.execFile(...args);
    },
  };
});

const llvmFiles = (dir: string) => readdirSync(dir).filter((name) => name.endsWith(".ll"));
const digest = (data: string | Uint8Array) => hash("sha256", data);

it("keeps only active LLVM inputs on disk without changing link order, training or results", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 inputs "));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const wasm = await assemble(`(module (memory (export "memory") 1)
    (global $n (mut i32) (i32.const 0))
    (func $inc (global.set $n (i32.add (global.get $n) (i32.const 1))))
    (func $init ${"(call $inc) ".repeat(120)})
    (start $init)
    (func (export "value") (result f64) (f64.convert_i32_s (global.get $n))))`);
  const main = {
    entries: { names: ["value"] },
    text: `double js2_value(void);
      int main(int argc, char **argv) {
        js2_prepare(argc, argv);
        printf("%.0f", js2_value());
        return 0;
      }`,
  };
  const maxTrainingBodyBytes = 1200;
  const system = madeFor(selectClang(process.env.CC?.trim()).compiler);
  const sources = nativeSources(wasm, system, main, {
    maxTrainingBodyBytes,
    train: () => [],
  });
  const names = Object.keys(sources).map((name) => (name.startsWith("quick-") ? name + ".o" : name));
  const jobs = 2;
  const units = names.filter((name) => name.endsWith(".ll"));
  expect(units.length).toBeGreaterThan(jobs);
  expect(names.some((name) => name.endsWith(".ll.o"))).toBe(true);
  const saved = new Map<string, Uint8Array>();
  const store = {
    read: (k: string) => saved.get(k),
    write: (k: string, v: Uint8Array) => saved.set(k, v),
  };
  onTestFinished(() => {
    observe.mockReset();
  });
  for (const mode of ["bounded", "mutable", "cached"]) {
    const bounded = mode !== "mutable";
    const control = join(dir, mode + "-plain" + PROGRAM_SUFFIX);
    const output = join(dir, mode + PROGRAM_SUFFIX);
    const reported: [string, string][] = [];
    const onImmutableInput = (name: string, data: string | Uint8Array) => {
      if (name.endsWith(".ll")) expect(typeof data).toBe("string");
      if (name.endsWith(".o")) expect(data).toBeInstanceOf(Uint8Array);
      reported.push([name, digest(data)]);
    };
    const inputs = { generate: [], control: [], use: [] } as Record<string, string[]>;
    const comment = "\n; edited while training\n";
    observe.mockImplementation((args) => {
      const source = args.at(-3)!;
      const profile = args.find((s) => s.startsWith("-fprofile-use="));
      const stage = profile ? "use" : args.includes("-fprofile-generate") ? "generate" : "control";
      if (profile) expect(readFileSync(profile.slice("-fprofile-use=".length)).length).toBeGreaterThan(0);
      if (bounded) {
        expect(reported).toHaveLength(names.length);
        expect(llvmFiles(dirname(source)).length).toBeLessThanOrEqual(jobs);
      }
      if (!source.endsWith(".ll")) return;
      const name = basename(source);
      inputs[stage].push(name);
      const edited = !bounded && stage !== "generate" && name === units[0];
      expect(digest(readFileSync(source))).toBe(digest(sources[name] + (edited ? comment : "")));
    });
    const train = vi.fn((exe: string, folder: string) => {
      if (bounded) {
        expect(llvmFiles(folder)).toEqual([]);
        expect(reported).toEqual(
          names.map((name) => [name, digest(sources[name] ?? readFileSync(join(folder, name)))]),
        );
      } else {
        expect(llvmFiles(folder)).toEqual(expect.arrayContaining(units));
        appendFileSync(join(folder, units[0]!), comment);
      }
      const raw = join(folder, "training.profraw");
      expect(
        execFileSync(exe, [], {
          encoding: "utf8",
          env: { ...process.env, LLVM_PROFILE_FILE: raw },
        }),
      ).toBe("120");
      expect(readFileSync(raw).length).toBeGreaterThan(0);
      return [raw];
    });
    await buildTrainedExecutable(
      wasm,
      output,
      {
        train,
        jobs,
        control,
        maxTrainingBodyBytes,
        onImmutableInput: bounded ? onImmutableInput : undefined,
        trainingObjects: store,
        controlObjects: store,
        profileObjects: store,
      },
      main,
    );
    expect(train).toHaveBeenCalledOnce();
    // Only the edited unit should miss after warming the cache.
    const misses = mode === "bounded" ? units : [];
    const afterTraining = bounded ? misses : [units[0]];
    expect(inputs).toEqual({ generate: misses, control: afterTraining, use: afterTraining });
    for (const exe of [control, output]) expect(execFileSync(exe, { encoding: "utf8" })).toBe("120");
  }
}, 90_000);

it("stops before training if the input observer rejects the manifest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 manifest "));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "previous" + PROGRAM_SUFFIX);
  appendFileSync(output, "previous");
  const train = vi.fn(() => []);
  const wasm = await assemble('(module (memory (export "memory") 1) (func (export "_start")))');
  await expect(
    buildTrainedExecutable(wasm, output, {
      train,
      onImmutableInput: async () => {
        throw new Error("manifest rejected");
      },
    }),
  ).rejects.toThrow("manifest rejected");
  expect(train).not.toHaveBeenCalled();
  expect(readFileSync(output, "utf8")).toBe("previous");
}, 30_000);

it("removes a failed worker's source without removing a pre-existing file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 worker "));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "program.ll");
  const task = { args: ["-e", "console.error('rejected input');process.exit(1)"], input: { path, text: "input" } };
  await expect(compileTasks(process.execPath, [task], 1)).rejects.toThrow("rejected input");
  expect(existsSync(path)).toBe(false);
  appendFileSync(path, "other file");
  await expect(compileTasks(process.execPath, [task], 1)).rejects.toMatchObject({ code: "EEXIST" });
  expect(readFileSync(path, "utf8")).toBe("other file");
});
