// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

it("rebuilds changed imports across saves, failed builds and changes of directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2-watch-"));
  const entry = join(dir, "entry.ts");
  const dependency = join(dir, "dep.ts");
  const program = (path: string) =>
    `import {answer} from './${path}'; export function value(): number { return answer; }`;
  const source = (n: number) => `export const answer = ${n};`;
  const binary = () => readFileSync(join(dir, "entry.wasm"));
  const value = () => {
    const module = new WebAssembly.Module(binary());
    const instance = new WebAssembly.Instance(module);
    return (instance.exports.value as () => number)();
  };

  writeFileSync(entry, program("dep"));
  writeFileSync(dependency, source(7));
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      entry,
      "--standalone",
      "--watch",
      "-O0",
      "--cache-dir",
      join(dir, "cache"),
      "-o",
      dir,
    ],
    { timeout: 110_000 },
  );
  child.stdout.resume();
  const messages = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  async function expectBuild(status = "complete") {
    const log: string[] = [];
    for (;;) {
      const line = await messages.next();
      if (line.done) throw new Error(`watch process exited: ${log.join("\n")}`);
      log.push(line.value);
      if (!line.value.startsWith("watch:")) continue;
      expect(line.value, log.join("\n")).toBe(`watch: build ${status}`);
      return;
    }
  }

  try {
    await expectBuild();
    expect(value()).toBe(7);
    const original = binary();
    writeFileSync(join(dir, "saved"), source(9));
    renameSync(join(dir, "saved"), dependency);
    await expectBuild();
    expect(value()).toBe(9);
    writeFileSync(entry, program("nested/other"));
    await expectBuild("failed");
    expect(value()).toBe(9);
    mkdirSync(join(dir, "nested"));
    const other = join(dir, "nested", "other.ts");
    writeFileSync(other, source(11));
    await expectBuild();
    expect(value()).toBe(11);
    writeFileSync(other, source(12));
    await expectBuild();
    expect(value()).toBe(12);
    writeFileSync(dependency, source(7));
    writeFileSync(entry, program("dep"));
    await expectBuild();
    expect(binary()).toEqual(original);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
