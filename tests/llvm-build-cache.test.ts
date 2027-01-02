// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openBuildStore } from "../src/cli-build-store.js";
import { openLlvmObjects } from "../src/cli/llvm-objects.js";
import { openCacheDirectory } from "../src/cli-cache-directory.js";
import { compile } from "../src/index.js";
import { useBuildStore } from "../src/ir-option/build-store.js";
import { optimizeModule } from "../src/native/webassembly/optimize-module.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const original = preparedValidationEnabled();
let root: string;
const command = () => join(root, "cli.mjs");
const open = () => openBuildStore(root, { commandLine: command(), usesLibraries: false, optimizer: "llvm" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "js2-llvm-cache-"));
  writeFileSync(command(), "");
  setPreparedValidation(false);
});

afterEach(() => {
  setPreparedValidation(original);
  useBuildStore(undefined);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("LLVM builds", { timeout: 60000 }, () => {
  it("reuses code with fresh data and discards damaged objects", async () => {
    const input = (letter: string) =>
      assemble(`(module (memory 1) (data (i32.const 0) "${letter}")
       (func (export "f") (result i32) (i32.load8_u (i32.const 0))))`);
    const first = await input("A");
    const second = await input("B");
    const store = open().llvm!;
    expect(store).toBeDefined();
    optimizeModule(first, "-O2", store);
    const next = open().llvm!;
    const writes = vi.spyOn(next, "write");
    const answer = optimizeModule(second, "-O2", next);
    const { instance } = await WebAssembly.instantiate(answer as BufferSource, {});
    expect((instance.exports.f as () => number)()).toBe(66);
    expect(writes).not.toHaveBeenCalled();
    const entries = readdirSync(join(root, "llvm"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(entries).toHaveLength(1);
    for (const entry of entries) writeFileSync(join(entry.parentPath, entry.name), "broken");
    expect(optimizeModule(second, "-O2", next)).toEqual(answer);
    expect(writes).toHaveBeenCalledTimes(1);
    optimizeModule(second, "-O1", next);
    expect(writes).toHaveBeenCalledTimes(2);
  });

  it("keys native objects by CPU and optimization level and relinks each executable", async () => {
    const binary = await assemble('(module (memory 1) (func (export "_start")))');
    const hits: boolean[] = [];
    const perBuild: boolean[][] = [];
    const cache = openCacheDirectory(root, "native", command());
    const objects = {
      ...cache,
      read(key: string) {
        const kept = cache.read(key);
        hits.push(Boolean(kept));
        return kept;
      },
    };
    const cpu = process.arch === "x64" ? "x86-64-v2" : "generic";
    for (const options of [{}, { optimize: false }, { optimize: true }, { optimize: false }, { cpu }]) {
      const program = nativeProgram(binary, { ...options, objects });
      perBuild.push(hits.splice(0));
      try {
        expect(program.run().status).toBe(0);
      } finally {
        program.remove();
      }
    }
    // Optimized builds look up the plan, code and runtime separately.
    // Every lookup must agree on whether this CPU and optimization level were seen.
    const expected = [false, false, true, true, false];
    expect(perBuild).toHaveLength(expected.length);
    for (const [i, reads] of perBuild.entries()) {
      expect(reads.length).toBeGreaterThan(0);
      expect(reads).toEqual(Array(reads.length).fill(expected[i]));
    }
  });

  it("#11103 finds an object again wherever its text was cut", () => {
    const store = open().llvm!;
    store.write(["first\n", "second\n"], "-O2", new Uint8Array([42]));
    expect(store.read(["first\nsecond\n"], "-O2")).toEqual(Buffer.from([42]));
    expect(store.read(["first\n", "third\n"], "-O2")).toBeUndefined();
  });

  it("rejects a different clang identity, and skips opaque commands", () => {
    const original = open().llvm!;
    const changed = openLlvmObjects(root, () => ({ ...original.tool, version: "different version" }), command())!;
    original.write(["unit"], "-O2", new Uint8Array([42]));
    expect(changed.identity).not.toEqual(original.identity);
    expect(changed.read(["unit"], "-O2")).toBeUndefined();
    expect(openLlvmObjects(root, () => ({ ...original.tool, compiler: "wrapper clang" }), command())).toBeUndefined();
  });

  it("reuses finished output, checks again on request, and fails without a compiler", async () => {
    const program = (factor: number) =>
      compile(`export function f(x:number):number {return x*${factor};}`, {
        target: "linear",
        optimizer: "llvm",
        optimize: 4,
        prefer: "fast",
      });
    const first = open();
    useBuildStore(first);
    const made = await program(2);
    expect(made.success).toBe(true);
    const next = open();
    const read = vi.spyOn(next.llvm!, "read");
    const write = vi.spyOn(next, "write");
    useBuildStore(next);
    expect((await program(2)).binary).toEqual(made.binary);
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    setPreparedValidation(true);
    expect((await program(2)).binary).toEqual(made.binary);
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    setPreparedValidation(false);
    const other = await program(3);
    expect(read).toHaveBeenCalledTimes(1);
    const { instance } = await WebAssembly.instantiate(other.binary as BufferSource, {});
    expect((instance.exports.f as (x: number) => number)(5)).toBe(15);
    vi.stubEnv("CC", "");
    vi.stubEnv("PATH", root);
    useBuildStore(open());
    const missing = await program(2);
    expect(missing.success).toBe(false);
    expect(missing.errors.map((e) => e.message).join()).toContain("needs clang");
  });
});
