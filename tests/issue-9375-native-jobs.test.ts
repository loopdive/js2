// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildCommand, buildExecutable } from "../src/native/build-executable.js";
import { findClang, inspectDriver, nativeToolchain, NativeBuildError } from "../src/native/clang.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble } from "./native-helpers.js";

const pieces = Array.from({ length: 64 }, (_, i) => `(data (i32.const ${i + 1}) "ab")`).join("\n");
const command = () =>
  assemble(`(module (memory (export "memory") 1) ${pieces}
    (func (export "_start") (if (i32.ne (i32.load8_u (i32.const 65)) (i32.const 98)) (then unreachable))))`);

it("widens unsigned segment sizes for native copies from the segment table", async () => {
  const text = moduleToLlvm(await command(), { names: ["_start"] });
  expect(text).toContain("zext i32 %size to i64");
  expect(text).toContain("call void @llvm.memcpy.p0.p0.i64(ptr %dest, ptr %source, i64 %length, i1 false)");
  expect(text).not.toContain("@llvm.memcpy.p0.p0.i32(");
});

it.skipIf(process.platform === "win32")(
  "links parallel object builds in the same order as a fresh build",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-jobs-"));
    const file = join(folder, "program");
    const compiler = findClang(undefined);
    const saved = new Map<string, Uint8Array>();
    const writes: string[] = [];
    const objects = {
      read: (key: string) => saved.get(key),
      write(key: string, value: Uint8Array) {
        if (!key.startsWith("plan:")) writes.push(key.split(":")[1]!);
        saved.set(key, value);
      },
    };
    try {
      const binary = await command();
      buildExecutable(binary, file, { compiler });
      const expected = readFileSync(file);
      await buildCommand(binary, file, { compiler, objects }, await inspectDriver("native", compiler));
      expect(writes).toEqual(expect.arrayContaining(["program.ll", "data.ll", "runtime"]));
      expect(readFileSync(file).equals(expected)).toBe(true);
      execFileSync(file);
      writes.length = 0;
      await buildCommand(binary, file, { compiler, objects });
      expect(writes).toEqual([]);
      for (const [key, bytes] of saved) if (key.includes(":data.ll:")) bytes.fill(0);
      await buildCommand(binary, file, { compiler, objects });
      expect(writes).toEqual(["data.ll"]);
      expect(readFileSync(file).equals(expected)).toBe(true);
      expect(readdirSync(folder)).toEqual(["program"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "keeps the existing output and waits for siblings on a compiler error",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-failed-jobs-"));
    const file = join(folder, "program");
    const compiler = join(folder, "driver");
    const writes: string[] = [];
    const objects = {
      read: () => undefined,
      write(key: string) {
        writes.push(key.split(":")[1]!);
      },
    };
    try {
      writeFileSync(file, "previous");
      writeFileSync(
        compiler,
        `#!/bin/sh
case " $* " in
  *" -### "*) echo 'clang version 18.0.0
Target: x86_64-unknown-linux-gnu
"-cc1"' >&2 ;;
  *"program.ll "*) echo 'bad LLVM input' >&2; exit 1 ;;
  *) case "$*" in *"data.ll "*) sleep 0.25 ;; esac
     for arg do last="$arg"; done; printf 'object' > "$last" ;;
esac
`,
        { mode: 0o755 },
      );
      const result = buildCommand(await command(), file, { compiler, objects });
      await expect(result).rejects.toBeInstanceOf(NativeBuildError);
      await expect(result).rejects.toThrow("bad LLVM input");
      if (availableParallelism() >= 3) expect(writes).toContain("data.ll");
      expect(readFileSync(file, "utf8")).toBe("previous");
      expect(readdirSync(folder).sort()).toEqual(["driver", "program"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  60_000,
);

it.skipIf(process.platform === "win32" || availableParallelism() < 2)(
  "uses a driver query only for the matching compiler and CPU",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-query-"));
    const driver = join(folder, "driver"),
      other = join(folder, "other");
    const calls = (file: string) =>
      readFileSync(file + ".log", "utf8")
        .trim()
        .split("\n");
    try {
      for (const file of [driver, other])
        writeFileSync(
          file,
          `#!/bin/sh
echo "$*" >> "$0.log"
echo 'clang version 18.0.0
Target: x86_64-unknown-linux-gnu
"-cc1"' >&2
`,
          { mode: 0o755 },
        );
      const answer = await inspectDriver("native", driver);
      expect(answer).toBeDefined();
      expect(nativeToolchain(driver, "native", true, answer).system).toBe("x86_64-unknown-linux-gnu");
      expect(calls(driver)).toHaveLength(1);
      nativeToolchain(driver, "generic", true, answer);
      expect(calls(driver)).toHaveLength(2);
      expect(calls(driver)[1]).toContain("=generic");
      nativeToolchain(other, "native", true, answer);
      expect(calls(other)).toHaveLength(1);
      await inspectDriver("native", driver);
      expect(calls(driver)).toHaveLength(3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
