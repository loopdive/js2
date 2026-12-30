// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { nodeCommandsApart } from "./helpers/child-compile.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { runCommand } from "../src/threads.js";
import { resolveProject } from "../src/project-resolution.js";

beforeEach(yieldToRpc);
const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-created-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
for (const name of ["left", "right"]) {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "value.cjs"), `module.exports = { where:"${name}", parent: module.parent };`);
}

it("creates independent parents sharing the command cache", { timeout: 180000 }, async () => {
  writeFileSync(
    join(root, "entry.cjs"),
    `
    const {createRequire: make} = require("node:module");
    const a = make("/left/virtual.cjs");
    const b = make("file:///right/");
    if (a.cache !== require.cache || b.main !== require.main) throw Error("registry");
    if (a.resolve("./value.cjs") !== "/left/value.cjs" || a.cache["/left/value.cjs"]) throw Error("eager");
    if (a.resolve.paths("./value.cjs")[0] !== "/left" || a.resolve.paths("fs") !== null) throw Error("paths");
    if (a.resolve("./value.cjs", {paths:["/right"]}) !== "/right/value.cjs") throw Error("options");
    let invalid = false;
    try { make("./relative"); } catch (e) { invalid = e instanceof TypeError && e.code === "ERR_INVALID_ARG_VALUE"; }
    if (!invalid) throw Error("bad address");
    const left = a("./value.cjs");
    const right = b("./value.cjs");
    if (left.where !== "left" || right.where !== "right") throw Error("wrong base");
    if (left !== require("./left/value.cjs") || left.parent.filename !== "/left/virtual.cjs" ||
        right.parent.filename !== "/right/noop.js" || a.cache["/left/virtual.cjs"]) throw Error("parent");
    try { b("./absent"); } catch (e) {
      if (e.code === "MODULE_NOT_FOUND" && e.requireStack[0] === "/right/noop.js") process.exitCode = 17;
    }
  `,
  );
  const programs = await nodeCommands(root, "entry.cjs", []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(17);
});

async function compareCreated(file: string, status: number, source: string) {
  const entry = join(root, file);
  writeFileSync(entry, source);
  const native = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(status);
  const programs = await nodeCommands(root, file, []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(native.status);
}

it("links exported require functions to their own parents through a barrel", { timeout: 240000 }, async () => {
  writeFileSync(
    join(root, "left/load.mjs"),
    `
    import {createRequire} from "node:module";
    export const load=createRequire(import.meta.url);
    export const find=load.resolve;
    export const paths=find.paths;
  `,
  );
  writeFileSync(join(root, "left/index.mjs"), 'export {load as default, find, paths} from "./load.mjs";');
  await compareCreated(
    "right/load.mjs",
    41,
    `
    import get, {find, paths} from "../left/index.mjs";
    import process from "node:process";
    const name="./value.cjs";
    const id=find(name);
    if(get.cache[id] || paths(name)[0] + "/value.cjs" !== id)throw Error("lookup");
    const value=get(id);
    if(value.where==="left" && value===get(name) && value.parent.filename.endsWith("/left/load.mjs"))
      process.exitCode=41;
  `,
  );
});

it("links exported require functions from CommonJS with a shared cache", { timeout: 240000 }, async () => {
  writeFileSync(join(root, "left/direct.cjs"), 'module.exports=require("node:module").createRequire(__filename);');
  writeFileSync(join(root, "left/re-export.cjs"), 'exports.load=require("./direct.cjs");');
  await compareCreated(
    "right/get.cjs",
    43,
    `
    const {load:get}=require("../left/re-export.cjs");
    const name="./value.cjs";
    if(get.cache!==require.cache || get.cache[get.resolve(name)]) throw Error("cache");
    const value=get(name);
    if(value.where==="left" && value===require("../left/value.cjs") && value.parent.filename.endsWith("/left/direct.cjs"))
      process.exitCode=43;
  `,
  );
});

it("links exported require functions only at unshadowed calls", () => {
  writeFileSync(
    join(root, "left/namespace.mjs"),
    'import {createRequire} from "node:module";export default createRequire(import.meta.url);',
  );
  const entry = join(root, "right/namespace.mjs");
  const unrelated = join(root, "left/unrelated.cjs");
  writeFileSync(unrelated, "throw Error('wrong link')");
  writeFileSync(
    entry,
    `
    import * as ns from "../left/namespace.mjs";
    function f(ns){return ns.default("./unrelated.cjs")}
    ns.default("./value.cjs");
  `,
  );
  const { fileKeys, failures } = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(failures).toEqual([]);
  expect(fileKeys.has(join(root, "left/value.cjs"))).toBe(true);
  expect(fileKeys.has(join(root, "right/value.cjs"))).toBe(false);
  expect(fileKeys.has(unrelated)).toBe(false);
});

it("links exported require functions to the real wrapper record", { timeout: 240000 }, async () => {
  writeFileSync(join(root, "left/wrapper.cjs"), "exports.require=require;");
  await compareCreated(
    "right/wrapper.cjs",
    47,
    `
    const {require:load}=require("../left/wrapper.cjs");
    const file=__filename.split("/").pop().replace("wrapper","value");
    const id=load.resolve("./"+file);
    if(load.cache!==require.cache || load.cache[id] || load.main!==require.main)throw Error("eager");
    const parent=load.cache[require.resolve("../left/wrapper.cjs")];
    const value=load("./"+file);
    if(value.parent!==parent || value.where!=="left" || parent.children[0]!==load.cache[id])throw Error("wrong owner");
    try{load("./missing.cjs")}catch(error){
      if(error.code==="MODULE_NOT_FOUND" && error.requireStack[0]===parent.filename)process.exitCode=47;
    }
  `,
  );
});

it("keeps the original base for extracted methods and nested lookups", { timeout: 240000 }, async () => {
  for (const dir of ["left", "right"]) writeFileSync(join(root, dir, "only.cjs"), `module.exports = "${dir}";`);
  await compareCreated(
    "aliases.mjs",
    31,
    `
    import {createRequire as make} from "node:module";
    import process from "node:process";
    const local = make(import.meta.url);
    const left = make(import.meta.dirname + "/left/");
    const right = make(import.meta.dirname + "/right/parent.cjs");
    const get = local;
    const {resolve: locate} = left;
    const {paths: list} = locate;
    const dirs = list("./value.cjs");
    const file = locate("./value.cjs", {paths:dirs});
    if (get.cache[file]) throw Error("lookup evaluated the file");
    const directory = import.meta.dirname === "/" ? "/left" : import.meta.dirname + "/left";
    if (dirs[0] !== directory || file !== directory + "/value.cjs") throw Error("wrong paths");
    function forward(load) { return read(load); }
    const read = fn => fn("./only.cjs");
    if (locate("./only.cjs", {paths:[dirs[0]]}) !== directory + "/only.cjs") throw Error("indexed path");
    const value = get(file);
    if (forward(left) !== "left" || forward(right) !== "right") throw Error("passed require");
    const request = (resolve, id) => resolve(id);
    if (get(request(right.resolve, "./only.cjs")) !== "right") throw Error("passed resolve");
    if (value.where !== "left" || value !== left("./value.cjs")) throw Error("cache");
    const other = right["resolve"];
    if (get(other("./value.cjs")).where !== "right" || value === right("./value.cjs")) throw Error("parent");
    if (list("fs") !== null || get === make(import.meta.url)) throw Error("identity");
    process.exitCode = 31;
  `,
  );
});

it("validates the argument at the call site of a created require", { timeout: 180000 }, async () => {
  await compareCreated(
    "invalid-request.cjs",
    32,
    `
    const {createRequire}=require("node:module");
    const r=createRequire(__filename);
    const alias=r;
    const locate=alias.resolve;
    const paths=locate.paths;
    let count=0;
    function check(fn, name, suffix) {
      try {fn()} catch (e) {
        if (e instanceof TypeError && e.code==="ERR_INVALID_ARG_TYPE" &&
          e.message==='The "' + name + '" argument must be of type string. Received ' + suffix) count++;
      }
    }
    check(()=>alias(null),"id","null");
    check(()=>locate(false,{paths:[]}),"request","type boolean (false)");
    check(()=>paths(),"request","undefined");
    if(count===3)process.exitCode=32;
  `,
  );
});

it("keeps shadowed and mutable aliases out of a created require's load set", () => {
  const entry = join(root, "local-alias.cjs");
  writeFileSync(
    entry,
    `
    const r=require("module").createRequire("/left/");
    const alias=r;
    const {resolve:find}=alias;
    find("./value.cjs");
    function shadow(alias){return alias("./value.cjs")}
    let other=r;
    other=()=>0;
    other("./value.cjs");
  `,
  );
  const { fileKeys, failures } = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(failures).toEqual([]);
  expect(fileKeys.has(entry)).toBe(true);
  expect(fileKeys.has(join(root, "left/value.cjs"))).toBe(false);
});

it("resolves each computed request at the selected address", { timeout: 180000 }, async () => {
  writeFileSync(
    join(root, "choose.cjs"),
    `
    let reads = 0;
    function choose(right) {
      const load = require("node:module").createRequire((++reads && right) ? "/right/" : "/left/");
      const id = "./value" + ".cjs";
      return load(id).where;
    }
    if (choose(false) !== "left" || choose(true) !== "right" || reads !== 2) throw Error("choice");
    process.exitCode = 18;
  `,
  );
  for (const { binary, command } of await nodeCommands(root, "choose.cjs", []))
    expect(runCommand(binary, command)).toBe(18);
});

it("links a re-exported createRequire at the caller's address", { timeout: 300000 }, async () => {
  writeFileSync(
    join(root, "left/helper.mjs"),
    `
    import {createRequire as make} from "module";
    const load = make(import.meta.url);
    export const local = load("./value.cjs");
    export { make as fromFile };
  `,
  );
  writeFileSync(
    join(root, "right/entry.mjs"),
    `
    import process from "node:process";
    import {fromFile as make, local} from "../left/helper.mjs";
    import * as helper from "../left/helper.mjs";
    const load = make(import.meta.url);
    const other = helper.fromFile("/left/another.cjs");
    function shadow(make) { return make("/absent/")("ignored"); }
    if (shadow(() => () => 1)!==1 || make !== helper.fromFile) throw Error("binding");
    if (load.resolve("./value.cjs") !== "/right/value.cjs") throw Error("address");
    if (local.where !== "left" || load("./value.cjs").where !== "right") throw Error("parent");
    if (other("./value.cjs") !== local || other.cache !== load.cache) throw Error("cache");
    process.exitCode = 19;
  `,
  );
  const programs = await nodeCommands(root, "right/entry.mjs", []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(19);
});

it("tracks createRequire across named, star and local re-exports", { timeout: 240000 }, async () => {
  writeFileSync(join(root, "origin.mjs"), 'export { createRequire as fromFile } from "node:module";');
  writeFileSync(join(root, "barrel.mjs"), 'export { fromFile as make } from "./origin.mjs";');
  writeFileSync(join(root, "all.mjs"), 'export * from "./barrel.mjs";');
  writeFileSync(join(root, "bridge.mjs"), 'import { make as local } from "./all.mjs"; export default local;');
  const entry = join(root, "right/chain.mjs");
  writeFileSync(
    entry,
    `
    import process from "node:process";
    import make from "../bridge.mjs";
    import * as barrel from "../all.mjs";
    const require = make(import.meta.url);
    const sibling = barrel.make(import.meta.filename);
    if (require.cache[require.resolve("./value.cjs")]) throw Error("eager");
    const right = require("./value.cjs");
    if (make !== barrel.make || right.where !== "right") throw Error("binding");
    if (require.resolve("./value.cjs") !== sibling.resolve("./value.cjs")) throw Error("address");
    if (sibling("./value.cjs") !== right || require.cache !== sibling.cache) throw Error("cache");
    process.exitCode = 20;
  `,
  );
  const native = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(20);
  const programs = await nodeCommands(root, "right/chain.mjs", []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(native.status);
});

it("follows cyclic star exports without linking shadowed or default bindings", () => {
  writeFileSync(
    join(root, "origin-cycle.mjs"),
    'export { createRequire as make, createRequire as hidden, createRequire as default } from "module";',
  );
  writeFileSync(
    join(root, "a.mjs"),
    'export * from "./b.mjs"; export * from "./origin-cycle.mjs"; export const hidden = () => () => 1;',
  );
  writeFileSync(join(root, "b.mjs"), 'export * from "./a.mjs";');
  const entry = join(root, "cycle.mjs");
  const actual = join(root, "actual.cjs");
  const unrelated = join(root, "unrelated.cjs");
  writeFileSync(actual, "module.exports = 37;");
  writeFileSync(unrelated, "throw Error('wrong link');");
  writeFileSync(
    entry,
    `
    import * as ns from "./b.mjs";
    const load = ns.make(import.meta.url);
    const hide = ns.hidden(import.meta.url);
    const nope = ns.default?.(import.meta.url);
    if (load("./actual.cjs") !== 37 || hide("./unrelated.cjs") !== 1 || nope) throw Error("star");
    if (nope) nope("./unrelated.cjs");
  `,
  );
  const native = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(0);
  const project = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(project.failures).toEqual([]);
  expect(project.fileKeys.has(actual)).toBe(true);
  expect(project.fileKeys.has(unrelated)).toBe(false);
});

it("retains other builtin members when splitting mixed imports and exports", () => {
  const helper = join(root, "mixed.mjs");
  const entry = join(root, "use-mixed.mjs");
  writeFileSync(
    helper,
    `
    import {createRequire as make, isBuiltin} from "module";
    export { createRequire as read, builtinModules } from "node:module";
    export { make, isBuiltin };
  `,
  );
  writeFileSync(
    entry,
    `
    import {make, read, isBuiltin, builtinModules} from "./mixed.mjs";
    if(!isBuiltin("fs") || !builtinModules.includes("fs") || make!==read) throw Error("binding");
    const a=make(import.meta.url);
    const b=read(import.meta.url);
    if(a("./left/value.cjs").where!=="left" || b("./right/value.cjs").where!=="right")throw Error("path");
  `,
  );
  const native = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(0);
  const { program, fileKeys, failures } = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(failures).toEqual([]);
  const text = program.files[fileKeys.get(helper)!];
  expect(text).toContain('import { isBuiltin } from "module";');
  expect(text).toContain('export { builtinModules } from "node:module";');
  expect(fileKeys.has(join(root, "left/value.cjs"))).toBe(true);
  expect(fileKeys.has(join(root, "right/value.cjs"))).toBe(true);
});

it("normalizes URL objects with Node before selecting a linked parent", { timeout: 1200000 }, async () => {
  const dir = join(root, "文 # ?");
  mkdirSync(dir);
  writeFileSync(join(dir, "dep.cjs"), "module.exports={ parent:module.parent.filename };");
  const entry = join(root, "objects.mjs");
  writeFileSync(
    entry,
    `
    import process from "node:process";
    import {createRequire as make} from "node:module";
    import {URL as Address, pathToFileURL as fromPath, fileURLToPath as toPath} from "node:url";
    const base = new Address("./%E6%96%87%20%23%20%3F/file.mjs?query#fragment",import.meta.url);
    const load=make(base);
    const other=make(fromPath(toPath(base)));
    const directory=make(new URL(".",base));
    if(load.cache[load.resolve("./dep.cjs")])throw Error("eager");
    const dep=load("./dep.cjs");
    if(dep.parent!==toPath(base) || dep!==other("./dep.cjs") || dep!==directory("./dep.cjs"))throw Error("cache");
    const invalid=[{}, undefined, null, 2, new URL("https://example.org/"), new URL("file:///bad%2Fname")];
    for(const value of invalid) {
      let caught=false;
      try{make(value);}catch(e){caught=e instanceof TypeError && e.code==="ERR_INVALID_ARG_VALUE";}
      if(!caught)throw Error("invalid");
    }
    process.exitCode=26;
  `,
  );
  const native = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(26);
  const programs = await nodeCommandsApart(root, "objects.mjs", []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(native.status);
});

it("does not infer URL objects from shadowed constructors or path helpers", () => {
  const entry = join(root, "shadow-url.mjs");
  writeFileSync(
    entry,
    `
    import {createRequire} from "module";
    import {pathToFileURL} from "url";
    function f(URL,pathToFileURL){
      const a=createRequire(new URL("file:///left/base.mjs"));
      const b=createRequire(pathToFileURL("/right/base.mjs"));
      a("./value.cjs");
      b("./value.cjs");
    }
  `,
  );
  const { fileKeys, failures } = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(failures).toEqual([]);
  expect(fileKeys.has(join(root, "left/value.cjs"))).toBe(false);
  expect(fileKeys.has(join(root, "right/value.cjs"))).toBe(false);
});

it("keeps a shadowed require local", () => {
  const entry = join(root, "shadow.cjs");
  writeFileSync(
    entry,
    'function f(require){ const {createRequire} = require("node:module"); return createRequire("/left/")("./value.cjs"); } module.exports=f;',
  );
  const project = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
  expect(project.failures).toEqual([]);
  expect([...project.fileKeys.keys()]).not.toContain(join(root, "left/value.cjs"));
  expect(Object.values(project.program.files).join("\n")).not.toContain("__cjs_makeRequire");
});

it.skipIf(!process.allowedNodeEnvironmentFlags.has("--experimental-package-map"))(
  "uses eval cwd and the map of the synthetic parent",
  { timeout: 900000 },
  async () => {
    writeFileSync(join(root, "base.cjs"), "module.exports=1;");
    writeFileSync(
      join(root, "map.json"),
      JSON.stringify({
        packages: {
          outer: { url: "./left", dependencies: {} },
          inner: { url: "./right", dependencies: { dep: "value", bad: "absent" } },
          value: { url: "./value" },
        },
      }),
    );
    mkdirSync(join(root, "value"));
    writeFileSync(join(root, "value/index.js"), "module.exports = 29;");
    const source = `
    const make = require("node:module").createRequire;
    const load = make(process.cwd() + "/../right/base.cjs");
    if (load.resolve("dep") !== "/value/index.js") throw Error("resolve");
    let rejected = false;
    try { load("bad"); } catch (e) { rejected = e.code === "ERR_PACKAGE_MAP_KEY_NOT_FOUND"; }
    if (!rejected) throw Error("map error");
    try { load("unmapped"); } catch(e) { if(e.code === "MODULE_NOT_FOUND") process.exitCode = load("dep"); }
  `;
    const child = {
      cwd: "/left",
      execArgv: ["--no-warnings", "--experimental-package-map", "/map.json", "-e", source],
    };
    const programs = await nodeCommandsApart(root, "base.cjs", [child]);
    for (const { command } of programs) {
      const binary = command.childEvaluations[0]!.binary;
      expect(
        runCommand(binary, {
          args: ["[eval]"],
          env: { JS2_WASI_EXEC_PATH: "/bin/js2", JS2_WASI_EVAL: JSON.stringify(child) },
        }),
      ).toBe(29);
    }
  },
);

it.each([
  ["named.mjs", 'import {createRequire as make} from "node:module"; const get=make("/left/");'],
  ["namespace.mjs", 'import * as Module from "node:module"; const get=Module.createRequire("/left/");'],
  ["module.cjs", 'const Module=require("module"); const get=Module.createRequire("/left/");'],
])("loads a sibling of a synthetic parent in %s", { timeout: 180000 }, async (entry, binding) => {
  writeFileSync(
    join(root, entry),
    binding +
      `
    if (get("./value.cjs").where!=="left" || get.resolve("./value.cjs")!=="/left/value.cjs") throw Error("base");
    process.exitCode = 25;
  `,
  );
  for (const { binary, command } of await nodeCommands(root, entry, [])) expect(runCommand(binary, command)).toBe(25);
});
