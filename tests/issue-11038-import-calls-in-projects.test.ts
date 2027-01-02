// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11038) A project holds the files that only an `import()` names, and runs them when that call does.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const root = mkdtempSync(join(tmpdir(), "js2-11038-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The first file is the program, which has to print the same as in Node. */
async function printsAsNode(files: Record<string, string>): Promise<void> {
  const folder = mkdtempSync(join(root, "project-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const entry = join(folder, Object.keys(files)[0]!);
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const { binary, errors } = await compileProject(entry, { target: "wasi", ir: true, prefer: "quick-build" });
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { out } = await runWasiModule(binary);
  expect(out).not.toBe("");
  expect(out).toBe(execFileSync(process.execPath, [entry], { encoding: "utf8" }));
}

const PACKAGE = {
  "node_modules/kit/package.json": `{ "name": "kit", "exports": { "import": "./kit.mjs", "require": "./kit.cjs" } }`,
  "node_modules/kit/kit.mjs": `import "./order.mjs"; console.log("kit runs"); export const two = 2;`,
  "node_modules/kit/order.mjs": `console.log("first its import");`,
  "node_modules/kit/kit.cjs": `exports.two = "two";`,
};

describe("#11038 import() in a project", () => {
  it("runs a file that nothing else imports when the call does, once", () =>
    printsAsNode({
      "main.mjs": `
import { a } from "./static.mjs";
console.log("start", a);
const later = () => import("./parts/later.mjs");
later().then(async (first) => console.log(first.b, first === (await later())));`,
      "static.mjs": `console.log("static"); export const a = 1;`,
      "parts/later.mjs": `import { c } from "../deep.mjs"; console.log("later"); export const b = c + 1;`,
      "deep.mjs": `console.log("deep"); export const c = 2; import(\`./deeper.mjs\`).then(({ d }) => console.log(d));`,
      "deeper.mjs": `export const d = 4;`,
    }));

  it("tells what the file throws, and runs one without exports", () =>
    printsAsNode({
      "main.mjs": `import("./bad.mjs").catch((e) => console.log(e.message)).then(() => import("./plain.mjs"));`,
      "bad.mjs": `throw new Error("no");`,
      "plain.mjs": `console.log("plain");`,
    }));

  it("lets only the call fail where a package has no module that runs", () =>
    printsAsNode({
      "main.mjs": `import { tried } from "tries"; console.log(await tried);`,
      "node_modules/tries/package.json": `{ "name": "tries", "type": "module", "exports": "./index.js" }`,
      "node_modules/tries/index.js": `
const fails = (module) => module.then(() => "runs", () => "fails");
export const tried = Promise.all([import("./broken.js"), import("./types.js"), import("./fine.js")].map(fails));`,
      "node_modules/tries/broken.js": `export const = 1;`,
      "node_modules/tries/types.d.ts": `export declare const t: number;`,
      "node_modules/tries/fine.js": `export const fine = 1;`,
    }));

  it("finds a package, CommonJS and JSON", () =>
    printsAsNode({
      "main.mjs": `
const kit = await import("kit");
const common = await import("./common.cjs");
const data = await import("./data.json", { with: { type: "json" } });
console.log(kit.two, common.default.three, common.three, data.default.n);`,
      "common.cjs": `exports.three = 3;`,
      "data.json": `{ "n": 4 }`,
      ...PACKAGE,
    }));

  it("finds the names of a CommonJS entry", () =>
    printsAsNode({
      "main.cjs": `exports.hi = "hi"; import("./other.mjs"); import("./main.cjs").then((m) => console.log(m.hi));`,
      "other.mjs": `import entry, * as all from "./main.cjs"; console.log(entry.hi, Object.keys(all).join());`,
    }));

  it("is there in a CommonJS file", () =>
    printsAsNode({
      "main.cjs": `
const { load } = require("./load.cjs");
const required = require("kit");
console.log("start", required.two);
import("kit").then((kit) => console.log("main", kit.two));
load().then((kit) => console.log(kit.two));`,
      "load.cjs": `
const common = require("./common.cjs");
import("./common.cjs").then((m) => console.log(m.default === common, Object.keys(m).join()));
exports.load = () => import("kit");`,
      "common.cjs": `exports.three = 3;`,
      ...PACKAGE,
    }));
});
