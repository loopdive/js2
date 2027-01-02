// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11042: CommonJS files that require a path made from their own folder. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const root = mkdtempSync(join(tmpdir(), "js2-11042-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  "utils.js": `module.exports = "outside";`,
  "project/utils.js": `module.exports = "inside";`,
  "project/package.json": `{ "main": "./lib/index.js" }`,
  "project/lib/index.js": `exports.name = "main"; exports.loads = (exports.loads ?? 0) + 1;`,
  "project/lib/part.js": `module.exports = "part";`,
  "project/lib/data.json": `{ "value": 7 }`,
  "project/test/all.js": `const path = require("path"), { join } = path;
    const main = require(join(__dirname, "/../"));
    exports.outside = () => require(join(__dirname, "../../utils"));
    exports.result = () => [
      require(join(__dirname, "../utils")),
      main.name, main === require("../lib/index.js"), main.loads,
      require(\`\${__dirname}/../lib/part\`),
      require(path.resolve(__dirname, "..", "lib", "data.json")).value,
      ((join) => require(join(__dirname, "../lib/part")) === main)(() => "../lib/index.js"),
    ].join();`,
  "project/main.ts": `import { result as all } from "./test/all.js"; import value from "dep";
    export const result = () => all() + value;`,
  "project/node_modules/dep/index.js": `module.exports = require(require("path").join(__dirname, "inner"));`,
  "project/node_modules/dep/inner.js": `module.exports = "of a dependency";`,
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it("loads the module that the path names", { timeout: 240_000 }, async () => {
  const entry = join(root, "project/main.ts");
  const options = { allowJs: true, ir: true, target: "standalone", platform: "node", skipSemanticDiagnostics: true };
  const compiled = await compileProject(entry, { ...options, privateFs: {} } as Parameters<typeof compileProject>[1]);
  expect(compiled.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(compiled.binary as BufferSource, {});
  const { result } = wrapCompiledExports(compiled, instance) as { result: () => string };
  const script = `import(${JSON.stringify(pathToFileURL(entry).href)}).then((m) => process.stdout.write(m.result()))`;
  expect(result()).toBe(execFileSync(process.execPath, ["--no-warnings", "-e", script], { encoding: "utf8" }));
});
