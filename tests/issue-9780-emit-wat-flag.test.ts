// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9780 — the command line writes `<name>.wat` only with `--emit-wat`.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const CLI = join(import.meta.dirname, "../src/cli.ts");
const directory = mkdtempSync(join(tmpdir(), "issue-9780-"));
afterAll(() => rmSync(directory, { recursive: true }));

const input = join(directory, "program.js");
writeFileSync(input, `console.log([1, 2].map((n) => n + 1), JSON.stringify({ a: 1 }));`);

async function run(...flags: string[]): Promise<{ stdout: string; wat?: string; wasm?: Buffer }> {
  const out = mkdtempSync(join(directory, "out-"));
  const args = ["--import", "tsx", CLI, input, "-O0", "-q", "-o", out, ...flags];
  const { stdout } = await promisify(execFile)(process.execPath, args, { maxBuffer: 2 ** 26 });
  const [wat, wasm] = [join(out, "program.wat"), join(out, "program.wasm")];
  return {
    stdout,
    wat: existsSync(wat) ? readFileSync(wat, "utf8") : undefined,
    wasm: existsSync(wasm) ? readFileSync(wasm) : undefined,
  };
}

describe("#9780 — the text of a module only on request", { timeout: 240_000 }, () => {
  it("--emit-wat adds the file and leaves the module as it is", async () => {
    const [plain, asked] = await Promise.all([run("--standalone"), run("--emit-wat")]);
    expect(plain.wat).toBeUndefined();
    expect(asked.wat).toMatch(/^\(module/);
    expect(plain.wasm).toEqual(asked.wasm);
  });

  it("--no-wat is accepted, and --wat prints the whole text into a pipe without writing files", async () => {
    const [off, printed] = await Promise.all([run("--emit-wat", "--no-wat"), run("--wat")]);
    expect(off.wat).toBeUndefined();
    expect(off.wasm).toBeDefined();
    expect(printed.wasm).toBeUndefined();
    expect(printed.stdout.length).toBeGreaterThan(2 ** 16);
    expect(printed.stdout).toMatch(/^\(module[\s\S]*\)\s*$/);
  });
});
