// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11059) `createRequire(import.meta.url).resolve("x")` names a file as the `require.resolve` of a CommonJS file does. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveProject } from "../src/project-resolution.js";

let root: string | undefined;
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

/** The text that the program has for an ES module `main.mjs` of a package, and all its files. */
function linked(text: string, privateFs = true) {
  root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11059-")));
  const files = {
    "dist/index.js": 'throw new Error("never-evaluated");',
    "main.mjs": `import { createRequire } from "node:module";\n${text}`,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const { program, failures } = resolveProject(join(root, "main.mjs"), { target: "standalone", privateFs });
  expect(failures).toEqual([]);
  expect(JSON.stringify(program.files)).not.toContain("never-evaluated");
  return program.files[program.entry]!;
}

const made = "const load = createRequire(import.meta.url);\n";

it.each([
  ["a constant", `${made}export const main = load.resolve("./dist");`],
  ["the call itself", 'export const main = createRequire(import.meta.url).resolve("./dist");'],
])("resolve of %s answers with the program's name of the file", (_, text) => {
  const body = linked(text);
  expect(body).toContain('export const main = "/dist/index.js";');
  expect(body).not.toContain("require.resolve");
});

it.each([
  ["without private files", `${made}export const main = load.resolve("./dist");`, false],
  ["of a computed name", `${made}export const main = (name) => load.resolve(name);`, true],
  [
    "where the program replaces the method",
    `${made}load.resolve = String;\nexport const main = load.resolve("./dist");`,
    true,
  ],
  ["of a file that is missing", 'export const main = createRequire(import.meta.url).resolve("./none.js");', true],
])("resolve %s stays unsupported", (_, text, privateFs) => {
  const body = linked(text, privateFs);
  expect(body).toContain("__cjs_unsupported_require_resolve");
  expect(body).not.toContain('"/dist/index.js"');
});
