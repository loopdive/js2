// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// Run the actual parent and declaration child. A successful JavaScript bundle alone cannot pass.
it("rejects a declaration error and publishes the corrected type", () => {
  const root = resolve(import.meta.dirname, "..");
  const cwd = mkdtempSync(join(tmpdir(), "js2-declarations-"));
  const build = () =>
    spawnSync(
      process.execPath,
      [join(root, "node_modules/vite/bin/vite.js"), "build", "--config", join(root, "vite.config.lib.ts")],
      { cwd, encoding: "utf8" },
    );
  try {
    mkdirSync(join(cwd, "src/test262"), { recursive: true });
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ include: ["src"], compilerOptions: { strict: true } }));
    for (const name of ["cli", "runtime", "optimize", "threads", "part-worker", "test262/worker-compiler"]) {
      writeFileSync(join(cwd, "src", `${name}.ts`), "export {};");
    }
    const entry = join(cwd, "src/index.ts");
    writeFileSync(entry, 'export const answer: number = "wrong";');
    const invalid = build();
    expect(invalid.status).toBe(1);
    expect(invalid.stdout + invalid.stderr).toContain("TS2322");
    expect(invalid.stdout + invalid.stderr).toContain("Library declarations failed");
    writeFileSync(entry, "export const answer: number = 42;");
    const valid = build();
    expect(valid.status, valid.stdout + valid.stderr).toBe(0);
    expect(readFileSync(join(cwd, "dist/index.d.ts"), "utf8")).toContain("answer: number");
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);
