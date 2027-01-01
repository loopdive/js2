// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10572. Querying the registry must never grant the ability to load a builtin.
import { it, expect } from "vitest";
import { runInNewContext } from "node:vm";
import * as path from "node:path";
import { loadForInspection } from "../scripts/node/lib/program.mts";
import { sourceFacts } from "../scripts/node/tests/source-facts.mts";
import { WASI_LIBRARY } from "../src/node/library/shipped-library.js";
import { isRequireMiss } from "../src/node/commonjs/cjs-request-error.js";
import { searchFunction } from "../src/node/commonjs/cjs-search.js";

it("loads Node's own module.js and publishes a frozen registry for the target release", () => {
  expect(WASI_LIBRARY.file("module")?.standIn).toBe(false);
  const gaps: string[] = [];
  const M = loadForInspection(WASI_LIBRARY, "module", gaps) as typeof import("node:module");
  expect(M.Module).toBe(M);
  expect(Object.isFrozen(M.builtinModules)).toBe(true);
  expect(M.builtinModules).toHaveLength(72);
  for (const name of M.builtinModules) {
    expect(M.isBuiltin(name), name).toBe(true);
    expect(name.startsWith("internal/")).toBe(false);
    if (!name.startsWith("node:")) expect(M.isBuiltin("node:" + name)).toBe(true);
  }
  for (const name of ["test", "node:node:fs", "internal/fs", "node:internal/errors", "./fs", "node:missing"])
    expect(M.isBuiltin(name), name).toBe(false);
  expect(M.constants.compileCacheStatus.DISABLED).toBe(3);
  expect(gaps).toEqual([]);
  expect(M.enableCompileCache("/tmp")).toEqual({ status: M.constants.compileCacheStatus.DISABLED });
  expect(M.getCompileCacheDir()).toBeUndefined();
  expect((M as unknown as { _nodeModulePaths(path: string): string[] })._nodeModulePaths("/app/sub")).toEqual([
    "/app/sub/node_modules",
    "/app/node_modules",
    "/node_modules",
  ]);
  expect(gaps).toEqual([]);
});

it("recognizes directory misses reported by a host loader without hiding an unrelated failure", () => {
  const caller = "/project/app.cjs";
  const miss = (id: string) => ({
    code: "MODULE_NOT_FOUND",
    message: "Cannot find module '" + id + "'\nRequire stack:\n- " + caller,
    requireStack: [caller],
  });
  for (const id of [".", "..", "./nested/.", "./nested/.."]) {
    expect(isRequireMiss(miss(id), id, caller)).toBe(true);
    expect(isRequireMiss(miss(id + "/"), id, caller)).toBe(true);
  }
  expect(isRequireMiss(miss("./"), ".", "/other.cjs")).toBe(false);
  expect(isRequireMiss(miss("pkg/"), "pkg", caller)).toBe(false);
  expect(isRequireMiss(miss("pkg./"), "pkg.", caller)).toBe(false);
  expect(isRequireMiss(miss("./index.js"), ".", caller)).toBe(false);
});

const requests = {
  paths: path.posix,
  cwd: "/guest",
  filename: (file: string) => file,
  resolve: () => undefined,
  source: () => undefined,
};
const facts = (text: string) => sourceFacts("/guest/app/start.cjs", text, requests);

it("resolves URL objects for dynamic import without admitting them as CommonJS strings", () => {
  const { references } = facts(`
    const {pathToFileURL: fromPath, URL: Address}=require("node:url");
    const parent=fromPath(__filename);
    import(new Address("../文 #one",parent));
    import(fromPath("/guest/文 #two"));
    require(fromPath("/guest/unrelated.cjs"));
  `);
  expect(references.filter((ref) => ref.dynamic).map((ref) => ref.specifier)).toEqual([
    "file:///guest/%E6%96%87%20#one",
    "file:///guest/%E6%96%87%20%23two",
  ]);
  expect(references.some((ref) => ref.required && ref.computed)).toBe(true);
  expect(references.map((ref) => ref.specifier)).not.toContain("file:///guest/unrelated.cjs");
});

it("uses the current order of a mutable lookup list and refuses a new base before a known hit", () => {
  const { searches, unverified } = facts(`
    const bases=require.resolve.paths("lib");
    require.resolve("lib",{paths:bases});
    bases.unshift("/first");bases.push("/last");
    require.resolve("lib",{paths:bases});
  `);
  expect([...unverified]).toEqual([]);
  const calls = searches.filter((c) => c.individual);
  expect(calls).toHaveLength(2);
  const source = searchFunction(calls, "/guest/app/start.cjs", ["/guest"], (_, dirs) =>
    dirs[0] === "/first" ? null : dirs[0] + "/lib.js",
  );
  const find = runInNewContext("(" + source + ")") as (
    name: string,
    opts: { paths: string[] },
  ) => string | null | undefined;
  expect(find("lib", { paths: ["/first", "/last"] })).toBe("/last/lib.js");
  expect(find("lib", { paths: ["/guest/app/node_modules", "/last"] })).toBe("/guest/app/node_modules/lib.js");
  expect(find("lib", { paths: ["/unknown", "/last"] })).toBeUndefined();
  expect(find("lib", { paths: [] })).toBeNull();
  expect(find("other", { paths: ["/last"] })).toBeUndefined();
});

it("retains runtime validation for parameter lookups and never links an unknown file", () => {
  const graph = facts(`[1,null].forEach(x=>require.resolve(x));
    if(require.resolve.paths)require.resolve.paths(v);
    require.resolve("./x", {});
    require.resolve("./x",{paths:42});`);
  expect(graph.runtimeLookup).toBe(true);
  expect([...graph.lookups]).toEqual(["./x"]);
  expect(graph.references).toEqual([]);
  expect([...graph.unverified]).toEqual([]);
  expect([...facts("require.resolve('./x',{paths:unknown})").unverified]).not.toEqual([]);
});
