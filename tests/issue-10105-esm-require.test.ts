// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { projectExports } from "./helpers/on-disk.js";
import { packagePrintsAsNode } from "./helpers/prepared-module-agreement.js";

it("loads an ES module and reads a missing require only when its method runs", () =>
  packagePrintsAsNode({
    "entry.mjs": `import { Sheet } from "./sheet.js";
      const sheet = new Sheet();
      console.log(typeof require, sheet.sealed);
      try { sheet.open(); } catch (error) { console.log(error instanceof ReferenceError, sheet.sealed); }`,
    "sheet.js": `export class Sheet {
      constructor() { this.sealed = false; }
      open() {
        this.sealed = true;
        const { Transform } = require("stream");
        return Transform;
      }
    }`,
  }));

it("resolves the callee before its arguments, including in an IIFE and a callback", () =>
  packagePrintsAsNode({
    "entry.mjs": `export {};
      let calls = 0;
      try { (() => require(++calls))(); } catch (error) { console.log(error.name, calls); }
      try { [1].map(() => require(++calls)); } catch (error) { console.log(error.name, calls); }`,
  }));

it("observes changes to the global property and preserves local and parameter shadowing", () =>
  packagePrintsAsNode({
    "entry.mjs": `export function load() { return require("x"); }
      function local() { const require = x => "local:" + x; return require("x"); }
      function param(require) { return require("x"); }
      globalThis.require = x => "first:" + x;
      console.log(typeof require, load(), local(), param(x => "param:" + x));
      globalThis.require = x => "second:" + x;
      console.log(load());
      delete globalThis.require;
      try { load(); } catch (error) { console.log(typeof require, error.name); }`,
  }));

it("keeps the real CommonJS loader for nested calls", async () => {
  const { read } = await projectExports({
    "entry.js": `import load from "./loader.cjs"; export function read() { return load(); }`,
    "loader.cjs": `module.exports = function load() { return require("./dep.cjs").value; };`,
    "dep.cjs": "exports.value = 42;",
  });
  expect(read()).toBe(42);
});
