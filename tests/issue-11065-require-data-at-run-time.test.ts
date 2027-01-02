// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11065: `require` and `require.resolve` of names that only run time knows, in a program that has files. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { exportsOf } from "./helpers/answers-as-node.js";
import { compileProjectApart } from "./helpers/child-compile.js";
import { ModuleResolver } from "../src/index.js";
import { resolveCjsLoaderGraph } from "../src/resolve/cjs-loader-graph.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11065-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** What only run time finds: the program gets these files with their texts. */
const DATA: Record<string, string> = {
  "/data/one.json": '{ "deep": [1, 2] }',
  "/data/mark.json": "\uFEFF[3]",
  "/data/bad.json": "{",
  "/data/pack/package.json": '{ "main": "lib" }',
  "/data/pack/lib.json": '"main of a folder"',
  "/data/marked/package.json": '\uFEFF{ "main": "./main.json" }',
  "/data/marked/main.json": "4",
  "/data/broken/package.json": "null",
  "/data/list/package.json": "[]",
  "/data/lost/package.json": '{ "main": "nowhere" }',
  "/data/folder/index.json": '"index of a folder"',
  "/data/known.json.json": '"longer name"',
};
const CODE: Record<string, string> = {
  "/package.json": "{}",
  "/index.js": "module.exports = 'root';",
  "/reader.js": "module.exports = (name) => require('./data/' + name);",
  "/known.json": '{ "isKnown": true }',
  "/code.js": "module.exports = 'code';",
  "/lib/package.json": '\uFEFF{ "main": "start.js" }',
  "/lib/start.js": "module.exports = 'start';",
  "/lib/index.js": "module.exports = 'index';",
  "/names.js": `
    require("./index"), require("./lib"), require("./lib/index");
    try { require("./nowhere"); } catch {}
    const known = require("./known.json"), code = require("./code");
    exports.answers = (answer) => [
      answer((name) => require(name) === known, "./known"),
      answer((name) => require.resolve(name), "./code"),
      answer((name) => require.resolve(name), "./none"),
      answer((name) => require.resolve(name), "./lib"),
      answer((name) => require.resolve(name), "./"),
      code,
    ];`,
  "/main.mjs": `
    import { existsSync } from "node:fs";
    import { createRequire } from "node:module";
    import { answers } from "./names.js";
    import read from "./reader.js";
    const require = createRequire(import.meta.url);
    const answer = (run, name) => {
      try { return JSON.stringify(run(name)); } catch (error) { return [error.code, error.message.split("\\n")[0]].join(); }
    };
    const NAMES = ["one", "one.json", "mark", "pack", "pack/", "marked", "broken", "list", "lost", "folder", "folder/.", "known.json", "none", "./none/"];
    export const result = () => [
      ...NAMES.flatMap((name) => [answer((id) => require(id), "./data/" + name), answer((id) => require.resolve(id), "./data/" + name)]),
      answer((id) => require(id) === require(id + ".json"), "./data/one"),
      answer((id) => { try { require(id); } catch (error) { return error.name; } }, "./data/bad"),
      existsSync("./data/none"),
      answer(read, "folder"),
      ...answers(answer),
    ].join("\\n");`,
};
for (const [name, text] of Object.entries({ ...DATA, ...CODE })) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it.each([
  ['import "node:fs";', true],
  ['import("fs/promises");', true],
  ['require("fs");', true],
  ['import "node:path";', false],
])("adds the lookups only for a program that reads files: %s", (use, isAdded) => {
  const entry = join(root, "use.mjs");
  const text = `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
    ${use} export const read = (name) => require(name);`;
  writeFileSync(entry, text);
  const resolver = new ModuleResolver(root, { target: "standalone", platform: "node", allowJs: true });
  const { files } = resolveCjsLoaderGraph(entry, root, resolver, { privateFs: true });
  expect(Object.values(files).some((file) => file.includes("statSync"))).toBe(isAdded);
});

it("finds and loads what Node does", { timeout: 300_000 }, async () => {
  const entry = join(root, "main.mjs");
  const script = `import(${JSON.stringify(pathToFileURL(entry).href)}).then((m) => process.stdout.write(m.result()))`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--no-warnings", "-e", script]);
  const options = {
    ir: true,
    platform: "node",
    prefer: "quick-build",
    allowJs: true,
    skipSemanticDiagnostics: true,
  } as const;
  const compiled = await exportsOf(await compileProjectApart(entry, { ...options, privateFs: DATA }));
  // The program's folder is its root.
  expect((compiled.result!() as string).split("\n")).toEqual(stdout.replaceAll(root, "").split("\n"));
});
