// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { runAsExecutable } from "./dogfood/own-tests/run.mjs";
import {
  initializeStandaloneProgram,
  instantiateStandaloneResult,
  runStandaloneUpstreamTests,
  standaloneHarnessExports,
} from "./dogfood/upstream-standalone-lane.mjs";

const root = mkdtempSync(join(tmpdir(), "own-tests-targets-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TESTS = `
const names = ["passes", "fails", "waits", "never settles", "throws in a timer", "recurses without end", "runs after that \\u2603"];
const errors: string[] = [];
function deep(n: number): number { return n < 0 ? 0 : deep(n + 1) + 1; }
function run(index: number): any {
  if (index === 1) { errors[1] = "1 is not 2"; return 0; }
  if (index === 2) return new Promise((resolve) => setTimeout(() => resolve(1), 30_000));
  if (index === 3) return new Promise(() => {});
  if (index === 4) return new Promise(() => setTimeout(() => { throw new Error("late"); }, 5));
  if (index === 5) return deep(index) > 0 ? 0 : 1;
  return 1;
}
`;
const BOUNDARY = standaloneHarnessExports({
  count: "names.length",
  run: "run(index)",
  name: "names[index]",
  error: "errors[index]",
});

describe("the npm packages' own tests on linear memory and as an executable", () => {
  it("gives the same results for a module and for an executable made of it", { timeout: 120_000 }, async () => {
    const entry = join(root, "entry.ts");
    writeFileSync(entry, TESTS + BOUNDARY);
    const options = { target: "linear", ir: true, hostBridge: "off", deferTopLevelInit: true } as const;
    const result = await compileProject(entry, options);
    expect(result.errors).toEqual([]);
    const binary = join(root, "linear.wasm");
    writeFileSync(binary, result.binary);

    const program = await instantiateStandaloneResult(result);
    await initializeStandaloneProgram(program);
    const module = await runStandaloneUpstreamTests(program);
    const executable = await runAsExecutable(binary);

    const names = [
      "passes",
      "fails",
      "waits",
      "never settles",
      "throws in a timer",
      "recurses without end",
      "runs after that \u2603",
    ];
    for (const run of [module, executable]) {
      expect(run.fatal).toBeUndefined();
      expect(run.count).toBe(names.length);
      expect(run.names).toEqual(names);
      expect(run.statuses).toEqual([true, false, true, false, false, false, true]);
      expect(run.errors[1]).toBe("1 is not 2");
    }
    expect(executable.errors[4]).toContain("uncaught exception");
  });
});
