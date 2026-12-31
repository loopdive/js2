// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileProject, validateEmittedBinary } from "../src/index.js";
// @ts-expect-error The package harness is a JavaScript test helper.
import { PACKAGE_ENTRY_COMPILE_OPTIONS } from "./dogfood/package-entry-harness.mjs";
// @ts-expect-error The standalone lane is a JavaScript test helper.
import { STANDALONE_COMPILE_OVERRIDES } from "./dogfood/upstream-standalone-lane.mjs";

const previous = { allowJs: true, skipSemanticDiagnostics: true, ...STANDALONE_COMPILE_OVERRIDES };

async function compare(source: string, name = "index.js") {
  const dir = mkdtempSync(join(tmpdir(), "js2-npm-entry-"));
  try {
    const file = join(dir, name);
    writeFileSync(file, source);
    const reference = await compileProject(file, previous);
    const binary = await compileProject(file, PACKAGE_ENTRY_COMPILE_OPTIONS);
    expect(binary.success).toBe(reference.success);
    expect(binary.errors).toEqual(reference.errors);
    return { reference, binary };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("keeps the validated module and diagnostics while omitting both unused outputs", async () => {
  expect(PACKAGE_ENTRY_COMPILE_OPTIONS).toEqual({ ...previous, emitWat: false, performanceReport: false });
  const { reference, binary } = await compare(
    "export const entry = [1, 2, 3]; if (entry.length !== 3) throw new Error('entry');",
  );
  expect(reference.success).toBe(true);
  expect(reference.wat.length).toBeGreaterThan(0);
  expect(reference.performanceReport).toBeDefined();
  expect(reference.binary.byteLength).toBeGreaterThan(8);
  expect(Buffer.from(binary.binary).equals(Buffer.from(reference.binary))).toBe(true);
  expect(validateEmittedBinary(binary.binary).valid).toBe(true);
  expect(binary.wat).toBe("");
  expect(binary.performanceReport).toBeUndefined();
});

it("retains the location of a source syntax failure", async () => {
  const { binary } = await compare("export const a = 1;\nexport const b: number = ;", "index.ts");
  expect(binary.success).toBe(false);
  expect(binary.errors).toContainEqual(expect.objectContaining({ severity: "error", line: 2 }));
});
