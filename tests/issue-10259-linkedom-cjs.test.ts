// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { commonjsBindings, withCommonjsPackage } from "./dogfood/linkedom-commonjs.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";

const classes = {
  file: "test/html/classes.js",
  source: "const {MIME} = require('../../cjs/shared/symbols.js');\nconst {voidElements} = document[MIME];",
};
const documentTest = {
  file: "test/html/document.js",
  source:
    "const {DocumentFragment} = require('../../cjs/interface/document-fragment.js');\nassert((new DocumentFragment).baseURI, null);",
};

it("imports both private bindings and the CommonJS entry from the same package", () => {
  const { root } = setupNpmCompatCatalogPackage("linkedom");
  const { imports, units } = commonjsBindings([classes, documentTest]);
  expect(imports.split("\n")).toEqual([
    'import linkedom from "./package/cjs/index.js";',
    'import { MIME } from "./package/cjs/shared/symbols.js";',
    'import { DocumentFragment } from "./package/cjs/interface/document-fragment.js";',
  ]);
  for (const [, path] of imports.matchAll(/from "([^"]+)"/g)) expect(existsSync(join(root, path))).toBe(true);
  expect(units.map(({ required }) => required)).toEqual([68, 34]);
  expect(units.map(({ source }) => source.trim())).toEqual([
    "const {voidElements} = document[MIME];",
    "assert((new DocumentFragment).baseURI, null);",
  ]);
  expect(() => commonjsBindings([{ ...classes, source: documentTest.source }])).toThrow("Missing MIME binding");
});

it("rejects a changed dependency lock before installation or execution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2-linkedom-lock-"));
  const run = vi.fn();
  try {
    writeFileSync(join(dir, "package-lock.json"), "{}");
    await expect(withCommonjsPackage({ root: dir }, dir, run)).rejects.toThrow("lock integrity mismatch");
    expect(run).not.toHaveBeenCalled();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
