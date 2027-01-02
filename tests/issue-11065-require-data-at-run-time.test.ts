// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11065: `require` and `require.resolve` of names that only run time knows, in a program that has files. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";

const COMPILE_PROJECT_RUN_PROBE_MARKER = "__JS2_COMPILE_PROJECT_RUN_PROBE__";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11065-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** What only run time finds: the program gets these files with their texts. */
const DATA: Record<string, string> = {
  "/data/one.json": '{ "deep": [1, 2] }',
  "/data/mark.json": "\uFEFF[3]",
  "/data/bad.json": "{",
  "/data/pack/package.json": '{ "main": "lib" }',
  "/data/pack/lib.json": '"main of a folder"',
  "/data/folder/index.json": '"index of a folder"',
  "/data/known.json.json": '"longer name"',
};
const CODE: Record<string, string> = {
  "/package.json": "{}",
  "/known.json": '{ "isKnown": true }',
  "/code.js": "module.exports = 'code';",
  "/names.js": `
    const known = require("./known.json"), code = require("./code");
    exports.answers = (answer) => [
      answer((name) => require(name) === known, "./known"),
      answer((name) => require.resolve(name), "./code"),
      answer((name) => require.resolve(name), "./none"),
      code,
    ];`,
  "/main.mjs": `
    import { createRequire } from "node:module";
    import { answers } from "./names.js";
    const require = createRequire(import.meta.url);
    const answer = (run, name) => {
      try { return JSON.stringify(run(name)); } catch (error) { return [error.code, error.message.split("\\n")[0]].join(); }
    };
    const NAMES = ["one", "one.json", "mark", "pack", "pack/", "folder", "folder/.", "known.json", "none", "./none/"];
    export const result = () => [
      ...NAMES.flatMap((name) => [answer((id) => require(id), "./data/" + name), answer((id) => require.resolve(id), "./data/" + name)]),
      answer((id) => require(id) === require(id + ".json"), "./data/one"),
      answer((id) => { try { require(id); } catch (error) { return error.name; } }, "./data/bad"),
      ...answers(answer),
    ].join("\\n");`,
};
for (const [name, text] of Object.entries({ ...DATA, ...CODE })) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it("finds and loads what Node does", { timeout: 300_000 }, () => {
  const run = (...args: string[]) => execFileSync(process.execPath, args, { encoding: "utf8" });
  const main = JSON.stringify(pathToFileURL(join(root, "main.mjs")).href);
  const inNode = run("--no-warnings", "-e", `import(${main}).then((m) => process.stdout.write(m.result()))`);
  // The program's folder is its root. It says itself what differs, since only numbers leave it without an adapter.
  const entry = join(root, "check.mjs");
  const expected = JSON.stringify(inNode.replaceAll(root, "").split("\n"));
  writeFileSync(
    entry,
    `import { result } from "./main.mjs";
      export const runCase = () => result().split("\\n").findIndex((line, place) => line !== ${expected}[place]);`,
  );
  const options = { allowJs: true, ir: true, target: "standalone", platform: "node", skipSemanticDiagnostics: true };
  // In a process of its own: a test worker has not the memory for Node's library.
  const flags = ["--max-old-space-size=4500", "--import", "tsx", "tests/helpers/compile-project-run-probe.mjs"];
  const printed = run(...flags, entry, JSON.stringify({ ...options, prefer: "quick-build", privateFs: DATA }));
  const { errors, runtime } = JSON.parse(printed.split(COMPILE_PROJECT_RUN_PROBE_MARKER).at(-1)!);
  expect({ runtime, errors }).toMatchObject({ runtime: { ran: true, value: -1 } });
});
