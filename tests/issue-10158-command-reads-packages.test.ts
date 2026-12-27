// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10158) The command `js2` compiled a program that imports no file of its own as a single text, so every package it
// imports was missing. The packages here are installed the way npm lays them out; `scripts/npm-corpus/command-line.mts`
// does the same with real ones.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

const run = promisify(execFile);
const directory = mkdtempSync(join(tmpdir(), "issue-10158-"));

const FILES = {
  "node_modules/typed/package.json": JSON.stringify({
    name: "typed",
    version: "1.0.0",
    types: "dist/typed.d.ts",
    exports: { ".": { types: "./dist/typed.d.ts", import: "./dist/typed.mjs", require: "./dist/typed.js" } },
  }),
  "node_modules/typed/dist/typed.d.ts": `export declare const version: string; export declare function twice(n: number): number;`,
  "node_modules/typed/dist/typed.mjs": `export const version = "1.0.0"; export function twice(n) { return n * 2; }`,
  "node_modules/typed/dist/typed.js": `exports.version = "1.0.0 required"; exports.twice = (n) => n * 2;`,
  "node_modules/common/package.json": JSON.stringify({ name: "common", version: "1.0.0", main: "index.js" }),
  "node_modules/common/index.js": `module.exports = (a, b) => a + "-" + b;`,
};

beforeAll(() => {
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), text);
  }
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** What the program prints when the command has compiled it. */
async function printed(fileName: string, source: string, ...flags: string[]): Promise<string> {
  const [entry, out] = [join(directory, fileName), join(directory, `${fileName}-out`)];
  writeFileSync(entry, source);
  const command = ["--import", "tsx", resolve("src/cli.ts"), entry, "-O0", "--no-dts", "-o", out, ...flags];
  await run(process.execPath, command);
  const host = `
    import { WASI } from "node:wasi";
    import { readFileSync } from "node:fs";
    const wasi = new WASI({ version: "preview1" });
    const { instance } = await WebAssembly.instantiate(readFileSync(process.argv[1]), wasi.getImportObject());
    process.exitCode = wasi.start(instance);`;
  const wasm = join(out, fileName.replace(/\.\w+$/, ".wasm"));
  return (await run(process.execPath, ["--no-warnings", "--input-type=module", "-e", host, wasm])).stdout;
}

const TYPED = `import { twice, version } from "typed"; console.log(version, twice(21));`;

it.each([
  ["an ES module with type declarations", "typed.js", TYPED, "1.0.0 42\n"],
  ["the same from TypeScript", "typed.ts", TYPED, "1.0.0 42\n"],
  ["a CommonJS package", "common.mjs", `import join from "common"; console.log(join("a", "b"));`, "a-b\n"],
  ["a package that is required", "required.cjs", `console.log(require("typed").version);`, "1.0.0 required\n"],
])(
  "reads %s",
  async (_, fileName, source, expected) => {
    expect(await printed(fileName, source, "--target", "wasi")).toBe(expected);
  },
  120_000,
);

it("reads a package for linear memory", async () => {
  const entry = join(directory, "linear.js");
  writeFileSync(entry, `import { twice } from "typed"; export const answer = () => twice(21);`);
  const command = ["--import", "tsx", resolve("src/cli.ts"), entry, "-O0", "--no-dts", "-o", directory];
  await run(process.execPath, [...command, "--target", "linear"]);
  const { instance } = await WebAssembly.instantiate(readFileSync(join(directory, "linear.wasm")));
  expect((instance.exports as { answer(): number }).answer()).toBe(42);
}, 120_000);
