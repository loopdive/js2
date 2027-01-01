// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { resolveProject } from "../src/project-resolution.js";
import { compileProjectApart } from "./helpers/child-compile.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-cache-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(file: string, text: string) {
  const name = join(root, file);
  mkdirSync(dirname(name), { recursive: true });
  writeFileSync(name, text);
  return name;
}
const options = {
  target: "standalone",
  environment: "wasi",
  platform: "node",
  besideLinear: true,
  prefer: "quick-build",
  skipSemanticDiagnostics: true,
  emitWat: false,
} as const;

write("item.js", "exports.same = require.cache; exports.initial = module.loaded; exports.ready = 'live';");
write("value.json", '{"n":1}');
write("fail.js", "throw Error('broken');");
write("a.js", 'exports.greeting="hello"; exports.seen=require("./b").greeting;');
write("b.js", 'module.exports = require("./a");');
write("replace.js", "require.cache[__filename] = { exports: 2 }; module.exports = 1;");
write("node_modules/example/index.js", "throw Error('lookup executed code');");

const cjs = write(
  "run.cjs",
  `
"use strict";
const id = "./item";
const key = require.resolve(id);
const marker = {};
console.log("entry", require.cache[__filename] === module, require.main === require.cache[__filename],
  module.id, module.loaded, Object.getPrototypeOf(require.cache) === null);
console.log("empty", key in require.cache);
require.cache[key] = { exports: marker };
let calls = 0;
console.log("replaced", require(id, ++calls) === marker, require("./item.js") === marker, calls);
delete require.cache[key];
const item = require("./item");
const first = require.cache[key];
console.log("loaded", first.loaded, first.filename === key, first.id === key,
  first.exports === item, item.ready, item.initial, item.same === require.cache);
first.exports = 7;
console.log("overwrite", require(id));
delete require.cache[key];
const another = require("./item.js");
console.log("reload", another.ready, another !== item, require.cache[key] !== first);
const data = require("./value.json");
const json = require.resolve("./value.json");
console.log("json", require.cache[json].loaded, require.cache[json].exports === data);
data.n = 23;
console.log("changed", require("./value.json").n);
delete require.cache[json];
console.log("fresh", require("./value.json").n);
const bad = require.resolve("./fail");
for (let i=0; i<2; i++) {
  try { require("./fail"); } catch (e) { console.log("throw", e.message, bad in require.cache); }
}
console.log("cycle", require("./a").seen);
console.log("replace self", require("./replace"), require("./replace"));
const name = "pa" + "th";
const native = require("node:path");
require.cache[name] = { exports: marker };
console.log("builtin", require(name) === marker, require("node:path") === native, require.resolve(name), require.resolve("node:path"));
delete require.cache[name];
console.log("restored", require("path") === native);
console.log("package", require.resolve("example").endsWith("/node_modules/example/index.js"));
`,
);
const esm = write(
  "created.mjs",
  `
import {createRequire as make} from "node:module";
import mod from "./item.js";
const load = make(import.meta.url);
const file = "./item";
const key = load.resolve(file);
console.log("esm", load(key) === mod, load.cache === mod.same, load.cache[key].exports === mod, load.main === undefined);
load.cache[key].exports = { ready: 3 };
console.log("edits", mod.ready, load(file).ready);
delete load.cache[key];
console.log("again", load(file) !== mod, load(file).ready);
try { load("node:unknown"); } catch (e) { console.log("created",e.code); }
try { load.resolve("node:unknown"); } catch (e) { console.log("lookup",e.code); }
`,
);

const errors = write(
  "errors.cjs",
  String.raw`"use strict";
let calls = 0;
let saved;
for (let i=0; i<2; ++i) {
  try { require("node:no-such-js2-builtin"); }
  catch (e) { console.log("load",e.name,e.code,e.message,saved!==e); saved=e; }
}
const unknown = "node:" + "internal/test/binding";
try { require(unknown, ++calls); }
catch (e) { console.log("internal", e.code, e.message, calls); }
try { require.resolve(unknown); }
catch (e) { console.log("lookup",e.code,e.requireStack.length,e.requireStack[0]===__filename,
                        e.message==="Cannot find module '"+unknown+"'\nRequire stack:\n- "+__filename); }
try { require(""); } catch(e) { console.log("empty",e.name,e.code,e.message); }
try { require("a\u0000b"); } catch (e) { console.log("nul", e.code, e.message.includes("a\u0000b")); }
try { require.resolve("ab\u0000"); } catch (e) { console.log("nul lookup", e.code, e.requireStack[0]===__filename); }
try { require("node:node:path"); } catch (e) { console.log("double", e.code); }
try { require("node:"); } catch (e) { console.log("scheme",e.code); }
try { require("missing-js2-package"); } catch (e) { console.log("missing",e.code); }
try { require.resolve("js2-uninstalled-package"); } catch (e) { console.log("package lookup", e.code, e.requireStack.length); }
function shadow(require) { return require("node:unknown"); }
if (false) require("node:unused");
console.log("valid", shadow(id=>id), require("node:path")===require("path"));
`,
);

// #10552. The first owner is an instance. A later call can still use an evicted instance.
const parents = write(
  "parents.cjs",
  `"use strict";
console.log("entry", module.parent === null, module.children.length, Object.hasOwn(module,"parent"));
module.parent = undefined;
console.log("setter", module.parent === undefined);
module.parent = null;
let n = 0;
const read = require("./branch.cjs",++n);
console.log("branch", n, module.children.length, module.children[0].parent === module);
const leaf = require("./leaf.cjs");
console.log("cached", leaf === read, module.children[1].parent === module.children[0], module.children.length);
require("./leaf.cjs");
console.log("once", module.children.length);
module.children.pop();
require("./leaf.cjs");
console.log("reinsert", module.children.length);
read();
delete require.cache[require.resolve("./leaf.cjs")];
const again = require("./leaf.cjs");
console.log("again", again!==read, module.children.length, module.children[2].parent === module);
again();
read();
try { require("./fail.js"); } catch (e) { console.log("failed",e.message,module.children.length); }
require("./value.json");
console.log("json", module.children.length,module.children[3].parent === module);
`,
);
write("branch.cjs", `module.exports = require("./leaf.cjs");`);
write(
  "leaf.cjs",
  String.raw`let previous;
module.exports = function later(module) {
  try { require("./absent"); } catch(e) { show(e,"./absent"); }
  try { require.resolve("node:nowhere"); } catch(e) { show(e,"node:nowhere"); }
  try { require("a\0b"); } catch(e) { show(e,"a\0b"); }
  try { require.resolve("./absent"); } catch(e) { show(e,"./absent"); }
};
function show(e,id) {
 const files=e.requireStack;
 console.log("stack",e.code,files.length,files[0]===__filename,files[files.length-1]===require.main.filename,
   files!==previous,e.message==="Cannot find module '"+id+"'\nRequire stack:\n- "+files.join("\n- "));
 previous=files;
}`,
);

const cycle = write(
  "cycle.cjs",
  `const a = require("./one.cjs");
console.log("cycle", module.parent === null, require.main.children.length,
  a.owner === module, a.next.children[0] === module.children[0], a.next.parent === module.children[0]);`,
);
write("one.cjs", `exports.owner = module.parent; exports.next = require("./two.cjs");`);
write("two.cjs", `require("./one.cjs"); module.exports = module;`);
const lookup = write("lookup.cjs", `require("./indirect.cjs")();`);
write(
  "indirect.cjs",
  `module.exports = () => { try { require.resolve("./no-file"); } catch (e) { console.log("lookup",e.code,e.requireStack.length,e.requireStack[0]===__filename); } };`,
);
const miss = write(
  "load.cjs",
  `try { require("./missing.cjs"); } catch (e) { console.log("load",e.code,e.requireStack.length,e.requireStack[0]===__filename); }
`,
);
const bridge = write(
  "bridge.mjs",
  `import {createRequire} from "node:module";
import direct from "./ordinary.cjs";
const get = createRequire(import.meta.url);
const child = get("./from.cjs");
console.log("esm", direct === undefined, child.parent.filename.endsWith("/bridge.mjs"), child.parent.loaded, child.parent.children[0]===child);
try { get("./indirect.cjs")(); } catch(e) { console.log(e.message); }`,
);
write("ordinary.cjs", `module.exports = module.parent;`);
write("from.cjs", `module.exports = module;`);
write(
  "names.cjs",
  `
  const p = require("node:path");
  const base = p.join(__dirname, "lib", "..");
  let calls = 0;
  function build(...parts) {
    calls++;
    parts.unshift(base);
    return Reflect.apply(p.join, this, parts);
  }
  module.exports = {pick:build, count:() => calls};
`,
);
write("both.js", 'exports.name="file";');
write("both/index.js", 'exports.name="directory";');
const changed = write(
  "changed.cjs",
  `
  const names = require("./names.cjs");
  const read = () => require(names.pick("item"));
  const item = read();
  const original = names.pick;
  names.pick = () => "./both";
  try { require(names.pick("item")); } catch { console.log("caught"); }
  const { pick: saved } = names;
  const alias = names;
  alias["pick"] = () => "./both/";
  console.log("changed", require(saved("item")).name, read().name, require(original("item")) === item);
  console.log("lookup",require.resolve(names.pick("item")) === require.resolve("./both/"));
  Object.assign(names,{pick:()=> "./value.json"});
  console.log("assigned",read().n);
  names.pick = () => JSON.parse('"./both"');
  console.log("parsed",read().name);
  Object.defineProperty(names,"pick",{value:()=> "./absent"});
  try { read(); } catch(e) { console.log("missing",e.code); }
`,
);
const computed = write(
  "computed.cjs",
  `
  const paths = require("./names.cjs");
  const a = require(paths.pick("item"));
  const file = require.resolve("./item");
  console.log("load", a.ready, require(file) === a, paths.count());
  let n = 0;
  const lookup = flag => require((++n, flag) ? "./both" : "./both/", ++n);
  console.log("choice", lookup(false).name, lookup(true).name, n);
  console.log("entry", require(__filename) === module.exports);
  delete require.cache[file];
  console.log("reload", require(paths.pick("item")) !== a, paths.count());
  const get = ok => module.require(ok ? "./value.json" : "./absent");
  console.log("json", get(true).n);
  try { get(false); } catch (e) { console.log("miss", e.code, e.requireStack[0]===__filename); }
  const p=require("node:path");
  console.log("parent",require([__dirname,"both","fake",".."].join(p.sep)).name);
  console.log("resolved", require(p.resolve(__dirname, "both")).name);
  const optional = enabled => require(enabled ? "./item" : "./fail");
  console.log("lazy", optional(true).ready);
`,
);

write("app/package.json", '{"main":""}');
write("app/index.js", "exports.answer=42;");
write("only.js", "throw Error('evaluated a lookup');");
write("bad.json", '{ "unfinished": ');
write("bom.json", '\uFEFF{"__proto__":9,"value":7}');
for (const name of ["left/item.js", "right/item.js", "left/node_modules/dep/index.js"])
  write(name, 'throw Error("executed")');
const search = write(
  "search.cjs",
  `
const options = {paths:[__dirname+"/app"]};
const key = require.resolve("./index.js",options);
console.log("nested",key.endsWith("/app/index.js"),key in require.cache,require(require.resolve("./index.js",options)).answer,key in require.cache);
const left = __dirname + "/left";
const right = __dirname + "/right";
let count = 0;
const choose=(first)=>require.resolve("./item",{paths:[(++count,first)?left:right,right]});
console.log("lookup",choose(true).endsWith("/left/item.js"),choose(false).endsWith("/right/item.js"),count);
const id=require.resolve("dep",{paths:[left]});
console.log("pkg",id.endsWith("/left/node_modules/dep/index.js"),id in require.cache);
const list=require.resolve.paths("dep");
list.unshift(left);
const fromList=require.resolve("dep",{paths:list});
console.log("mutable",fromList===id,fromList in require.cache);
list.shift();
console.log("dirs",require.resolve.paths("dep")[0].endsWith("/node_modules"),require.resolve.paths("node:fs")===null,require.resolve.paths("./item")[0]===__dirname);
try{require.resolve("./item",{paths:[]})}catch(e){console.log("miss",e.code,e.requireStack[0]===__filename)}
try{require.resolve(".",{paths:[1]})}catch(e){console.log("invalid",e.name,e.code)}
`,
);
const searchEs = write(
  "search.mjs",
  `
import {createRequire} from "node:module";
const get = createRequire(import.meta.url);
const file=get.resolve("./item",{paths:[import.meta.dirname+"/left"]});
console.log("created",file.endsWith("/left/item.js"), get.resolve.paths("fs")===null);
`,
);
const dynamicLookup = write(
  "dynamic-lookup.cjs",
  `
  const paths=require("./names.cjs");
  const key=require.resolve(paths.pick("app"));
  console.log("lookup",key.endsWith("/app/index.js"),paths.count(),key in require.cache,module.children.length);
  console.log("nested",require(require.resolve(paths.pick("app"))).answer,require(key).answer,paths.count());
  console.log("only",require.resolve(paths.pick("only.js")).endsWith("/only.js"));
  function read(x){return require(x).name}
  console.log("passed",read("./both"),read("./both/"));
  let n=0;
  const lookup = yes => require.resolve((++n,yes) ? "./app" : "./bad.json");
  console.log("choice", lookup(true)===key, lookup(false).endsWith("/bad.json"),n);
  try { require.resolve(paths.pick("absent")); }
  catch(e){console.log("miss",e.code,e.requireStack[0]===__filename,e.message.includes("absent"));}
`,
);
const brokenJson = write(
  "syntax.cjs",
  `const key = require.resolve("./bad.json");
const initial = module.children.length;
let previous;
for(let i=0;i<2;++i){
  try { require("./bad.json"); }
  catch(e) {console.log("json",e.name,e instanceof SyntaxError,e !== previous,
    e.message.startsWith(key + ": "), !(key in require.cache),module.children.length===initial); previous=e;}
}
const v=require("./bom.json");console.log("bom",v.value,v.__proto__,v===require("./bom.json"));
`,
);
const createdLookup = write(
  "lookup.mjs",
  `import {createRequire} from "node:module";
const load=createRequire(import.meta.url);
let n=0;
const key=load.resolve((++n,true)?"./app":"./bad.json");
console.log("created", n, key.endsWith("/app/index.js"), key in load.cache,load(key).answer);
`,
);

write(
  "module-info.cjs",
  `
const M = require("node:module");
console.log("registry",M===require("module"), M===M.Module, M.isBuiltin("fs"), M.isBuiltin("node:test"),M.isBuiltin("test"),M.isBuiltin("node:node:fs"), M.isBuiltin(null));
console.log("public", Object.isFrozen(M.builtinModules), M.builtinModules.includes("node:test"), !M.builtinModules.some(id => id.startsWith("internal/")), M.constants.compileCacheStatus.DISABLED);
console.log("paths", M._nodeModulePaths("/one/node_modules/two").join("|"));
module.exports=M;
`,
);
it("shares node:module across ES and CommonJS imports on both WASI backends", async () => {
  const entry = write(
    "module-info.mjs",
    `
import Module, { builtinModules, isBuiltin } from "node:module";
import cjs from "./module-info.cjs";
console.log("exports",Module===cjs, isBuiltin("fs"), isBuiltin("node:test"),isBuiltin("test"),isBuiltin(1),builtinModules === cjs.builtinModules);
`,
  );
  const native = execFileSync(process.execPath, [entry], { encoding: "utf8" });
  expect(native).toContain("exports true true true false false true");
  const result = await compileProjectApart(entry, options);
  expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
  for (const { binary } of [result, result.linear!]) expect(printed(binary)).toBe(native);
}, 600_000);

it.each([
  [search, "invalid TypeError ERR_INVALID_ARG_TYPE"],
  [searchEs, "created true true"],
  [dynamicLookup, "lookup true 1 false 1"],
  [brokenJson, "json SyntaxError true true true true true"],
  [createdLookup, "created 1 true false 42"],
  [computed, "choice directory file 4"],
  [changed, "changed file directory true"],
  [parents, "stack MODULE_NOT_FOUND 3 true true true true"],
  [cycle, "cycle true 1 true true true"],
  [miss, "load MODULE_NOT_FOUND 1 true"],
  [lookup, "lookup MODULE_NOT_FOUND 2 true"],
  [bridge, "esm true true false true"],
  [cjs, "builtin true true path node:path"],
  [esm, "esm true true true true"],
  [errors, "lookup MODULE_NOT_FOUND 1 true true"],
] as const)(
  "loads CommonJS modules in %s as in Node",
  async (entry, marker) => {
    const native = execFileSync(process.execPath, [entry], { encoding: "utf8" });
    expect(native).toContain(marker);
    const graph = resolveProject(entry, options);
    expect(graph.failures).toEqual([]);
    expect(graph.fileKeys.has(join(root, "node_modules/example/index.js"))).toBe(false);
    expect(graph.fileKeys.has(join(root, "only.js"))).toBe(false);
    expect(graph.fileKeys.has(join(root, "left/item.js"))).toBe(false);
    expect(graph.fileKeys.has(join(root, "left/node_modules/dep/index.js"))).toBe(false);
    await yieldToRpc();
    const result = await compileProject(entry, options);
    expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
    for (const { binary } of [result, result.linear!]) {
      expect(Buffer.from(binary).includes(Buffer.from(root))).toBe(false);
      expect(printed(binary)).toBe(native);
    }
  },
  420_000,
);

it("stops if a replacement returns a path outside the linked candidates", async () => {
  const file = write(
    "unknown-replacement.cjs",
    `
    const names = require("./names.cjs");
    let runtimeName = '"./both"';
    names.pick = () => JSON.parse(runtimeName);
    try { require(names.pick("item")); } catch { console.log("caught"); }
  `,
  );
  const result = await compileProject(file, options);
  expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
  for (const { binary } of [result, result.linear!])
    expect(() => printed(binary)).toThrow(/exit code 1: .*computed require/);
}, 420_000);

it("keeps writes to a shadowed name and to a different module out of a builder's candidates", () => {
  write("unrelated.cjs", "module.exports = {};");
  const file = write(
    "shadow.cjs",
    `
    const names = require("./names.cjs");
    const other = require("./unrelated.cjs");
    other.pick = () => "./both/";
    function edit(names) { names.pick = () => "./both"; }
    edit({});
    require(names.pick("item"));
  `,
  );
  const { fileKeys } = resolveProject(file, options);
  expect(fileKeys.has(join(root, "item.js"))).toBe(true);
  for (const other of ["both.js", "both/index.js"]) expect(fileKeys.has(join(root, other))).toBe(false);
});

it("collects return paths from the builder itself with the right lexical bindings", () => {
  const file = write(
    "returns.cjs",
    `
    function pick(name) {
      switch (name) {
        case "only": {
          const name = "item";
          return "./" + name;
        }
        case "dir":
          return "./both/";
      }
      function nested(){return "./both"}
      return "./value.json";
    }
    function join(...parts) { parts.unshift("."); return parts.join("/"); }
    require(pick("only"));
    require(join("a.js"));
  `,
  );
  const { fileKeys } = resolveProject(file, options);
  for (const id of ["item.js", "both/index.js", "value.json", "a.js"])
    expect(fileKeys.has(join(root, id)), id).toBe(true);
  for (const id of ["both.js", "only.js"]) expect(fileKeys.has(join(root, id)), id).toBe(false);
});

it("does not link unbounded, shadowed, external or recursive requests", () => {
  for (const body of [
    "require(process.argv[2])",
    "require(JSON.parse(process.argv[2]))",
    "const JSON = fake;require(JSON.parse('\"./item\"'))",
    "require(JSON.parse('\"./item\"',revive))",
    'const registry = {get load(){return "./item"}};require(registry.load)',
    'const table = {load:"./item", ...extra};require(table.load)',
    'const table = ["./item",...extra];require(table[0])',
    'const table = {load:"./item",bad:unknown};require(table[key])',
    'const table = {load:"./item"}; function f(table){require(table.load)}',
    "const table = " + JSON.stringify(Array(65).fill("./item")) + ";require(table[key])",
    'function get(id){return require(id)} get("./item"); exports.get=get;',
    'function get(id){return require.resolve(id)} get("./item"); get(x);',
    'function get(id){return require(id)} get("./item"); get(...list);',
    'require.resolve(true?"./item":"./both",{paths:unknown})',
    "require.resolve.paths(unknown)",
    'function f(require) {require(true ? "./item" : "./both")}',
    'function f(__dirname) {require(__dirname + "/item")}',
    "function loop() { return loop() } require(loop())",
    'function pick(){return "./item"} function run(pick){require(pick())}',
    'require(true ? "./item" : "../outside")',
    'let id = "./item";require(id)',
    'require(true ? "./item" : process.argv[2])',
    "function large(...p){" + "p.push(...p);".repeat(18) + 'return p.join("")}require(large("./item"))',
    "require(" + Array(7).fill('(x ? "a" : "b")').join("+") + ")",
  ]) {
    const { program, fileKeys } = resolveProject(write("bounded.cjs", body), options);
    expect(Object.values(program.files).join("\n"), body).not.toContain("function unlinked(");
    expect(fileKeys.has(join(root, "item.js")), body).toBe(false);
  }
});

it("keeps module records compatible with the compact HTTP server", () => {
  const file = write(
    "lean.cjs",
    'const {createServer} = require("node:http"); console.log(module.parent, module.children.length);',
  );
  const { program } = resolveProject(file, options);
  const linked = (extra: Record<string, string>) =>
    Object.keys(
      joinNodeModules({ ...program, files: { ...program.files, ...extra } }, { provided: providedModule }).files,
    );
  const files = linked({ "./lib/bad.json": "{" });
  expect(files).toContain(moduleFile("lean/http"));
  expect(files).toContain(moduleFile("lean/buffer"));
  expect(linked({ "./other.js": "response.writable;" })).not.toContain(moduleFile("lean/http"));
});

it("keeps native addons and blocked package exports distinct from missing files", () => {
  write("addon.node", "");
  write("node_modules/sealed/package.json", '{"exports":{".":"./index.js"}}');
  write("node_modules/sealed/private.js", "throw Error('private')");
  const file = write("unsupported.cjs", 'require.resolve("./addon.node");require.resolve("sealed/private");');
  const { program } = resolveProject(file, options);
  // A deferred package error moves the entry body into its CommonJS wrapper.
  const linked = Object.values(program.files).join("\n");
  expect(linked).toContain("js2-unsupported:require.resolve");
  expect(linked).toContain('unsupported_require_resolve("./addon.node")');
  expect(linked).toContain('.mappedMissing("sealed/private",');
  expect(linked).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
  expect(linked).not.toContain("throw Error('private')");
  expect(linked).not.toContain(root);
});

it("does not install a cache for a lexical require or a non-command", () => {
  const local = write(
    "local.cjs",
    "function read(require,module) { return require.cache + module.parent + module.children; } console.log(read({cache: 1},{parent:2,children:3}));",
  );
  for (const graph of [
    resolveProject(local, options),
    resolveProject(cjs, { target: "standalone" }),
    resolveProject(cjs, { ...options, platform: "web" }),
  ]) {
    expect(Object.values(graph.program.files).join("\n")).not.toContain('from "cjs:cache"');
  }
});
it("removes a fully linked creator without dropping other module imports", () => {
  const linked = (source: string) => {
    const { program } = resolveProject(write("namespace.mjs", source), options);
    return program.files[program.entry];
  };
  const make = 'import * as Module from "node:module"; const load = Module.createRequire(import.meta.url);';
  expect(linked(make + "console.log(load.cache);")).not.toContain("node:module");
  expect(linked(make + "console.log(load.cache, Module.builtinModules);")).toContain("node:module");
  expect(
    linked(
      'import { createRequire, isBuiltin } from "node:module"; const load = createRequire(import.meta.url); console.log(load.cache, isBuiltin("fs"));',
    ),
  ).toContain("node:module");
});

it("keeps mutable names, shadowed constants and reads before initialization unresolved", () => {
  const file = write(
    "unknown.cjs",
    `
    let x = "./item";
    require.resolve(x);
    const y = "./item";
    function read(y) { return require.resolve(y); }
    require.resolve(z);
    const z = "./item";
  `,
  );
  const { program } = resolveProject(file, options);
  expect(program.files[program.entry]).toContain("require.resolve(x)");
  expect(program.files[program.entry]).toContain("require.resolve(y)");
  expect(program.files[program.entry]).toContain("require.resolve(z)");
});
