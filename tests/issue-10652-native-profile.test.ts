// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { nativeSetting } from "../src/cli/native-options.js";
import { buildCommand, buildExecutable } from "../src/native/build-executable.js";
import { PROGRAM_SUFFIX, profileReader, run, selectClang } from "../src/native/clang.js";
import { assemble } from "./native-helpers.js";

function paths() {
  const dir = mkdtempSync(join(tmpdir(), "js2 profile-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, output: join(dir, `app${PROGRAM_SUFFIX}`), file: join(dir, "training.profdata") };
}

async function fixture(branch = "") {
  const binary = await assemble(`(module
    (import "wasi_snapshot_preview1" "args_sizes_get" (func $args (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
    (memory (export "memory") 1)
    (func (export "_start")
      (drop (call $args (i32.const 0) (i32.const 4)))
      ${branch}
      (call $exit (i32.add (i32.const 20) (i32.load (i32.const 0))))))`);
  return { ...paths(), binary };
}

// Some distributions package the profiling runtime and llvm-profdata separately from clang.
// Check them on an independent C program so a broken native build fails the test.
function profileTool(dir: string) {
  const { compiler, version } = selectClang(process.env.CC?.trim());
  const [command, ...args] = existsSync(compiler) ? [compiler] : compiler.split(/\s+/);
  const exe = join(dir, `probe${PROGRAM_SUFFIX}`);
  const raw = join(dir, "probe.profraw");
  const link = spawnSync(command!, [...args, "-fprofile-generate", "-x", "c", "-", "-o", exe], {
    input: "int main(void) { return 0; }",
  });
  if (link.status !== 0 || spawnSync(exe, [], { env: { ...process.env, LLVM_PROFILE_FILE: raw } }).status !== 0) return;
  const reader = profileReader({ compiler, version });
  const [tool, ...prefix] = existsSync(reader) ? [reader] : reader.split(/\s+/);
  if (spawnSync(tool!, [...prefix, "merge", raw, "-o", join(dir, "probe.profdata")]).status !== 0) return;
  return (args: string[]) => execFileSync(tool!, [...prefix, ...args], { encoding: "utf8" });
}

const stale = /hash mismatch|control flow change|profile.*out.of.date/i;

function training(dir: string, file: string, skip: (reason: string) => never) {
  const tool = profileTool(dir);
  if (!tool) {
    // Vitest skips onTestFinished when a test calls skip() at run time.
    rmSync(dir, { recursive: true, force: true });
    skip("clang needs its profiling runtime and a compatible llvm-profdata");
  }
  const raw = join(dir, "training.profraw");
  const unused = join(dir, "unused.profraw");
  vi.stubEnv("LLVM_PROFILE_FILE", raw);
  onTestFinished(() => vi.unstubAllEnvs());
  const merge = () => {
    tool(["merge", raw, "-o", file]);
    vi.stubEnv("LLVM_PROFILE_FILE", unused);
    const counts = tool(["show", "--all-functions", "--counts", file]);
    expect(counts).not.toContain("js2-native-");
    return counts;
  };
  return { raw, unused, merge };
}

describe("#10652 native execution profiles", { timeout: 60_000 }, () => {
  it("keeps a large warning stream and the final linker error", async () => {
    const { dir } = await fixture();
    const log = join(dir, "clang.log");
    const warn = 'process.stderr.write("x".repeat(1_100_000) + "last warning")';
    expect(run(process.execPath, ["-e", warn], log)).toHaveLength(1_100_012);
    const fail = warn + '; process.stderr.write("link error"); process.exitCode = 1';
    expect(() => run(process.execPath, ["-e", fail], log)).toThrow(/link error$/);
  });

  it("keeps the CPU and accepts one profiling mode, with either spelling of the file argument", () => {
    const cpu = { cpu: "native" };
    const next = vi.fn(() => "a b.profdata");
    const use = { ...cpu, profile: { kind: "use", file: "a b.profdata" } } as const;
    expect(nativeSetting(cpu, "--native-profile-use=a b.profdata", next)).toEqual(use);
    expect(nativeSetting(cpu, "--native-profile-use", next)).toEqual(use);
    expect(nativeSetting(use, "--native-profile-generate", next)).toMatch(/choose one/);
    expect(nativeSetting(cpu, "--native-profile-generate=x", next)).toMatch(/takes no value/);
    expect(nativeSetting(cpu, "--native-profile-generate", next)).toEqual({ ...cpu, profile: { kind: "generate" } });
    expect(nativeSetting(cpu, "--native-profile-use", () => "--native")).toMatch(/requires/);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("rejects unoptimized training and an output path that overwrites its profile", async () => {
    const { binary, output } = await fixture();
    expect(() => buildExecutable(binary, output, { optimize: false, profile: { kind: "generate" } })).toThrow(
      /optimized build/,
    );
    expect(() => buildExecutable(binary, output, { profile: { kind: "use", file: output } })).toThrow(/overwrite/);
  });

  it("recognizes an alias of the profile at the output path", async () => {
    const { binary, output, file } = await fixture();
    writeFileSync(file, "previous profile");
    const build = () => buildExecutable(binary, output, { profile: { kind: "use", file } });
    linkSync(file, output);
    expect(build).toThrow(/overwrite/);
    expect(readFileSync(file, "utf8")).toBe("previous profile");
  });

  it("preserves previous output when the requested profile is missing", async () => {
    const { binary, output, file } = await fixture();
    writeFileSync(output, "previous build");
    expect(() => buildExecutable(binary, output, { profile: { kind: "use", file } })).toThrow("training.profdata");
    expect(readFileSync(output, "utf8")).toBe("previous build");
  });

  it("rejects manual options alongside automatic training without invoking a callback", async () => {
    const { binary, output } = await fixture();
    const train = vi.fn(() => []);
    await expect(buildCommand(binary, output, { train, profile: { kind: "generate" } })).rejects.toThrow(
      /choose either/,
    );
    expect(train).not.toHaveBeenCalled();
    await expect(
      buildCommand(binary, output, { maxTrainingBodyBytes: 100, profile: { kind: "generate" } }),
    ).rejects.toThrow(/automatic training/);
  });

  it("protects the merged input from side outputs of --beside-native", async () => {
    const { dir, file } = paths();
    const input = join(dir, "app.js");
    const wasm = join(dir, "app.wasm");
    writeFileSync(input, "console.log(42);");
    writeFileSync(file, "previous profile");
    linkSync(file, join(dir, "app.imports.js"));
    const command = ["--import", "tsx", resolve("src/cli.ts"), input, "--target", "wasi", "--beside-native"];
    const build = (path: string) =>
      promisify(execFile)(process.execPath, [...command, "--native-profile-use", path, "-o", dir]);
    await expect(build(join(dir, "missing.profdata"))).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("missing.profdata"),
    });
    await expect(build(file)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("would overwrite its LLVM profile"),
    });
    expect(readFileSync(file, "utf8")).toBe("previous profile");
    expect(existsSync(wasm)).toBe(false);
  });

  it("trains, merges and rebuilds without reading or writing cached objects", async ({ skip }) => {
    const { dir, binary, output, file } = await fixture();
    const { raw, unused, merge } = training(dir, file, skip);
    const objects = { read: vi.fn(), write: vi.fn() };

    await buildCommand(binary, output, { objects, profile: { kind: "generate" } });
    expect(existsSync(raw)).toBe(false);
    expect(spawnSync(output, ["train"]).status).toBe(22);
    expect(merge()).toMatch(/js2_(?:_start|initialize):[^:]*Hash:[^:]*Counters:[^:]*Block counts: \[[^\]]*[1-9]/);
    const options = { objects, profile: { kind: "use", file } } as const;
    expect((await buildCommand(binary, output, options)).warnings ?? "").not.toMatch(stale);
    expect(spawnSync(output, ["train"]).status).toBe(22);
    expect(spawnSync(output, ["other", "input"]).status).toBe(23);
    expect(existsSync(unused)).toBe(false);
    // A changed control-flow graph can link successfully after LLVM discards counters.
    const changed = await fixture(`(if (i32.eq (i32.load (i32.const 0)) (i32.const 2))
      (then (call $exit (i32.const 7))))`);
    const { warnings } = await buildCommand(changed.binary, changed.output, options);
    expect(warnings).toMatch(stale);
    expect(spawnSync(changed.output, ["train"]).status).toBe(7);
    // Replacing a profile in place must reach clang even with identical source and options.
    writeFileSync(file, "invalid profile");
    expect(() => buildExecutable(binary, output, options)).toThrow(/profile/i);
    expect(objects.read).not.toHaveBeenCalled();
    expect(objects.write).not.toHaveBeenCalled();
  });
});
