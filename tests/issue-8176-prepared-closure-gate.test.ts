// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8176 — the Prepared-path closure gate (`scripts/check-prepared-closure.mjs`) fires on a synthetic `src/` tree:
 * a value import that reaches `src/codegen/` or `src/legacy/` fails and names the chain, a type-only import does not, and the Linear
 * backend is reachable only through its listed modules. Every import that enters codegen is reported, a dynamic one too. The last row runs the gate on the real tree.
 */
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
  it("passes a closure without legacy codegen, type-only imports included", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { lower } from "../ir/lower.js";\nexport const run = lower;\n`,
      "ir/lower.ts": `import type { Context } from "../codegen/context.js";\nexport const lower = (c?: Context) => c;\n`,
      "codegen/context.ts": `export interface Context {}\n`,
    });
    expect(output).toContain("OK — 2 modules");
    expect(status).toBe(0);
  });

  it("fails a value import into src/codegen and names the import chain once", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { lower } from "../ir/lower.js";\nexport const run = lower;\n`,
      "ir/lower.ts": `export { NAME as lower } from "../codegen/names.js";\n`,
      "codegen/names.ts": `import { deep } from "./deep.js";\nexport const NAME = deep;\n`,
      "codegen/deep.ts": `export const deep = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("loads 2 legacy module(s) through 1 import(s)");
    expect(output).toContain("compiler/driver.ts\n    -> ir/lower.ts\n    -> codegen/names.ts");
    expect(output).not.toContain("-> codegen/deep.ts");
  });

  it("reports every import that enters codegen, dynamic ones included", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import "../ir/a.js";\nexport const run = () => import("../ir/b.js");\n`,
      "ir/a.ts": `import { shared } from "../codegen/shared.js";\nexport const a = shared;\n`,
      "ir/b.ts": `import { shared } from "../codegen/shared.js";\nexport const b = () => import("../codegen/late.js");\n`,
      "codegen/shared.ts": `export const shared = 1;\n`,
      "codegen/late.ts": `export const late = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("loads 2 legacy module(s) through 3 import(s)");
    expect(output).toContain("-> ir/a.ts\n    -> codegen/shared.ts");
    expect(output).toContain("-> ir/b.ts\n    -> codegen/shared.ts");
    expect(output).toContain("-> ir/b.ts\n    -> codegen/late.ts");
  });

  it("admits the Linear backend only through its listed modules", () => {
    const tree = (module: string) => ({
      "compiler/driver.ts": `import { abi } from "../codegen-linear/${module}.js";\nexport const run = abi;\n`,
      [`codegen-linear/${module}.ts`]: `export const abi = 1;\n`,
    });
    expect(gate(tree("c-abi")).status).toBe(0);
    const refused = gate(tree("runtime"));
    expect(refused.status).toBe(1);
    expect(refused.output).toContain("-> codegen-linear/runtime.ts");
  });

  it("fails a value import into the legacy bridge", () => {
    const { status, output } = gate({
      "compiler/driver.ts": `import { plan } from "../legacy/ir-bridge/integration.js";\nexport const run = plan;\n`,
      "legacy/ir-bridge/integration.ts": `export const plan = 1;\n`,
    });
    expect(status).toBe(1);
    expect(output).toContain("compiler/driver.ts\n    -> legacy/ir-bridge/integration.ts");
  });

  it("holds on the real tree", () => {
    const { status, output } = gate();
    expect(output).toContain("none under src/codegen/ or src/legacy/");
    expect(status).toBe(0);
  });
});
