// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4552) `check-ir-dialect.mjs` promises that no file of `src/` but the canonical node module imports the dialect, so it
 * scans all of `src/`, not `src/ir/` alone. `issue-3518-core-nodes-dialect.test.ts` has the rules within `src/ir/`.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");

const runGate = (...args: string[]) =>
  spawnSync(process.execPath, [join(REPO_ROOT, "scripts/check-ir-dialect.mjs"), ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });

describe("#4552 the dialect gate scans all of src/", () => {
  it("reports an import from outside src/ir/", () => {
    const src = mkdtempSync(join(tmpdir(), "ir-dialect-gate-scope-"));
    try {
      for (const file of ["ir/core/nodes.ts", "ir/core/dialect/js.ts"])
        cpSync(join(REPO_ROOT, "src", file), join(src, file), { recursive: true });
      expect(runGate("--src", src).stderr).toBe("");

      mkdirSync(join(src, "wit"));
      writeFileSync(join(src, "wit/generator.ts"), 'import type { IrInstrAwait } from "../ir/core/dialect/js.js";\n');
      const { status, stderr } = runGate("--src", src);
      expect(status).toBe(1);
      expect(stderr).toContain("wit/generator.ts:1");
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });

  it("finds no such import in this repository", () => {
    const { status, stdout, stderr } = runGate();
    expect(status, stderr).toBe(0);
    expect(stdout).toContain("no other file under src/ imports the dialect");
  });
});
