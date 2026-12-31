// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9681) A JSON file that contains the letters of the package `ses` compiles.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "js2-9681-"));
  mkdirSync(join(directory, "data"));
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("#9681 a JSON module beside the search for the package ses", () => {
  it.each([
    ["in a word", { a: "uses" }, 4],
    ["as a text of its own", { a: "ses" }, 3],
  ])("compiles with the letters %s", async (_, data, expected) => {
    writeFileSync(join(directory, "data", "data.json"), JSON.stringify(data));
    writeFileSync(
      join(directory, "lib.cjs"),
      'const data = require("./data/data.json"); module.exports = () => data.a.length;',
    );
    const entry = join(directory, "main.mjs");
    writeFileSync(entry, 'import f from "./lib.cjs";\n/** @returns {number} */ export function run() { return f(); }');
    const result = await compileProject(entry, { allowJs: true, ir: true, target: "standalone" });
    expect(result.success).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((instance.exports.run as () => number)()).toBe(expected);
  });
});
