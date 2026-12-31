// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10756: clang optimizes a native program, so wasm-opt runs before it only where the user prefers a fast or a
// small program to a short build.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
let folder: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "js2-10756-"));
  writeFileSync(join(folder, "app.js"), "let sum = 0; for (let i = 0; i < 10; i++) sum += i; console.log(sum);");
  // js2 takes the first wasm-opt on PATH. This one only leaves a trace; js2 goes on without its result.
  writeFileSync(join(folder, "wasm-opt"), '#!/bin/sh\ntouch "$TRACE"\nexit 1\n');
  chmodSync(join(folder, "wasm-opt"), 0o755);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Builds the program with `flags`, runs it if it is a native one, and answers whether js2 asked for wasm-opt. */
async function usesWasmOpt(name: string, ...flags: string[]): Promise<boolean> {
  const out = join(folder, name);
  const trace = `${out}.trace`;
  const env = { ...process.env, PATH: folder + delimiter + process.env.PATH, TRACE: trace };
  const cli = ["--import", "tsx", resolve("src/cli.ts"), join(folder, "app.js"), "-o", out, ...flags];
  await run(process.execPath, cli, { env });
  if (!flags.includes("--target")) expect((await run(join(out, "app"))).stdout).toBe("45\n");
  return existsSync(trace);
}

describe.skipIf(process.platform === "win32")("#10756 wasm-opt in a native build", { timeout: 240_000 }, () => {
  it.each([
    ["default", false, []],
    ["fast", true, ["--prefer", "fast"]],
    ["level", true, ["-O2"]],
    ["compact", true, ["--prefer", "compact"]],
    ["module", true, ["--target", "wasi"]],
  ])("%s: %s", async (name, expected, flags) => {
    expect(await usesWasmOpt(name, ...flags)).toBe(expected);
  });
});
