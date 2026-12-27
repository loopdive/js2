// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { compileProject } from "../../src/index.js";
import { buildCompiledImports } from "../../src/runtime.js";

it("binds the declared embedder clock when the npm probe instantiates a project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workload-clock-"));
  try {
    const entry = join(dir, "clock.mjs");
    writeFileSync(entry, "export function runCase() { return Date.now(); }");
    const options = { target: "standalone", allowJs: true, skipSemanticDiagnostics: true } as const;
    const result = await compileProject(entry, options);
    expect(result.success).toBe(true);
    expect(result.capabilityRequirements).toMatchObject([{ id: "clock", selectedProviders: ["embedder"] }]);
    expect(() => buildCompiledImports(result)).toThrow(/requires deps\.dateNow/);

    const probe = fileURLToPath(new URL("../helpers/compile-project-run-probe.mjs", import.meta.url));
    const start = Date.now();
    const output = execFileSync(process.execPath, ["--import", "tsx", probe, entry, JSON.stringify(options)], {
      encoding: "utf8",
      timeout: 45_000,
    });
    const end = Date.now();
    const report = JSON.parse(output.split("__JS2_COMPILE_PROJECT_RUN_PROBE__").at(-1)!);
    expect(report).toMatchObject({ success: true, valid: true, runtime: { ran: true, error: null } });
    expect(report.runtime.value).toBeGreaterThanOrEqual(start);
    expect(report.runtime.value).toBeLessThanOrEqual(end);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
