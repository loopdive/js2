// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8176) `scripts/check-prepared-closure.mjs` on small `src/` trees: an import of a module that belongs to the users of
// the compiler (`src/interp/`, `src/run/` and others) fails and names the chain, an import of types alone does not.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "..", "scripts", "check-prepared-closure.mjs");
const root = mkdtempSync(join(tmpdir(), "prepared-closure-gate-"));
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
    args.push("--src", src, "--root", "compiler/driver.ts");
  }
  const child = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { status: child.status, output: child.stdout + child.stderr };
}

describe("#8176 Prepared-path closure gate", () => {
  it("passes a closure without src/interp, type-only imports included", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { lower } from "../ir/lower.js";\nexport const run = lower;\n`,
      "ir/lower.ts": `import type { Context } from "../interp/context.js";\nexport const lower = (c?: Context) => c;\n`,
      "interp/context.ts": `export interface Context {}\n`,
    });
    expect(output).toContain("OK — 2 modules");
    expect(status).toBe(0);
  });

  it("fails a value import into src/interp and names the import chain once", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { lower } from "../ir/lower.js";\nexport const run = lower;\n`,
      "ir/lower.ts": `export { NAME as lower } from "../interp/names.js";\n`,
      "interp/names.ts": `import { deep } from "./deep.js";\nexport const NAME = deep;\n`,
      "interp/deep.ts": `export const deep = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("loads 2 module(s) from above it through 1 import(s)");
    expect(output).toContain("compiler/driver.ts\n    -> ir/lower.ts\n    -> interp/names.ts");
    expect(output).not.toContain("-> interp/deep.ts");
  });

  it("reports every import that enters src/interp, dynamic ones included", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import "../ir/a.js";\nexport const run = () => import("../ir/b.js");\n`,
      "ir/a.ts": `import { shared } from "../interp/shared.js";\nexport const a = shared;\n`,
      "ir/b.ts": `import { shared } from "../interp/shared.js";\nexport const b = () => import("../interp/late.js");\n`,
      "interp/shared.ts": `export const shared = 1;\n`,
      "interp/late.ts": `export const late = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("loads 2 module(s) from above it through 3 import(s)");
    expect(output).toContain("-> ir/a.ts\n    -> interp/shared.ts");
    expect(output).toContain("-> ir/b.ts\n    -> interp/shared.ts");
    expect(output).toContain("-> ir/b.ts\n    -> interp/late.ts");
  });

  it("fails an import of the command line's files", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { help } from "../cli-help.js";\nexport const run = help;\n`,
      "cli-help.ts": `export const help = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("compiler/driver.ts\n    -> cli-help.ts");
  });

  it("holds on the real tree", () => {
    const { status, output } = gate();
    expect(output).toContain("none that its users own");
    expect(status).toBe(0);
  });
});
