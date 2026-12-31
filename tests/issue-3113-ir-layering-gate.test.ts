// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3113, #10345 — IR rejects upper layers and new dependencies on concrete backends. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../scripts/check-ir-layering.mjs");

/** What the gate says of a source tree with the module `ir/core/a.ts`, or of this repository's. */
function gate(module?: string, before?: string): { status: number | null; output: string } {
  const root = mkdtempSync(join(tmpdir(), "ir-layering-gate-"));
  const src = join(root, "src");
  const files = {
    "ir/core/a.ts": module ?? "",
    "ir/core/b.ts": "export const b = 1;",
    "shared/c.ts": "export const c = 1;",
    "ir/backend/contracts.ts": "export type Contract = number;",
    "backend/wasmgc/store.ts": "export const store = 1;",
    "backend/wasmgc/read.ts": "export const read = 1;",
    "compiler/d.ts": "export const d = 1;",
    "index.ts": "export const e = 1;",
  };
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(src, name)), { recursive: true });
      writeFileSync(join(src, name), text);
    }
    const args = module === undefined ? [] : ["--src", src];
    if (before !== undefined) {
      const base = join(root, "base", "src");
      mkdirSync(join(base, "ir/core"), { recursive: true });
      writeFileSync(join(base, "ir/core/a.ts"), before);
      args.push("--base-src", base);
    }
    const run = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
    return { status: run.status, output: run.stdout + run.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("#3113 what src/ir may import", () => {
  it("lets it import itself and what is shared", () => {
    const { status, output } = gate(
      `import { b } from "./b.js"; import { c } from "../../shared/c.js";
       export type { Contract } from "../backend/contracts.js"; export { b, c };`,
    );
    expect(output).toContain("OK — 3 modules");
    expect(status).toBe(0);
  });

  it.each([
    [
      "a compile driver",
      `import { d } from "../../compiler/d.js"; export { d };`,
      "src/ir/core/a.ts -> src/compiler/d.ts",
    ],
    ["the front door", `export { e } from "../../index.js";`, "src/ir/core/a.ts -> src/index.ts"],
    [
      "a path back into src",
      `export { d } from "../../../src/compiler/d.js";`,
      "src/ir/core/a.ts -> src/compiler/d.ts",
    ],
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

describe("#10345 direct backend dependencies", () => {
  const load = 'import { store } from "../../backend/wasmgc/store.js";';
  const type = 'import type { store as StoreType } from "../../backend/wasmgc/store.js";';

  it.each([
    load,
    type,
    load.replace("../../", "../../../src/"),
    type.replace("../../", "../../../src/"),
    'export { type store } from "../../backend/wasmgc/store.js";',
    'export * from "../../backend/wasmgc/store.js";',
    'import "../../backend/wasmgc/store.js";',
    'const store = require("../../backend/wasmgc/store.js");',
    'const store = import("../../backend/wasmgc/store.js");',
    'type T = typeof import("../../backend/wasmgc/store.js");',
  ])("rejects a new dependency via %s", (source) => {
    const result = gate(source, "");
    expect(result.output).toContain("src/ir/core/a.ts -> src/backend/wasmgc/store.ts");
    expect(result.status).toBe(1);
  });

  it("compares file pairs even if the total stays constant", () => {
    const swapped = gate('import { read } from "../../backend/wasmgc/read.js";', load);
    expect(swapped.status).toBe(1);
    expect(swapped.output).toContain("src/backend/wasmgc/read.ts");
    expect(gate(load, load).status).toBe(0);
    expect(gate(load, load.replace("../../", "../../../src/")).status).toBe(0);
    expect(gate('export { b } from "./b.js";', load).status).toBe(0);
  });

  it("keeps the higher-layer ban absolute even for existing edges", () => {
    const upper = 'export { d } from "../../compiler/d.js";';
    expect(gate(upper, upper).status).toBe(1);
  });

  it("fails closed when the destination cannot be determined", () => {
    const result = gate("export function load(name: string) { return import(name); }", "");
    expect(result.status).toBe(1);
    expect(result.output).toContain("cannot determine the destination");
  });

  it("allows value dependencies to become type-only but refuses new loads in either import order", () => {
    expect(gate(type, load).status).toBe(0);
    expect(gate(type, type).status).toBe(0);
    for (const source of [load, type + load, load + type]) expect(gate(source, type).status).toBe(1);
  });
});
