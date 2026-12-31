// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { baseBlob } from "../scripts/lib/change-scope.mjs";

it("reads the complete base of a large generated file and rejects only growth", () => {
  const cwd = mkdtempSync(join(tmpdir(), "base-blob-"));
  try {
    // Hooks export Git variables pointing to the outer repository.
    for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const path = "src/generated.ts";
    const original = ("// " + "x".repeat(700) + "\n").repeat(1501);
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, path), original);
    git("init", "-q");
    git("add", path);
    const base = git("write-tree");
    expect(baseBlob(cwd, base, "src/absent.ts")).toBeUndefined();
    expect(baseBlob(cwd, base, path) === original).toBe(true);

    mkdirSync(join(cwd, "scripts/lib"), { recursive: true });
    for (const file of ["scripts/check-loc-budget.mjs", "scripts/lib/change-scope.mjs"]) {
      copyFileSync(join(import.meta.dirname, "..", file), join(cwd, file));
    }
    const gate = (text: string) => {
      writeFileSync(join(cwd, path), text);
      return spawnSync(process.execPath, ["scripts/check-loc-budget.mjs"], {
        cwd,
        env: { ...process.env, LOC_GATE_BASE: base },
        encoding: "utf8",
      });
    };
    const edited = original.replace("x", "y");
    const sameSize = gate(edited);
    expect(sameSize.status, sameSize.stderr).toBe(0);
    expect(sameSize.stdout).toContain("1 changed src file(s)");
    const grown = gate(edited + "export {};\n");
    expect(grown.status).toBe(1);
    expect(grown.stderr).toContain("src/generated.ts: 1502 > 1501 (+1)");
  } finally {
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});
