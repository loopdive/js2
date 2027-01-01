// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10575. The compiler only knows possible sources. Runtime writes choose the file.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { startupOptions } from "../scripts/node/lib/startup-options.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { writtenModules } from "../scripts/node/tests/written-modules.mts";
import { GuestLibrary, runGuest } from "./helpers/node-guest.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-written-")));
const library = new GuestLibrary(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function graph(body: string) {
  const name = join(root, "main.cjs");
  writeFileSync(name, body);
  return loadTestGraph(name, root, library);
}

function run(body: string) {
  const g = graph(`"use strict"; require("timers"); const fs=require("node:fs"); const path=require("path"); ${body}`);
  expect(g.missingModules).toEqual([]);
  expect(g.unverified).toEqual([]);
  const { files, entryKey } = g.script!.whole();
  return runGuest(files[entryKey]!);
}

it("initializes the URL binding and finishes without the guest array iterator", () => {
  const actual = run(`
    const proto = Object.getPrototypeOf([][Symbol.iterator]());
    delete Array.prototype[Symbol.iterator];
    delete proto.next;
    const url = require("node:url").pathToFileURL("/tmp/a b/lib.mjs");
    if (url.href !== "file:///tmp/a%20b/lib.mjs") throw Error("URL");
  `);
  expect(actual.reason).toBeNull();
});

it("resolves a Unicode directory through package main without evaluating a module until load", () => {
  const actual = run(`
    const dir = path.join(__dirname, "模块");
    fs.mkdirSync(dir);
    const file = path.join(dir,"lib.js");
    fs.writeFileSync(file, 'module.exports = {id:__filename, parent:module.parent.filename};');
    fs.writeFileSync(path.join(dir,"package.json"), JSON.stringify({ main:"lib" }));
    const found = require.resolve(dir);
    if (found !== file || require.cache[found]) throw Error("lookup");
    const a = require(dir);
    if (a !== require(file) || a.id !== file || a.parent !== __filename) throw Error("identity");
    fs.writeFileSync(file, 'module.exports = 2;');
    if (require(file) !== a) throw Error("cache");
    delete require.cache[file];
    if (require(file) !== 2) throw Error("write");
  `);
  expect(actual.reason).toBeNull();
});

it("loads relative files from a generated module after removing its own directory", () => {
  expect(
    run(`
    const dir=path.join(__dirname,"sub");
    fs.mkdirSync(dir);
    const pathOf = (name) => path.join(__dirname,name);
    fs.writeFileSync(pathOf("value.cjs"), "");
    fs.writeFileSync(pathOf("sub/index.js"), "module.exports = () => require('../value.cjs');");
    const v=require(pathOf("value.cjs"));
    const read=require(pathOf("sub"));
    fs.rmSync(dir,{recursive:true});
    if (read() !== v || require(pathOf("sub")) !== read) throw Error("cache");
    const file = require.resolve(pathOf("sub"));
    if (!file.endsWith("/sub/index.js")) throw Error("path cache");
    delete require.cache[file];
    let code;
    try { require(pathOf("sub")); } catch (error) { code = error.code; }
    if (code !== "ENOENT") throw Error("deleted source " + code);
  `).reason,
  ).toBeNull();
});

it("retries a throwing factory and removes the failed child each time", () => {
  expect(
    run(`
    fs.writeFileSync(path.join(__dirname, "late.js"), 'throw new RangeError("from guest")');
    const before = module.children.length;
    for (let i=0;i<2;i++) {
      let caught;
      try { require("./late"); } catch (error) { caught = error; }
      if (!(caught instanceof RangeError) || module.children.length !== before) throw Error("retry");
    }
  `).reason,
  ).toBeNull();
});

it("keeps an unknown source visible despite a caught error and refuses malformed wrappers", () => {
  const result = run(`
    const pick = (name) => path.join(__dirname,name);
    fs.writeFileSync(pick("known.js"), "module.exports = 1;");
    fs.writeFileSync(pick("other.js"), ["module.exports =", " 2;"].join(""));
    try { require(pick("other.js")); } catch {}
  `);
  expect(result.reason).toContain("not provided: the CommonJS source of ");
  for (const body of ["}", "}; const f = function() {", "export default 1", "eval('x')"])
    expect(writtenModules(library, new Set([body]))).toBeUndefined();
  expect(graph("const fs={writeFileSync(){}}; fs.writeFileSync(file, ''); require(file);").missingModules).not.toEqual(
    [],
  );
});

it("retains the original flag spelling and denies only require edges for explicit module formats", () => {
  mkdirSync(join(root, "pkg"));
  writeFileSync(join(root, "pkg/package.json"), '{"type":"module"}');
  const files = ["./never.mjs", "./pkg/file.js"];
  for (const file of files) writeFileSync(join(root, file), "import 'never-evaluated';");
  for (const arg of ["--no-experimental-require-module", "--no-require-module", "--no_require_module"]) {
    expect(startupOptions([arg])).toEqual({
      startup: { execArgv: [arg], values: { "--require-module": false } },
      unsupported: [],
    });
    for (const file of files) {
      const body = `require("timers");require.resolve("${file}");require("${file}");`;
      const g = graph("// Flags: " + arg + "\n" + body);
      expect(g.sources).toEqual([join(root, "main.cjs")]);
      expect(g.missingModules).toEqual([]);
      expect(g.unverified).toEqual([]);
      expect(g.script?.parts.builtins).toContain("internal/errors");
      expect(g.script?.onLibrary()).toContain('"denied"');
      expect(graph(body).sources).toContain(join(root, file));
    }
  }
});
