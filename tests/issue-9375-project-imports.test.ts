// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openBuildStore } from "../src/cli-build-store.js";
import { getDefaultEnvironment } from "../src/env.js";
import { resolveProject, watchResolver } from "../src/project-resolution.js";
import * as syntax from "../src/resolve/module-specifiers.js";

const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of folders.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Mode = "watch" | "disk";
function fixture(mode: Mode = "watch") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9375-imports-")));
  folders.push(root);
  const path = (name: string) => join(root, name);
  function put(name: string, text: string) {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), text);
  }
  const uses = Array.from({ length: 40 }, (_, i) => {
    put("unit" + i + ".js", "export const x=" + i + ";");
    return 'import "./unit' + i + '.js";';
  }).join("\n");
  const entry = path("main.js");
  const commandLine = path("compiler.bin");
  put("compiler.bin", "test cli");
  const open = () => openBuildStore(path("cache"), { usesLibraries: false, commandLine }).imports(entry);
  const watch: ReturnType<typeof watchResolver> =
    mode === "watch" ? watchResolver() : (file, options) => resolveProject(file, options, open());
  put("main.js", uses);
  function same() {
    const result = watch(entry, undefined);
    expect(result).toStrictEqual(resolveProject(entry, undefined));
    return result;
  }
  return { root, put, path, entry, uses, watch, same, open };
}

const both = it.each<Mode>(["watch", "disk"]);
both("%s reads unchanged ES sources again but scans only the changed file for imports", (mode) => {
  const { entry, watch, put } = fixture(mode);
  const scan = vi.spyOn(syntax, "parseModule");
  const initial = watch(entry, undefined);
  expect(scan.mock.calls).toHaveLength(41);
  scan.mockClear();
  expect(watch(entry, undefined)).toStrictEqual(initial);
  expect(scan).not.toHaveBeenCalled();
  put("unit39.js", 'export {x} from "./unit1.js";');
  const moved = watch(entry, undefined);
  expect(scan.mock.calls).toHaveLength(1);
  expect(moved.program.resolutions["./unit39.js"]).toEqual({ "./unit1.js": "./unit1.js" });
});

it.skipIf(sep !== "/")("indexes a busy source directory once, then follows new TypeScript candidates and links", () => {
  const { entry, root, path, put, watch, same } = fixture();
  const fs = getDefaultEnvironment().fs!;
  const lists = vi.spyOn(fs, "readdirSync");
  const stats = vi.spyOn(fs, "statSync");
  const paths = vi.spyOn(fs, "realpathSync");
  expect(watch(entry, undefined).fileKeys.size).toBe(41);
  expect(lists.mock.calls.filter(([dir]) => dir === root)).toHaveLength(1);
  expect(stats.mock.calls.length).toBeLessThan(80);
  expect(paths.mock.calls.length).toBeLessThan(15);
  put("unit39.ts", "export const x=90;");
  expect(same().fileKeys.has(path("unit39.ts"))).toBe(true);
  unlinkSync(path("unit39.ts"));
  unlinkSync(path("unit39.js"));
  for (const target of ["one", "two"]) {
    put(target + "/index.js", 'export {x} from "./relative.js";');
    put(target + "/relative.js", "export const x=80;");
    symlinkSync(path(target + "/index.js"), path("unit39.js"));
    const next = same();
    expect(next.fileKeys.has(path(target + "/relative.js"))).toBe(true);
    expect(next.fileKeys.has(path("unit39.js"))).toBe(false);
    unlinkSync(path("unit39.js"));
  }
  expect(same().fileKeys.size).toBe(40);
});

it("keeps a directory searchable when listing is denied", () => {
  const { entry, watch } = fixture();
  const original = resolveProject(entry, undefined);
  vi.spyOn(getDefaultEnvironment().fs!, "readdirSync").mockImplementation(() => {
    throw new Error("unreadable directory");
  });
  expect(watch(entry, undefined)).toStrictEqual(original);
});

it("checks file names with different case and non-ASCII aliases against the filesystem", () => {
  const { root, put, path, entry, uses, watch } = fixture();
  put("Name.ts", "export const y=2;");
  put("naïve.js", "export const n=2;");
  put("main.js", uses + 'import "./name.js"; import "./nai\\u0308ve.js";');
  const stats = vi.spyOn(getDefaultEnvironment().fs!, "statSync");
  const listing = vi.spyOn(getDefaultEnvironment().fs!, "readdirSync");
  const actual = watch(entry, undefined);
  expect(stats.mock.calls.some(([file]) => file === path("name.ts"))).toBe(true);
  listing.mockImplementation(() => {
    throw new Error(root);
  });
  expect(actual).toStrictEqual(resolveProject(entry, undefined));
});

both("%s re-resolves an unchanged package import after a manifest edit", (mode) => {
  const { put, path, same } = fixture(mode);
  put("main.js", 'import {x} from "example"; console.log(x);');
  for (const target of ["a", "b"]) {
    put("node_modules/example/" + target + ".js", "export const x=1;");
    put("node_modules/example/package.json", JSON.stringify({ exports: "./" + target + ".js" }));
    expect(same().fileKeys.has(path("node_modules/example/" + target + ".js"))).toBe(true);
  }
});

both("%s can require a previously imported ES module and recover its exports", (mode) => {
  const { put, same } = fixture(mode);
  put("unit0.js", "export default 3;");
  put("main.js", 'import x from "./unit0.js";console.log(x);');
  same();
  put("uses.cjs", 'module.exports=require("./unit0.js");');
  put("main.js", 'import x from "./uses.cjs";console.log(x);');
  expect(Object.keys(same().program.files).some((key) => key.endsWith(".__interop.js"))).toBe(true);
});

both("%s reevaluates config paths, script module type and environment folding in one session", (mode) => {
  const { put, entry, watch, same, path } = fixture(mode);
  put("main.js", 'import {x} from "alias"; import "./script.js"; console.log(x);');
  put("script.js", "globalThis.count=1;");
  for (const name of ["one", "two"]) {
    put(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { alias: ["./" + name + ".js"] } } }),
    );
    put(name + ".js", "export const x=process.env.FEATURE;");
    put("package.json", JSON.stringify({ type: name === "one" ? "commonjs" : "module" }));
    const graph = same();
    expect(graph.fileKeys.has(path(name + ".js"))).toBe(true);
    expect(graph.program.files["./script.js"] === "globalThis.count=1;").toBe(name === "two");
    for (const setting of ["1", "2"]) {
      const options = { define: { "process.env.FEATURE": setting } };
      expect(watch(entry, options)).toStrictEqual(resolveProject(entry, options));
    }
  }
});

both("%s resolves all dependencies again after introducing a cycle and then removing it", (mode) => {
  const { put, same } = fixture(mode);
  put("main.js", 'import {x} from "./unit0.js"; console.log(x);');
  const first = same();
  put("unit0.js", 'import "./unit1.js"; export const x=42;');
  put("unit1.js", 'import "./unit0.js"; export const y=1;');
  expect(same().fileKeys.size).toBe(3);
  put("unit0.js", "export const x=0;");
  expect(same()).toStrictEqual(first);
});

it("does not rewrite an unchanged import scan and rechecks every text after damage", () => {
  const { entry, put, open, path } = fixture("disk");
  const first = resolveProject(entry, undefined, open());
  const store = open();
  const write = vi.spyOn(store, "write");
  expect(resolveProject(entry, undefined, store)).toStrictEqual(first);
  expect(write).not.toHaveBeenCalled();
  put("unit4.ts", "export const x=8;");
  const updated = resolveProject(entry, undefined, store);
  expect(updated.fileKeys.has(path("unit4.ts"))).toBe(true);
  expect(updated).toStrictEqual(resolveProject(entry, undefined));
  expect(write).toHaveBeenCalledOnce();
  const files = readdirSync(path("cache/imports"), { recursive: true, withFileTypes: true });
  const rows = files.filter((f) => f.isFile());
  expect(rows).toHaveLength(1);
  writeFileSync(join(rows[0]!.parentPath, rows[0]!.name), Buffer.alloc(80));
  const scan = vi.spyOn(syntax, "parseModule");
  expect(resolveProject(entry, undefined, open())).toStrictEqual(updated);
  expect(scan).toHaveBeenCalledTimes(41);
  scan.mockClear();
  expect(resolveProject(entry, undefined, open())).toStrictEqual(updated);
  expect(scan).not.toHaveBeenCalled();
});
