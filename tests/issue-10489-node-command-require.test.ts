// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { commandSource } from "../src/node/commonjs/cjs-command.js";
import { commands, printed } from "./helpers/commands-with-threads.js";

const source = `const name = require("node:path");
console.log("path",name.basename("/a/b"),name===require("path"));
let effects = 0;
function builtin(){ return require("node:path",++effects); }
console.log("deferred",effects,builtin()===name,effects);

function scoped(require){return require("node:path")}
console.log("scoped",scoped(x=>x));
const load = require;
console.log("alias", load("path") === name, module.require("node:path") === name);
try { require("./missing.cjs"); } catch (e) { console.log("missing", e.code); }
console.log("wrapper", this === exports, module.exports === exports);
if (name) return console.log("end");
throw Error("past return");`;

it.each(["wasi", "linear"] as const)(
  "links a single source like Node on %s",
  async (target) => {
    const reference = printed(source);
    expect(reference).toBe(
      "path b true\ndeferred 0 true 1\nscoped node:path\nalias true true\nmissing MODULE_NOT_FOUND\nwrapper true true\nend\n",
    );
    const input =
      target === "wasi" ? { fileName: "entry.cjs", platform: "node" as const } : { fileName: "/build/entry.js" };
    const result = await commands(source, { target, ...input, ir: true, skipSemanticDiagnostics: true });
    expect(printed(result.binary)).toBe(reference);
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(result.binary));
    expect([...new Set(imports.map((item) => item.module))]).toEqual(["wasi_snapshot_preview1"]);
  },
  240_000,
);

it("links direct calls without opting into runtime errors for unsupported operations", async () => {
  const text = 'console.log(require("node:path").basename("/a/b"), require("path") === require("node:path"));';
  const result = await commands(text, { target: "linear" });
  expect(printed(result.binary)).toBe("b true\n");
}, 120_000);

it.each([
  ["entry.mjs", 'require("path")'],
  ["entry.mts", 'require("node:path")'],
  ["entry.js", 'import path from "path"; require("path")'],
  ["entry.js", 'export const path = require("node:path")'],
  ["entry.js", 'function local(require) { return require("node:path"); }'],
  ["entry.js", 'const require = (x) => x; require("node:path")'],
  ["entry.js", 'var require = (x) => x; require("node:path")'],
  ["entry.js", 'function require(x) { return x } require("node:path")'],
  ["entry.js", 'console.log("require")'],
])("leaves %s containing %s alone", (file, text) => {
  expect(commandSource(file, text)).toBe(text);
});

it("resolves guest names without reading files or exposing build directories", () => {
  const text = commandSource("/private/build/entry.js", 'require("path"); console.log(__dirname,__filename);');
  expect(text).toContain('"/entry.js"');
  expect(text).not.toContain("/private/build");
});
