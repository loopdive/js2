// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveProject } from "../src/project-resolution.js";
import { compileProject } from "../src/index.js";
import { DependencyFilenames } from "../src/resolve/dependency-filenames.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const options = { target: "standalone", platform: "node", allowJs: true, privateFs: true, ir: true } as const;

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-10286-")));
  roots.push(root);
  function add(relative: string, text: string) {
    const file = join(root, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }
  const dep = add(
    "store/snapshot/node_modules/@scope/lib/index.js",
    `
 const name=typeof __filename!=="undefined" ? __filename : undefined;
 const nested=require("./other");
 module.exports=()=>name===__dirname+"/index.js" && nested===__dirname+"/other.js";`,
  );
  add("store/snapshot/node_modules/@scope/lib/other.js", "module.exports=__filename;");
  add("project/.dependencies/keep.js", "module.exports=1;");
  const entry = add(
    "project/main.ts",
    `import check from "@scope/lib";
 import value from "./.dependencies/keep.js";
 export function run():number{return check()?value:0;}`,
  );
  mkdirSync(join(root, "project/node_modules/@scope"), { recursive: true });
  symlinkSync(dirname(dep), join(root, "project/node_modules/@scope/lib"), "dir");
  return { add, dep, root, entry };
}

it("shares only guest names between the private CommonJS wrapper and the compiled graph", async () => {
  const { dep, entry, root } = fixture();
  const { program, fileKeys, failures } = resolveProject(entry, options);
  expect(failures).toEqual([]);
  const key = fileKeys.get(dep)!;
  const name = program.guestFiles?.[key];
  expect(name).toBe("/.dependencies_/0/node_modules/@scope/lib/index.js");
  expect(program.files[key]).toContain(JSON.stringify(name));
  expect(program.files[key]).not.toContain(root);
  const result = await compileProject(entry, options);
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(Buffer.from(result.binary).includes(Buffer.from(root))).toBe(false);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  expect((instance.exports.run as () => number)()).toBe(1);
}, 60000);

it("keeps installed filenames when an ES dependency rebuilds an exported CommonJS entry", () => {
  const { add, dep, root } = fixture();
  const entry = add(
    "project/main.cjs",
    `const name = require("@scope/lib").name;
     const value = require("./.dependencies/keep.js");
     module.exports = [__filename, name, value];`,
  );
  writeFileSync(dep, 'exports.name = __filename; exports.other = require("./other");');
  add("project/.dependencies/keep.js", 'module.exports = require("./value.mjs").value;');
  const es = add("project/.dependencies/value.mjs", "export const value = 2;");
  const { program, fileKeys, failures } = resolveProject(entry, options);
  expect(failures).toEqual([]);
  expect(fileKeys.has(es)).toBe(true);
  expect(program.files[program.entry]).toContain('"/main.cjs"');
  for (const file of ["index.js", "other.js"]) {
    const key = fileKeys.get(join(dirname(dep), file))!;
    const name = "/.dependencies_/0/node_modules/@scope/lib/" + file;
    expect(program.guestFiles?.[key]).toBe(name);
    expect(program.files[key]).toContain(JSON.stringify(name));
  }
  expect(JSON.stringify(program)).not.toContain(root);
});

it("keeps a named import ahead of its own dependency and leaves generated facades unnamed", () => {
  const { add, dep, entry } = fixture();
  writeFileSync(dep, 'const child = require("child"); module.exports = [__filename, child];');
  const child = add("store/snapshot/node_modules/child/index.js", "module.exports = __filename;");
  const { program, fileKeys, failures } = resolveProject(entry, options);
  expect(failures).toEqual([]);
  expect(program.guestFiles?.[fileKeys.get(dep)!]).toBe("/.dependencies_/0/node_modules/@scope/lib/index.js");
  expect(program.guestFiles?.[fileKeys.get(child)!]).toBe("/.dependencies_/1/node_modules/child/index.js");
  const external = Object.values(program.guestFiles!).filter((name) => name.startsWith("/.dependencies_/"));
  expect(external).toHaveLength(2);
});

it.each(["entry", "loader", "seed"])("keeps a private name from the %s distinct from a linked dependency", (kind) => {
  const { add, dep } = fixture();
  const suffix = "/0/node_modules/@scope/lib/index.js";
  const reserved = "/.dependencies" + suffix;
  const query = `require.resolve(".${reserved}")`;
  const seed = kind === "seed";
  const unlinked = seed ? undefined : add("project" + reserved, 'throw new Error("never-load-this-file");');
  const loader = kind === "loader" ? add("project/local.cjs", `module.exports = ${query};`) : undefined;
  const probe = loader ? 'require("./local.cjs")' : query;
  const entry = add(
    "project/main.cjs",
    `const name = require("@scope/lib").name;
    module.exports = [name, ${seed ? "null" : probe}];`,
  );
  const { program, fileKeys, failures } = resolveProject(entry, {
    ...options,
    privateFs: seed ? { [reserved]: "seed" } : true,
  });
  expect(failures).toEqual([]);
  if (unlinked) {
    expect(fileKeys.has(unlinked)).toBe(false);
    expect(program.files[fileKeys.get(loader ?? entry)!]).toContain(JSON.stringify(reserved));
  }
  const key = fileKeys.get(dep)!;
  const name = "/.dependencies_" + suffix;
  expect(program.guestFiles?.[key]).toBe(name);
  expect(program.files[key]).toContain(JSON.stringify(name));
});

it("ignores package lookups by the re-export lexer when require is shadowed", () => {
  const { add, dep, entry } = fixture();
  writeFileSync(entry, 'import "./outer.cjs"; import "../store/snapshot/node_modules/@scope/lib/index.js";');
  for (const body of ["", 'function fake(module,require) { module.exports = require("@scope/lib"); }']) {
    add("project/outer.cjs", body);
    const { program, fileKeys, failures } = resolveProject(entry, options);
    expect(failures).toEqual([]);
    const key = fileKeys.get(dep)!;
    expect(program.guestFiles?.[key]).toBeUndefined();
    expect(program.files[key]).toContain("__cjs_unsupported___filename");
  }
});

it("names a file beside the code without loading it, and grants no lookups into other packages or ordinary graphs", () => {
  const { dep, entry, add } = fixture();
  const beside = add("store/snapshot/node_modules/@scope/lib/not-imported.js", "throw 42");
  add("store/snapshot/node_modules/near/index.js", "throw 43");
  const resolving = (specifier: string) => {
    writeFileSync(dep, `module.exports=()=>[__filename,require.resolve("${specifier}")];`);
    const graph = resolveProject(entry, options);
    expect(JSON.stringify(graph.program)).not.toMatch(/throw 4/);
    return { graph, text: graph.program.files[graph.fileKeys.get(dep)!] };
  };
  const { graph, text } = resolving("./not-imported.js");
  expect(graph.fileKeys.has(beside)).toBe(false);
  expect(text).toContain('"/.dependencies_/0/node_modules/@scope/lib/not-imported.js"');
  for (const other of ["near", "../../near/index.js"])
    expect(resolving(other).text).toContain("__cjs_unsupported_require_resolve");
  const ordinary = resolveProject(entry, { ...options, privateFs: false });
  expect(ordinary.program.files[ordinary.fileKeys.get(dep)!]).toContain("__cjs_unsupported___filename");
});

it("answers require.resolve with the names of packages that the program holds", async () => {
  const { add, dep, entry, root } = fixture();
  writeFileSync(dep, 'exports.name = require("./other"); exports.own = () => require.resolve("@scope/lib");');
  add("project/node_modules/near/index.js", "throw 42");
  add("store/snapshot/node_modules/unused/index.js", "throw 42");
  symlinkSync(join(root, "store/snapshot/node_modules/unused"), join(root, "project/node_modules/unused"), "dir");
  add(
    "project/names.cjs",
    `const lib = require("@scope/lib");
     exports.package = require.resolve("@scope/lib") + " " + require.resolve("@scope/lib/other");
     exports.own = lib.own();
     exports.near = require.resolve("near");
     exports.unused = () => require.resolve("unused");`,
  );
  writeFileSync(
    entry,
    `import names from "./names.cjs";
     const base = "/.dependencies/0/node_modules/@scope/lib/";
     export function run(): number {
       let refused = 0;
       try { names.unused(); } catch { refused = 1; }
       return (names.package === base + "index.js " + base + "other.js" ? 8 : 0) + (names.own === base + "index.js" ? 4 : 0)
         + (names.near === "/node_modules/near/index.js" ? 2 : 0) + refused;
     }`,
  );
  const result = await compileProject(entry, options);
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(Buffer.from(result.binary).includes(Buffer.from(root))).toBe(false);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  expect((instance.exports.run as () => number)()).toBe(15);
}, 60000);

it("keeps copies distinct and excludes relative imports and unrelated paths", () => {
  const project = join(tmpdir(), "project");
  const dep = (copy: string) => join(tmpdir(), copy, "node_modules", "lib", "a.js");
  const names = new DependencyFilenames();
  names.resolved("lib", dep("first"));
  names.resolved("lib/a", dep("second"));
  names.resolved("../../elsewhere", dep("third"));
  names.resolved("other", dep("fourth"));
  names.assign(project, new Map(["first", "second", "third", "fourth"].map((x) => [dep(x), true])));
  expect([...names.names.values()]).toEqual([
    "/.dependencies/0/node_modules/lib/a.js",
    "/.dependencies/1/node_modules/lib/a.js",
  ]);
});
