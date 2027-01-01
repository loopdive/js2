// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { baseBlob } from "../scripts/lib/change-scope.mjs";
import { stageLineGate } from "./helpers/staged-line-gate.js";

it("reads the complete base of a large generated file and rejects only growth", () => {
  const repo = stageLineGate();
  try {
    // Hooks export Git variables pointing to the outer repository.
    for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
    const path = "src/generated.ts";
    const original = ("// " + "x".repeat(700) + "\n").repeat(1501);
    repo.write(path, original);
    const base = repo.baseOf(path);
    expect(baseBlob(repo.cwd, base, "src/absent.ts")).toBeUndefined();
    expect(baseBlob(repo.cwd, base, path) === original).toBe(true);

    const gate = (text: string) => {
      repo.write(path, text);
      return repo.gate(base);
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
    repo.dispose();
  }
});
