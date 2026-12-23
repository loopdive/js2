// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8180 — the experimental-isolation gate (`scripts/check-experimental-isolation.mjs`) fires on a synthetic `src/`
 * tree: an import of `src/experimental/` from outside it fails, a type-only one too; imports inside the folder and
 * from the folder into the rest of `src/` pass. The last row runs the gate on the real tree.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "..", "scripts", "check-experimental-isolation.mjs");
const root = mkdtempSync(join(tmpdir(), "experimental-isolation-gate-"));
const src = join(root, "src");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function gate(files?: Record<string, string>) {
  const args = [SCRIPT];
  if (files) {
    rmSync(src, { recursive: true, force: true });
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(src, rel)), { recursive: true });
      writeFileSync(join(src, rel), body);
    }
    args.push("--src", src);
  }
  const child = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { status: child.status, output: child.stdout + child.stderr };
}

const SIDE = {
  "experimental/side/emitter.ts": `import { core } from "../../ir/core.js";\nimport { helper } from "./helper.js";\nexport const side = core + helper;\n`,
  "experimental/side/helper.ts": `export const helper = 1;\nexport type Helper = number;\n`,
  "ir/core.ts": `export const core = 1;\n`,
};

describe("#8180 experimental-isolation gate", () => {
  it("passes imports inside the folder and from the folder into src", () => {
    const { status, output } = gate(SIDE);
    expect(output).toContain("OK");
    expect(status).toBe(0);
  });

  it("fails a value import of the folder from outside it", () => {
    const { status, output } = gate({
      ...SIDE,
      "ir/user.ts": `import { side } from "../experimental/side/emitter.js";\nexport const user = side;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("ir/user.ts -> experimental/side/emitter.js");
  });

  it("fails a type-only import as well", () => {
    const { status, output } = gate({
      ...SIDE,
      "ir/user.ts": `import type { Helper } from "../experimental/side/helper.js";\nexport const user = 1 as Helper;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("ir/user.ts -> experimental/side/helper.js (type-only)");
  });

  it("passes on the real tree", () => {
    const { status, output } = gate();
    expect(output).toContain("OK");
    expect(status).toBe(0);
  });
});
