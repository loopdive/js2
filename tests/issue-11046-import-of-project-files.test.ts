// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11046 — `import("./file.mjs")` in a program on disk loads the file when it runs, as in Node.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = mkdtempSync(join(tmpdir(), "js2-11046-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILES = {
  "main.mjs": `
    import { register, runAll } from "./registry.mjs";
    import "./tests/begin.mjs";
    import first from "./cycle/first.cjs";
    console.log("main");
    await runAll();
    const load = () => import("./common.cjs");
    const common = await load();
    console.log(common.default.answer, (await load()) === common);
    for (let times = 0; times < 2; times++)
      await import("./throws.mjs").catch((error) => console.log(error.message));
    console.log((await import("./registry.mjs")).runAll === runAll);
    console.log(first.name, await first.chain());
    console.log((await import("./typed.ts")).typed);
    if (common.default.answer === 0) import("./never.mjs");
    register(() => {});`,
  "registry.mjs": `
    const all = [];
    export const register = (body) => { all.push(body); };
    export const runAll = async () => { for (const body of all) await body(); };`,
  "tests/begin.mjs": `
    import { register } from "../registry.mjs";
    register(() => import("./script.mjs"));
    register(async () => console.log((await import(\`../late.mjs\`)).later));`,
  "tests/script.mjs": `import { later } from "../late.mjs"; console.log("script", later);`,
  "late.mjs": `console.log("late"); export const later = 1;`,
  "common.cjs": `console.log("common"); module.exports = { answer: 42 };`,
  "throws.mjs": `console.log("throws"); throw new Error("on demand");`,
  "typed.ts": `export const typed: string = "typed";`,
  // Each file loads the next one, and the last one the first.
  "cycle/first.cjs": `exports.name = "first"; exports.chain = () => require("./second.mjs").chain();`,
  "cycle/second.mjs": `export const chain = async () => (await import("./third.cjs")).default.names;`,
  "cycle/third.cjs": `exports.names = require("./first.cjs").name + " third";`,
  "never.mjs": `console.log("never");`,
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}
const entry = join(root, "main.mjs");

it.each(["wasi", "linear"] as const)(
  "runs each file on its first import() on %s",
  { timeout: 240_000 },
  async (target) => {
    const inNode = execFileSync(process.execPath, ["--import", "tsx", entry], { encoding: "utf8" });
    expect(inNode).toBe(
      "main\nlate\nscript 1\n1\ncommon\n42 true\nthrows\non demand\non demand\ntrue\nfirst first third\ntyped\n",
    );
    await yieldToRpc();
    const result = await compileProject(entry, { target, environment: "wasi", prefer: "quick-build" });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(printed(result.binary)).toBe(inNode);
  },
);

it("has the same files on a second build of a watched project", () => {
  let rows: unknown;
  const store = { read: () => rows as never, write: (next: unknown) => void (rows = next) };
  const filesOf = () => Object.keys(resolveProject(entry, { target: "wasi" }, store).program.files).sort();
  const first = filesOf();
  expect(first).toContain("./never.mjs");
  expect(filesOf()).toEqual(first);
});

it("follows the import() of a CommonJS file and one of JSON too (#11038)", () => {
  const filesOf = (name: string, text: string) => {
    writeFileSync(join(root, name), text);
    return Object.keys(resolveProject(join(root, name), { target: "wasi" }).program.files);
  };
  expect(filesOf("entry.cjs", `require("./common.cjs"); import("./late.mjs");`)).toContain("./late.mjs");
  writeFileSync(join(root, "data.json"), "{}");
  const load = `import("./data.json", { with: { type: "json" } });`;
  expect(filesOf("json.mjs", `${load} export {};`).join()).toContain("data.json");
});
