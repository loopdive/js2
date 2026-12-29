// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { buildNpmCompatPerfDriver, getNpmCompatPerfSpec } from "./dogfood/npm-compat-perf-specs.mjs";
import { packageEntryCompileOptions } from "./dogfood/package-entry-harness.mjs";

it.each([
  ["postcss", "p.parse(s).nodes.length"],
  ["typescript", "transpileModule(input,"],
])("links the private modules used by %s at startup in both performance lanes", async (name, operation) => {
  const spec = getNpmCompatPerfSpec(name);
  expect(Object.isFrozen(spec)).toBe(true);
  expect(spec).toMatchObject({ privateFs: true, platform: "node" });
  expect(packageEntryCompileOptions(name)).toMatchObject({ privateFs: true, platform: "node" });
  const root = mkdtempSync(join(tmpdir(), "npm-private-start-"));
  try {
    writeFileSync(
      join(root, "loader.cjs"),
      'const fs = require("fs"), path = require("path"); module.exports = fs.existsSync(path.resolve(__filename));',
    );
    for (const lane of ["standalone-static", "standalone-dynamic"]) {
      const driver = buildNpmCompatPerfDriver(spec, "./loader.cjs", lane);
      expect(driver).toContain(operation);
      const graph = await resolvedDriverProgram(root, lane, driver, spec);
      expect(graph.privateFs).toBe(true);
      expect(graph.guestFiles?.["./loader.cjs"]).toBe("/loader.cjs");
      expect(graph.projectResolutions["./loader.cjs"]).toMatchObject({
        fs: moduleFile("fs"),
        path: moduleFile("path"),
      });
      expect(graph.files[moduleFile("fs")]).toBeDefined();
      expect(graph.files["./loader.cjs"]).toContain('"/loader.cjs"');
      expect(graph.files["./loader.cjs"]).not.toContain(root);
    }
    const ordinary = getNpmCompatPerfSpec("commander");
    const plain = await resolvedDriverProgram(
      root,
      "standalone-dynamic",
      buildNpmCompatPerfDriver(ordinary, "./loader.cjs", "standalone-dynamic"),
      ordinary,
    );
    expect(plain.files[moduleFile("fs")]).toBeUndefined();
    expect(plain.guestFiles).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
