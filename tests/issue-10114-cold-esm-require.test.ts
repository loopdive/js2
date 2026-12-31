// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Script } from "node:vm";
import { expect, it } from "vitest";
import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";

async function load(files: Record<string, string>, projectResolutions = {}) {
  const script = await programScript({ files, entry: "entry.js", projectResolutions });
  const globals: Record<string, any> = {};
  new Script(script).runInNewContext(globals);
  return globals[SCRIPT_GLOBAL];
}

it("reads the free name only when the ES method runs and exposes no CommonJS globals", async () => {
  const api = await load({
    "entry.js": 'export { sheet, shadow } from "./sheet.js";',
    "sheet.js": `export const sheet = {
      sealed: false,
      globals() { return [typeof require, typeof module, typeof exports]; },
      open() { this.sealed = true; const { Transform } = require("stream"); return Transform; }
    };
    export function shadow(require) { return require("stream"); }`,
  });
  expect(api.sheet.sealed).toBe(false);
  expect(api.sheet.globals()).toEqual(["undefined", "undefined", "undefined"]);
  expect(api.shadow((name: string) => name.length)).toBe(6);
  expect(() => api.sheet.open()).toThrow(
    expect.objectContaining({ name: "ReferenceError", message: "require is not defined" }),
  );
  expect(api.sheet.sealed).toBe(true);
});

it("looks up require before evaluating arguments and observes later property writes", async () => {
  const api = await load({
    "entry.js": `export function run() {
      let count = 0;
      try { require(++count); } catch (e) { if (e.name !== "ReferenceError") throw e; }
      globalThis.require = name => name.length;
      const length = require("node:stream");
      delete globalThis.require;
      return [count, length, typeof require];
    }`,
  });
  expect(api.run()).toEqual([0, 11, "undefined"]);
});

it("uses the supplied edge even if its name matches a built-in", async () => {
  const api = await load(
    {
      "entry.js": 'export function read() { return require("stream").value; }',
      "dep.js": "export const value = 42;",
    },
    { "entry.js": { stream: "dep.js" } },
  );
  expect(api.read()).toBe(42);
});

it.each([
  ["a genuine import", 'import { Transform } from "stream"; export { Transform };'],
  ["a CommonJS loader", 'exports.load = () => require("stream");'],
  ["a conditional request with effects", 'export function load(i) { return require((++i ? "stream" : "path")); }'],
  ["a relative module", 'export function load() { return require("./missing"); }'],
  ["an unknown package", 'export function load() { return require("no-such-package"); }'],
])("still refuses %s missing from the program", async (_, source) => {
  await expect(load({ "entry.js": source })).rejects.toThrow("is not a file of the program");
});

it("rejects a broken resolution even for a free call in ESM", async () => {
  await expect(
    load({ "entry.js": 'export function load() { return require("stream"); }' }, { "entry.js": { stream: "gone.js" } }),
  ).rejects.toThrow("is not a file of the program");
});
