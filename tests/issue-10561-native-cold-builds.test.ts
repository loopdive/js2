// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCommand, nativeSources } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
import * as runtime from "../src/native/compile-runtime.js";
import { assemble } from "./native-helpers.js";

let folder: string;
let file: string;
const command = () => assemble('(module (memory 1) (func (export "_start")))');

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "js2 native build-"));
  file = join(folder, "program" + clang.PROGRAM_SUFFIX);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe("native command objects", { timeout: 60000 }, () => {
  it("uses the current headers even when LLVM supplies the same object", async () => {
    vi.stubEnv("CPATH", folder);
    const binary = await command();
    const cache = new Map<string, Uint8Array>();
    const objects = {
      read: vi.fn((id: string) => cache.get(id)),
      write: vi.fn((id: string, value: Uint8Array) => cache.set(id, value)),
    };
    await buildCommand(binary, file, { objects, optimize: false });
    expect(spawnSync(file).status).toBe(0);
    const previous = readFileSync(file);
    writeFileSync(join(folder, "stdio.h"), '#error "changed runtime header"\n');
    await expect(buildCommand(binary, file, { objects, optimize: false })).rejects.toThrow("changed runtime header");
    expect(objects.read).toHaveBeenCalledTimes(2);
    expect(objects.write).toHaveBeenCalledTimes(1);
    expect(readFileSync(file).equals(previous)).toBe(true);
  });

  it("joins the runtime before cleaning up a failed LLVM job", async () => {
    const run = runtime.compileRuntime;
    const steps: string[] = [];
    vi.spyOn(runtime, "compileRuntime").mockImplementation(async (...args) => {
      steps.push("start");
      await run(...args);
      steps.push("done");
    });
    const objects = {
      read() {
        steps.push("read");
        throw new Error("failed object read");
      },
      write: vi.fn(),
    };
    writeFileSync(file, "previous");
    // Only the unoptimized driver starts the runtime before reading cached LLVM objects.
    await expect(buildCommand(await command(), file, { objects, optimize: false })).rejects.toThrow(
      "failed object read",
    );
    expect(steps).toEqual(["start", "read", "done"]);
    expect(readFileSync(file, "utf8")).toBe("previous");
  });

  it("keeps ordinary objects and the previous executable out of a failed training run", async () => {
    const objects = { read: vi.fn(), write: vi.fn() };
    const separate = vi.spyOn(runtime, "compileRuntime");
    // Isolate driver selection from platform availability of the LLVM profiling runtime.
    const driver = vi.spyOn(clang, "run").mockImplementation(() => {});
    const input = await assemble('(module (memory 1) (data (i32.const 0) "abc") (func (export "_start")))');
    const train = vi.fn((_executable: string, directory: string) => {
      expect(readdirSync(directory).filter((name) => name.endsWith(".ll"))).toEqual(["program.ll"]);
      expect(readFileSync(join(directory, "program.ll"), "utf8")).toContain("@data");
      return [];
    });
    const system = "aarch64-linux-gnu";
    expect(nativeSources(input, system)).toHaveProperty(["data.ll"]);
    expect(nativeSources(input, system, undefined, { train })).not.toHaveProperty(["data.ll"]);
    writeFileSync(file, "previous");
    await expect(buildCommand(input, file, { objects, train })).rejects.toThrow("no training profiles");
    expect(train).toHaveBeenCalledOnce();
    expect(driver).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        "-fprofile-generate",
        expect.stringMatching(/runtime\.c$/),
        expect.stringMatching(/program\.ll$/),
      ]),
    );
    expect(separate).not.toHaveBeenCalled();
    expect(objects.read).not.toHaveBeenCalled();
    expect(objects.write).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe("previous");
  });

  it("preserves the previous output when clang rejects a CPU", async () => {
    writeFileSync(file, "previous");
    await expect(buildCommand(await command(), file, { cpu: "abacus" })).rejects.toThrow(clang.NativeBuildError);
    expect(readFileSync(file, "utf8")).toBe("previous");
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it("links a production command without a cache", async () => {
    await buildCommand(await command(), file, {});
    expect(spawnSync(file).status).toBe(0);
  });
});
