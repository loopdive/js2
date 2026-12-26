// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What the type check takes from the TypeScript declarations of packages.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkTypes } from "../src/type-check/check-types.js";
import type { PackageVersion } from "../src/type-check/declarations.js";
import { FetchedTypes } from "../src/type-check/fetched-types.js";
import { loadProgram, readText } from "../src/type-check/program-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-declarations-")));
afterAll(() => rmSync(root, { recursive: true }));

function write(name: string, text: string): string {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function installed(name: string, version: string, files: Record<string, string>, manifest: object = {}): string {
  const folder = join("node_modules", name);
  write(join(folder, "package.json"), JSON.stringify({ name, version, ...manifest }));
  for (const [file, text] of Object.entries(files)) write(join(folder, file), text);
  return join(root, folder);
}

function check(path: string, cached?: (of: PackageVersion) => string | undefined) {
  const { program, undeclared } = loadProgram(path, readText, cached);
  const { places, declarations } = checkTypes(program)!.get(program.entry)!;
  const names = places.filter(({ kind }) => kind !== "expression");
  return { undeclared, declarations, types: names.map(({ name, state, type }) => `${name}: ${state} ${type}`) };
}

describe("declarations of packages (#9622)", () => {
  it("tells what an import gives whose code is CommonJS", () => {
    const text = `export interface Size { width: number; unit?: string; parent: Size }
export class Box { constructor(size: Size); size: Size; scaled(by: number): Box; private hidden: string }
export function measure(text: string, done: (size: Size) => void): Size | null;
export const names: ReadonlyMap<string, number[]>;
declare function box(): Box;
export default box;
`;
    installed("sizes", "1.0.0", { "index.js": "module.exports = {};", "index.d.ts": text });
    const main = write(
      "a.mjs",
      `import box, { Box, measure, names } from "sizes";
const size = measure("a", (each) => { const inner = each.parent.parent.width; });
const made = new Box(size);
const again = made.scaled(2).size.unit;
const list = names.get("a");
const other = box();
`,
    );
    const { types, declarations, undeclared } = check(main);
    expect(types).toEqual([
      "size: guessed Record<string, any> | null",
      "undefined: one undefined",
      "each: guessed Record<string, any>",
      "inner: guessed number",
      "made: guessed Box",
      "again: guessed string | undefined",
      "list: guessed any[] | undefined",
      "other: guessed Box",
    ]);
    expect(declarations).toEqual(["sizes/index.d.ts"]);
    expect(undeclared).toEqual([]);
  });

  it("tells what other code calls the exports of a package with", () => {
    const code = `export function parse(input, options) { return new Reader(input, options).read(); }
export class Reader {
  constructor(input, options) { this.input = input; this.strict = options && options.strict; }
  read() { return this.input; }
  skip(count) { return count; }
}
`;
    const text = `export interface Options { strict?: boolean }
export function parse(input: string, options?: Options): string;
export class Reader { constructor(input: string, options: Options); read(): string; skip(count: number): number }
`;
    const folder = installed(
      "reader",
      "1.0.0",
      { "lib/main.js": code, "types/main.d.ts": text },
      { type: "module", exports: { ".": { types: "./types/main.d.ts", default: "./lib/main.js" } } },
    );
    expect(check(join(folder, "lib/main.js")).types).toEqual([
      "parse: guessed string",
      "input: guessed string",
      "options: guessed Record<string, any> | undefined",
      "input: guessed string",
      "options: guessed Record<string, any> | undefined",
      "read: guessed string",
      "skip: guessed number",
      "count: guessed number",
    ]);
  });

  it("uses the declarations that others wrote, and names the package where it has none of them", () => {
    installed("plain", "2.3.1", { "index.js": "module.exports = (text) => text.length;" });
    const main = write("b.mjs", 'import plain from "plain";\nconst count = plain("a");\n');
    const of = { name: "plain", version: "2.3.1", folder: join(root, "node_modules/plain") };
    expect(check(main)).toMatchObject({ undeclared: [of], types: [expect.stringMatching(/^count: unknown/)] });
    const text = "declare function plain(text: string): number;\nexport = plain;\n";
    write("cache/node_modules/@types/plain/index.d.ts", text);
    expect(check(main, () => join(root, "cache"))).toMatchObject({ undeclared: [], types: ["count: guessed number"] });
    installed("@types/plain", "2.3.0", { "index.d.ts": text });
    expect(check(main)).toMatchObject({ undeclared: [], types: ["count: guessed number"] });
  });
});

describe("declarations from npm (#9622)", () => {
  const cache = join(root, "fetched");
  const plain = { name: "plain", version: "2.3.1", folder: root };

  it("asks once for the release and then for the major version", async () => {
    const asked: string[] = [];
    const install = async (specifier: string): Promise<boolean> => asked.push(specifier) === 2;
    const types = new FetchedTypes(cache, install);
    expect(types.folderOf(plain)).toBeUndefined();
    expect(await types.fetch([plain])).toBe(true);
    expect(asked).toEqual(["@types/plain@2.3", "@types/plain@2"]);
    expect(types.folderOf(plain)).toBe(join(cache, "@types/plain@2.3"));
    expect(await types.fetch([plain])).toBe(false);
    expect(await new FetchedTypes(cache, install).fetch([plain])).toBe(false);
    expect(asked).toHaveLength(2);
  });

  it("does not ask for a scoped package that may be private", async () => {
    const asked: string[] = [];
    const types = new FetchedTypes(cache, async (specifier) => asked.push(specifier) > 0);
    const own = { name: "@company/secret", version: "1.0.0", folder: join(root, "node_modules/@company/secret") };
    expect(await types.fetch([own])).toBe(false);
    write(
      "node_modules/.package-lock.json",
      JSON.stringify({
        packages: { "node_modules/@open/one": { resolved: "https://registry.npmjs.org/@open/one/-/one-1.0.0.tgz" } },
      }),
    );
    const open = { name: "@open/one", version: "1.0.0", folder: join(root, "node_modules/@open/one") };
    expect(await types.fetch([own, open])).toBe(true);
    expect(asked).toEqual(["@types/open__one@1.0"]);
  });

  it("leaves nothing behind where npm fails", async () => {
    const types = new FetchedTypes(cache, () => Promise.reject(new Error("no network")));
    const other = { ...plain, name: "other" };
    await expect(types.fetch([other])).rejects.toThrow("no network");
    expect(types.folderOf(other)).toBeUndefined();
    expect(readdirSync(cache)).toEqual(["@types"]);
  });
});
