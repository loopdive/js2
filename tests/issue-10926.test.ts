// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildImports } from "../src/runtime.js";
import { compileProject } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";

const root = mkdtempSync(join(tmpdir(), "js2-10926-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it.each([
  ["node", "a,b,default,module.exports"],
  ["web", "a,b,default"],
] as const)("names what `import * as` holds of a CommonJS file for %s", async (platform, names) => {
  writeFileSync(join(root, "c.cjs"), "exports.a = 1; exports.b = 2;");
  const entry = join(root, "main.ts");
  writeFileSync(
    entry,
    `import * as ns from "./c.cjs";
const names = Object.keys(ns).sort().join();
const marked = (ns as any)["module.exports"];
export const count = (): number => names.length;
export const unit = (at: number): number => names.charCodeAt(at);
export const isWhole = (): number => (marked === undefined || marked === ns.default ? 1 : 0);`,
  );
  const result = await compileProject(entry, { target: "standalone", platform, allowJs: true, ir: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  const { count, unit, isWhole } = instance.exports as Record<string, (at?: number) => number>;
  expect(String.fromCharCode(...Array.from({ length: count!() }, (_, at) => unit!(at)))).toBe(names);
  expect(isWhole!()).toBe(1);
});

it("puts the text files that a package reads beside its code into the private filesystem", () => {
  const add = (name: string, text: string | Uint8Array): void => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  const read = (...parts: string[]): string =>
    `fs.readFileSync(path.join(__dirname, ${parts.map((part) => JSON.stringify(part)).join()}), "utf8");\n`;
  const reads = [
    `fs.readFileSync(path.resolve(__dirname, "../style.css"), { encoding: "utf-8" });\n`,
    read("..", "data", "x.txt"),
    read("../missing.txt"),
    read("../bytes.bin"),
    read("../../../other/other.txt"),
    read("/beside.txt"),
    `fs.readFileSync(path.resolve(__dirname, "/beside.txt"));\n`,
    read("../replacement.txt"),
    read("../.env"),
    read("../std:odd.txt"),
    read("../../node_modules/dep/dep.txt"),
    `const named = path.normalize(__dirname + "/../" + "named.txt");\n`,
    "const spelled = `${__dirname}/../spelled.txt`;\n",
    `path.join(__dirname, process.argv[2], "../unknown.txt");\n`,
    `((__dirname) => ${read("../shadowed.txt").replace(";\n", "")})("/");\n`,
  ];
  add("node_modules/pk/package.json", '{ "name": "pk", "main": "lib/deep/index.js" }');
  add("node_modules/pk/lib/deep/index.js", `const fs = require("fs"), path = require("path");\n${reads.join("")}`);
  for (const name of [
    "style.css",
    "data/x.txt",
    "named.txt",
    "spelled.txt",
    "unknown.txt",
    "shadowed.txt",
    ".env",
    "std:odd.txt",
    "deep/beside.txt",
  ])
    add(`node_modules/pk/lib/${name}`, `text of ${name}`);
  add("node_modules/pk/lib/bytes.bin", new Uint8Array([0xff, 0x00]));
  add("node_modules/pk/lib/replacement.txt", "\uFFFD");
  add("node_modules/pk/node_modules/dep/dep.txt", "a nested package's");
  add("node_modules/other/other.txt", "another package's");
  add("own.txt", "the program's");
  add("own.cjs", `require("pk"); const fs = require("fs"), path = require("path");\n${read("own.txt")}`);
  const filesFor = (privateFs: boolean | Record<string, string>) =>
    resolveProject(join(root, "own.cjs"), { target: "standalone", platform: "node", privateFs }).options?.privateFs;
  const lib = "/node_modules/pk/lib";
  const held = {
    [`${lib}/style.css`]: "text of style.css",
    [`${lib}/data/x.txt`]: "text of data/x.txt",
    [`${lib}/deep/beside.txt`]: "text of deep/beside.txt",
    [`${lib}/named.txt`]: "text of named.txt",
    [`${lib}/spelled.txt`]: "text of spelled.txt",
    [`${lib}/replacement.txt`]: "\uFFFD",
  };
  expect(filesFor(true)).toEqual(held);
  const given = { [`${lib}/style.css`]: "the caller's", "/a.txt": "a" };
  expect(filesFor(given)).toEqual({ ...held, ...given });
  expect(filesFor(false)).toBe(false);
});

it("reads built-ins off Node's `global` by names that only the running program knows", async () => {
  writeFileSync(join(root, "names.json"), '{ "Map": 1, "parseInt": 2, "globalThis": 3, "Missing": 4 }');
  writeFileSync(
    join(root, "global.cjs"),
    `if (typeof other === "undefined") globalThis["other"] = globalThis.another = globalThis;
const names = Object.keys(require("./names.json"));
module.exports = (at) => {
  const value = global[names[at]];
  return value === Map ? 1 : value === parseInt ? 2 : value === globalThis ? 3 : names[at] in global ? 5 : value === other[names[at]] && value === another[names[at]] ? 4 : 6;
};`,
  );
  const entry = join(root, "global.ts");
  writeFileSync(entry, 'import kindOf from "./global.cjs"; export const kind = (at: number): number => kindOf(at);');
  const result = await compileProject(entry, { target: "standalone", platform: "node", allowJs: true, ir: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, buildImports(result.imports));
  expect([0, 1, 2, 3].map(instance.exports.kind as (at: number) => number)).toEqual([1, 2, 3, 4]);
});
