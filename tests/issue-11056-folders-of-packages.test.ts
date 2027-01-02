// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { resolveProject } from "../src/project-resolution.js";

const root = mkdtempSync(join(tmpdir(), "js2-11056-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const files = {
  "node_modules/cases/package.json": '{ "name": "cases", "main": "lib/index.js" }',
  "node_modules/cases/lib/index.js": `const { readdirSync } = require("fs"), { join } = require("path");
const folder = join(__dirname, "unlisted");
exports.text = () => readdirSync(join(__dirname, "../cases"));
exports.outside = () => readdirSync(join(__dirname, "../../other"));
exports.all = () => readdirSync(join(__dirname, "../../.."));
exports.hidden = () => readdirSync(join(__dirname, "../.git"));
exports.missing = () => readdirSync(join(__dirname, "missing"));`,
  "node_modules/cases/cases/a.css": "a {}",
  "node_modules/cases/cases/b.json": "[1]",
  "node_modules/cases/cases/deep/c.txt": "c",
  "node_modules/cases/cases/.env": "hidden",
  "node_modules/cases/cases/node_modules/x/x.txt": "installed",
  "node_modules/cases/lib/unlisted/u.txt": "its names are not read",
  "node_modules/cases/.git/config": "a token",
  "node_modules/other/o.txt": "another package's",
  "main.ts": 'import { text } from "cases"; text();',
};
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}
const options = { target: "standalone", platform: "node", allowJs: true, privateFs: true } as const;

it("takes the texts of a package's folder whose names its code reads", () => {
  const held = resolveProject(join(root, "main.ts"), options).options?.privateFs;
  const folder = "/node_modules/cases/cases";
  expect(held).toEqual({ [`${folder}/a.css`]: "a {}", [`${folder}/b.json`]: "[1]", [`${folder}/deep/c.txt`]: "c" });
});
