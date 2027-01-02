// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11081: a file that imports its own package by name gets that package, as in Node (PACKAGE_SELF_RESOLVE). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { ModuleResolver } from "../src/index.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11081-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const manifest = (name: string, exports?: unknown) =>
  JSON.stringify({ name, version: "1.0.0", main: "index.js", exports });
const FILES: Record<string, string> = {
  "package.json": manifest("app", "./index.js"),
  "index.js": "",
  "node_modules/app/package.json": manifest("app", "./index.js"),
  "node_modules/app/index.js": "",
  // `node_modules` has other copies, which a dependency brought.
  "node_modules/self/package.json": manifest("self", { ".": "./index.js", "./part": "./index.js" }),
  "node_modules/self/index.js": "",
  "node_modules/plain/package.json": manifest("plain", "./index.js"),
  "node_modules/plain/index.js": "",
  "node_modules/other/package.json": manifest("other", "./index.js"),
  "node_modules/other/index.js": "",
  "packages/self/package.json": manifest("self", { ".": "./index.js", "./part": "./lib/part.js" }),
  "packages/self/index.js": "",
  "packages/self/lib/part.js": "",
  "packages/plain/package.json": manifest("plain"),
  "packages/plain/index.js": "",
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it.each([
  [".", "app", "index.js"],
  // A folder in `node_modules` without a manifest is not part of the program around it.
  ["node_modules/nameless", "app", "node_modules/app/index.js"],
  ["packages/self", "self", "packages/self/index.js"],
  ["packages/self", "self/part", "packages/self/lib/part.js"],
  ["packages/self", "other", "node_modules/other/index.js"],
  // Without `exports` a package does not know its own name.
  ["packages/plain", "plain", "node_modules/plain/index.js"],
])("in %s, %s is %s", (own, specifier, expected) => {
  const importer = join(root, own, "lib/test.js");
  const resolver = new ModuleResolver(root, { target: "standalone", platform: "node", allowJs: true });
  expect(createRequire(importer).resolve(specifier)).toBe(join(root, expected));
  expect(resolver.resolve(specifier, importer, "esm-import")).toBe(join(root, expected));
});
