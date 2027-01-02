// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { stageLineGate } from "./helpers/staged-line-gate.js";

const limits = "scripts/weekly-layer-limits.json";
const caps = (middle = 5) => JSON.stringify({ middle, "built-ins": 8, output: 9 });
const lines = (n: number) => "fn();\n".repeat(n);
const issue = "plan/issues/1-grant.md";
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.pop()?.());

function example() {
  const repo = stageLineGate();
  cleanup.push(repo.dispose);
  repo.write(limits, caps());
  repo.write("src/ir/a.ts", lines(2));
  repo.write("src/ir/b.ts", lines(2));
  repo.write("src/runtime/c.ts", lines(12));
  repo.write("src/frontend/large.ts", lines(510));
  const base = repo.baseOf("src", limits);
  repo.write(
    issue,
    `---
id: 1
layer-budget-allow-middle:
  count: 100
  reason: "temporary growth"
layer-budget-allow-output:
  count: 100
  reason: "temporary growth"
loc-budget-allow:
  - src/frontend/new.ts
  - src/frontend/large.ts
---
`,
  );
  return { cwd: repo.cwd, write: repo.write, run: () => repo.gate(base) };
}

it("counts unchanged sources too and permits a grant up to the weekly cap", () => {
  const { write, run } = example();
  write("src/ir/a.ts", lines(3));
  expect(run().status).toBe(0);
  write("src/ir/a.ts", lines(4));
  const over = run();
  expect(over.status).toBe(1);
  expect(over.stderr).toContain("middle: 6 > 5 weekly code lines");
});

it("allows partial repayment but blocks further growth above an inherited limit", () => {
  const { write, run } = example();
  write("src/runtime/c.ts", lines(11));
  expect(run().status).toBe(0);
  write("src/runtime/c.ts", lines(13));
  expect(run().stderr).toContain("output: 13 > 9 weekly code lines");
});

it("only accepts complete, non-increasing weekly limits even on a policy-only change", () => {
  const { write, run } = example();
  write(limits, caps(4));
  expect(run().status).toBe(0);
  write(limits, caps(6));
  expect(run().stderr).toContain("Cannot raise weekly limit for middle");
  write(limits, "{}");
  expect(run().stderr).toContain("invalid weekly limit for middle");
});

it("counts a final line without a newline and rejects grants for new and existing oversized files", () => {
  const { write, run } = example();
  write("src/frontend/new.ts", lines(500));
  write("src/frontend/large.ts", lines(509));
  expect(run().status).toBe(0);
  write("src/frontend/new.ts", lines(500) + "fn();");
  write("src/frontend/large.ts", lines(511));
  const over = run();
  expect(over.status).toBe(1);
  expect(over.stderr).toContain("src/frontend/new.ts: 501");
  expect(over.stderr).toContain("src/frontend/large.ts: 511 > 510");
});

it("matches each unchanged move once and still charges the destination layer", () => {
  const { cwd, write, run } = example();
  rmSync(join(cwd, "src/frontend/large.ts"));
  write("src/frontend/group/moved.ts", lines(510));
  expect(run().status).toBe(0);
  write("src/frontend/group/second.ts", lines(510));
  expect(run().stderr).toContain("src/frontend/group/second.ts: 510");
  rmSync(join(cwd, "src/frontend/group/second.ts"));
  rmSync(join(cwd, "src/frontend/group/moved.ts"));
  write("src/ir/moved.ts", lines(510));
  expect(run().stderr).toContain("middle: 514 > 5");
});

it("transfers function ceilings on an exact move, then rejects growth even with a grant", () => {
  const repo = stageLineGate();
  cleanup.push(repo.dispose);
  const old = "src/a.ts";
  const moved = "src/group/b.ts";
  const fn = "function f() {\n" + lines(88) + "}\n";
  const snapshot = "scripts/func-budget-baseline.json";
  const script = "scripts/check-func-budget.mjs";
  repo.write(old, fn);
  repo.write(snapshot, JSON.stringify({ threshold: 80, functions: { "src/a.ts::f": 90 } }));
  const base = repo.baseOf("src", snapshot);
  rmSync(join(repo.cwd, old));
  repo.write(moved, fn);
  const bank = repo.gate(base, [script, "--update-on-decrease"]);
  expect(bank.status, bank.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(repo.cwd, snapshot), "utf8")).functions).toEqual({ "src/group/b.ts::f": 90 });
  const next = repo.baseOf("src", snapshot);
  repo.write(issue, "---\nfunc-budget-allow:\n  - src/group/b.ts::f\n---\n");
  repo.write(moved, fn.replace("}", "fn();\n}"));
  expect(repo.gate(next, [script]).stderr).toContain("src/group/b.ts::f: 91 > 90");
});
