// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10307) A script that no loader gives a `require` may ask for it: a bundler writes such a test in front of every
// package it could not include.
import { expect, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { packagePrintsAsNode } from "./helpers/prepared-module-agreement.js";
import { projectExports } from "./helpers/on-disk.js";

const BUNDLED = `
var load = ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function (x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
try { load("bufferutil"); } catch (error) { print(error.message); }
print(load.length);`;

const NAMED = `
print(typeof require);
var calls = 0;
try { (function () { return require(++calls); })(); } catch (error) { print(error.name + ": " + error.message, calls); }
print(calls);
globalThis.require = function (name) { return "global " + name; };
print((function () { return require("x"); })());
print((function (require) { return require("x"); })(function (name) { return "own " + name; }));
delete globalThis.require;
print((() => typeof require)());`;

it("a bundle's stand-in for require runs, and says which package is missing", () =>
  printsAsNode(BUNDLED, ["wasmgc", "linear"]));

it("a script reads the global require, whether it is missing, set or deleted", () =>
  printsAsNode(NAMED, ["wasmgc", "linear"]));

it("a module asks for the type of require outside of any function", () =>
  packagePrintsAsNode({ "entry.mjs": `export {}; console.log(typeof require); console.log(1);` }));

it("a CommonJS file keeps its loader, also under typeof", async () => {
  const { read } = await projectExports({
    "entry.js": `import load from "./loader.cjs"; export function read() { return load(); }`,
    "loader.cjs": `const kind = typeof require;
      module.exports = () => (kind === "function" && typeof require === "function" ? require("./dep.cjs").value : 0);`,
    "dep.cjs": "exports.value = 42;",
  });
  expect(read()).toBe(42);
});
