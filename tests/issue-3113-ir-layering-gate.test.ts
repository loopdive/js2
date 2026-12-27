// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#3113) `scripts/check-ir-layering.mjs`: `src/ir` imports nothing of the layers above it. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../scripts/check-ir-layering.mjs");

/** What the gate says of a source tree with the module `ir/core/a.ts`, or of this repository's. */
function gate(module?: string): { status: number | null; output: string } {
  const src = mkdtempSync(join(tmpdir(), "ir-layering-gate-"));
  const files = {
    "ir/core/a.ts": module ?? "",
    "ir/core/b.ts": "export const b = 1;",
    "shared/c.ts": "export const c = 1;",
    "compiler/d.ts": "export const d = 1;",
    "index.ts": "export const e = 1;",
  };
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(src, name)), { recursive: true });
      writeFileSync(join(src, name), text);
    }
    const run = spawnSync("node", [SCRIPT, ...(module === undefined ? [] : ["--src", src])], { encoding: "utf8" });
    return { status: run.status, output: run.stdout + run.stderr };
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
}

describe("#3113 what src/ir may import", () => {
  it("lets it import itself and what is shared", () => {
    const { status, output } = gate(
      `import { b } from "./b.js"; import { c } from "../../shared/c.js"; export { b, c };`,
    );
    expect(output).toContain("OK — 2 modules");
    expect(status).toBe(0);
  });

  it.each([
    [
      "a compile driver",
      `import { d } from "../../compiler/d.js"; export { d };`,
      "src/ir/core/a.ts -> src/compiler/d.ts",
    ],
    ["the front door", `export { e } from "../../index.js";`, "src/ir/core/a.ts -> src/index.ts"],
    ["only a type", `import type { d } from "../../compiler/d.js"; export type D = typeof d;`, "d.ts (type-only)"],
  ])("refuses %s", (_what, module, edge) => {
    const { status, output } = gate(module);
    expect(output).toContain(edge);
    expect(status).toBe(1);
  });

  it("holds for this repository", () => {
    expect(gate()).toMatchObject({ status: 0 });
  });
});
