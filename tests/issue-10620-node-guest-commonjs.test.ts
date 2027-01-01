// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ModuleResolver } from "../src/resolve.ts";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";
import { compileProjectApart } from "./helpers/child-compile.js";

const temporary: string[] = [];
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-cjs-copy-")));
  temporary.push(root);
  return root;
}

it("rejects escaping paths and incomplete CommonJS wrappers before compilation", () => {
  const dir = temp();
  const root = join(dir, "root");
  mkdirSync(root);
  const entry = join(root, "main.cjs");
  writeFileSync(entry, "require(process.argv[2])");
  writeFileSync(join(dir, "other.js"), "module.exports=1;");
  symlinkSync("../other.js", join(root, "link.js"));
  writeFileSync(join(root, "bad.js"), "}; const injected = function(){");
  writeFileSync(join(root, "bad.mjs"), "export const x=1;export {x};");
  writeFileSync(join(root, "bad-attributes.mjs"), 'import "./value.json" with {type:"json", "type":"json"};');
  for (const name of ["link.js", "../other.js", "bad.js", "bad.mjs", "bad-attributes.mjs"]) {
    const { failures } = resolveProject(entry, {
      target: "wasi",
      resolve: { projectRoot: root, guestCommonJs: [name] },
    });
    expect(failures[0]?.message).toMatch(
      /inside the project|Invalid CommonJS wrapper|Duplicate export x|Duplicate import attribute type/,
    );
  }
});

it("keeps dynamic JSON probes separate from static resolution diagnostics", () => {
  const root = temp();
  const entry = join(root, "main.cjs");
  const resolver = new ModuleResolver(root, { target: "wasi" });
  expect(resolver.hasImportTarget("./missing.json", entry)).toBe(false);
  expect(resolver.getDiagnostics()).toEqual([]);
  expect(resolver.resolve("./missing.json", entry)).toBeNull();
  expect(resolver.getDiagnostics()[0]?.message).toMatch(/Static JSON require .*missing\.json.*file not found/);
});

const modules = {
  "pending-leaf.mjs": "export const mark={};",
  "pending-root.mjs": 'export {mark} from "./pending-leaf.mjs";',
  "mixed-start.cjs": `require("./mixed-entry.mjs");`,
  "mixed-entry.mjs": `import "./mixed-back.cjs";`,
  "mixed-back.cjs": `require("./mixed-entry.mjs");`,
  "reverse.cjs": `require("./reverse.mjs");`,
  "reverse.mjs": `import "./reverse.cjs";`,
  "through.mjs": `import "./through.cjs";`,
  "through.cjs": `require("./return.mjs");`,
  "return.mjs": `import "./through.mjs";`,
  "dynamic.mjs": `import "./dyn-back.cjs";`,
  "dyn-back.cjs": `require("./dynamic.mjs");`,
  "recovered.mjs": `import probe from "./catch.cjs";export const value=probe;`,
  "catch.cjs": `const id=require.resolve("./recovered.mjs");
let caught;
try {require(id);} catch(error){caught=error;}
if(caught?.code!=="ERR_REQUIRE_CYCLE_MODULE")throw Error("uncaught cycle");
module.exports=id;`,
  "state.mjs": `export let count=0;
 export function increment(){count++;}
 export const load=id=>import(id);
 export default import.meta.filename;`,
  "a.mjs": `export * from "./state.mjs";
 export const distinct=7;
 export * from "./loop.mjs";`,
  "loop.mjs": `export * from "./a.mjs";export const viaLoop=1;`,
  "b.mjs": `import {count as n} from "./state.mjs";
 export {n as count};export const distinct=7;`,
  "all.mjs": `export * from "./a.mjs";export * from "./b.mjs";`,
  "explicit.mjs": `export * from "./a.mjs";export * from "./b.mjs";
 export const distinct=8;`,
  "relay.mjs": `export * from "./all.mjs";`,
  "clash.mjs": `import "./side.mjs";import {distinct} from "./relay.mjs";`,
  "original.cjs": `exports.name="cjs";exports["not"+"Static"]=1;`,
  "proxy.cjs": `module.exports=require("./original.cjs");`,
  "common.mjs": `export * from "./proxy.cjs";`,
  "inspect.mjs": `import * as ns from "./common.mjs";export const keys=Object.keys(ns);`,
  "read.mjs": `import file,{count as n,increment} from "./state.mjs";
 export {n, file, increment};
 export const shadow = n=>({n});
 export function read(){return {n};}`,
  "named.js": `export const __esModule=false;export default 7;`,
  "interop.mjs": `const value=42;export {value as "module.exports"};`,
  "imports.mjs": `import direct from "@scope/mapped";
 import throughAlias from "#value";
 import {"module.exports" as self} from "copied/data";
 export const values=[direct,throughAlias,self];
 export const resolve=import.meta.resolve;`,
  "json.mjs": `import data from "@scope/mapped/lib/json" with {type:"json"};
  import other from "./node_modules/@scope/mapped/json.json?copy" with {type:"json"};
  export {data,other};`,
  "known.mjs": `import "@scope/mapped" with {other:"a"};`,
  "fresh.mjs": `import "@scope/mapped" with {type:"unknown"};`,
  "plain.mjs": `import "@scope/mapped/lib/json";`,
  "wrong.mjs": `import "@scope/mapped" with {type:"json"};`,
  "private.mjs": `import "@scope/mapped/lib/private";`,
  "missing.mjs": `import "./missing";`,
  "creator.mjs": `import {createRequire as make} from "node:module";
 export {make};
 export const relative=make(import.meta.url);
 export const answer=make(new URL("./node_modules/dep/",import.meta.url))("./value.json").n;
 export {default as embedded} from "data:text/javascript,export default %7Bindex:19%7D";`,
  "dynamic.cjs": `module.exports=(id,options)=>import(id,options);`,
  "async.mjs": `export const n=await Promise.resolve(42);`,
  "parent.mjs": `import {n} from "./async.mjs";export const value=n+1;`,
  "graph.mjs": `import "./side.mjs";import "./async.mjs";`,
  "side.mjs": `throw Error("executed before linking");`,
};

const checkModules = `
 const load=name=>require(path.join(folder,name));
 const checkCycle=(error,prefix,parent)=>{
   if(!(error instanceof Error)||error.code!=="ERR_REQUIRE_CYCLE_MODULE"||
      !error.message.startsWith("Cannot "+prefix+" in a cycle. (from "+path.join(folder,parent)+")"))
     throw Error("cycle: "+error);
 };
 for(const [entry,prefix,parent] of [
   ["mixed-start.cjs","require() ES Module "+path.join(folder,"mixed-entry.mjs"),"mixed-start.cjs"],
   ["reverse.cjs","import CommonJS Module ./reverse.cjs","reverse.mjs"],
   ["through.mjs","import Module ./through.mjs","return.mjs"]
 ]){
   let error;
   try{load(entry);}catch(cause){error=cause;}
   checkCycle(error,prefix,parent);
   if(require.cache[path.join(folder,entry)])throw Error("stale cycle");
 }
 const recovered=load("recovered.mjs");
 if(recovered.value!==path.join(folder,"recovered.mjs")||load("recovered.mjs")!==recovered)
   throw Error("caught cycle");
 const fileName=path.join(folder,"state.mjs");
 const {values,resolve}=load("imports.mjs");
 if(values.join()!=="7,7,42")throw Error("import conditions");
 if(resolve("fs")!=="node:fs"||resolve("#value")!==resolve("@scope/mapped"))throw Error("meta resolve");
 if(!resolve("./missing").endsWith("/missing")||!resolve("copied/data").endsWith("/interop.mjs"))throw Error("meta paths");
 load("known.mjs");
 const {data,other}=load("json.mjs");
 if(data!==load("node_modules/@scope/mapped/json.json")||data===other||other.n!==73)throw Error("JSON identity");
 const all=load("all.mjs");
 if(Object.keys(all).join()!=="count,increment,load,viaLoop"||all.count!==0||all.viaLoop!==1)throw Error("star names");
 if(load("explicit.mjs").distinct!==8||load("loop.mjs").count!==0)throw Error("star precedence");
 let clash;
 try {load("clash.mjs");}catch(error){clash=error;}
 if(!(clash instanceof SyntaxError)||!clash.message.includes("'./all.mjs' contains conflicting star exports"))throw Error("ambiguous export");
 if(load("common.mjs")!==load("original.cjs")||load("inspect.mjs").keys.join()!=="module.exports,name")throw Error("CJS star");
 const view=load("read.mjs");
 if(view.file!==fileName||view.n!==0||require.cache[fileName])throw Error("indirect import");
 const ns=load("state.mjs");
 if(ns.__esModule!==true||ns.default!==fileName||!require.cache[fileName])throw Error("namespace");
 if(Object.getPrototypeOf(ns)!==null||Object.isExtensible(ns)||ns[Symbol.toStringTag]!=="Module")throw Error("shape");
 view.increment();
 if(all.count!==1||ns.count!==1||view.n!==1||view.read().n!==1||view.shadow(3).n!==3)throw Error("live import");
 delete require.cache[fileName];
 const reloaded=load("state.mjs");
 if(reloaded.count!==1||reloaded===ns||reloaded!==load("state.mjs"))throw Error("facade lifetime");
 if(load("named.js").__esModule!==false||load("interop.mjs")!==42)throw Error("interop");
 for(const [name,expected] of [
   ["fresh.mjs","ERR_IMPORT_ATTRIBUTE_UNSUPPORTED"],["plain.mjs","ERR_IMPORT_ATTRIBUTE_MISSING"],["wrong.mjs","ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE"],
   ["missing.mjs","ERR_MODULE_NOT_FOUND"],["private.mjs","ERR_PACKAGE_PATH_NOT_EXPORTED"],
   ["async.mjs","ERR_REQUIRE_ASYNC_MODULE"],["graph.mjs","ERR_REQUIRE_ASYNC_MODULE"],["graph.mjs","ERR_REQUIRE_ASYNC_MODULE"]
 ]){
   let code;
   try{load(name);}catch(e){code=e.code;}
   if(code!==expected||require.cache[path.join(folder,name)])throw Error(name+" got "+code);
 }`;

const checkInFlight = `
   // Node 25.9 reports an internal assertion here and omits the stack on async require.
   // The guest targets Node 24.24 and must provide its specific error and non-enumerable stack.
   const node25=proc.version.startsWith("v25.");
   const pending=get("./pending-root.mjs");
   const concurrent=get("./pending-root.mjs");
   for(const name of ["pending-root.mjs","pending-leaf.mjs"]){
     let race;
     try{load(name)}catch(e){race=e}
     if(race?.code!==(node25?"ERR_INTERNAL_ASSERTION":"ERR_REQUIRE_ESM_RACE_CONDITION")||require.cache[path.join(folder,name)])throw Error("pending "+name);
   }
   const ready=await pending;
   if(ready!==await concurrent||load("pending-leaf.mjs").mark!==ready.mark||load("pending-root.mjs")!==ready)
     throw Error("completed import");
   const created=()=>import("./created.json",{with:{type:"json"}});
   let missing;
   try{await created()}catch(e){missing=e}
   if(missing?.code!=="ERR_MODULE_NOT_FOUND")throw Error("initial miss");
   fs.writeFileSync("created.json",'{"n":17}');
   const fresh=await created();
   fs.unlinkSync("created.json");
   if(fresh.default.n!==17||await created()!==fresh)throw Error("cached resolution");
`;

const checkFormats = `
   const rejects=async (action,code,Type=Error)=>{
     let failure;
     try{await action()}catch(error){failure=error}
     if(!(failure instanceof Type)||failure.code!==code)throw Error("expected "+code+" got "+failure);
     return failure;
   };
   const unknown="node:unknown";
   if(resolve(unknown)!==unknown)throw Error("builtin URL");
   await rejects(()=>relative.resolve(unknown),"MODULE_NOT_FOUND");
   await rejects(()=>relative(unknown),"ERR_UNKNOWN_BUILTIN_MODULE");
   await rejects(()=>get(unknown),"ERR_UNKNOWN_BUILTIN_MODULE");
   for(const [id,schemes] of [["https://example.org/a","file and data"],["custom:abc","file, data, and node"]]){
     if(resolve(id)!==id)throw Error("resolve "+id);
     const err=await rejects(()=>get(id,{with:{other:"x"}}),"ERR_UNSUPPORTED_ESM_URL_SCHEME");
     if(!err.message.includes(schemes))throw err;
   }
   for(const name of ["copy.xyz","noext",".hidden"]){
     fs.copyFileSync("templates/original.cjs",path.join(folder,name));
     const id="./"+name;
     if(!resolve(id).endsWith("/"+name))throw Error("file URL");
     if(name==="copy.xyz"){
       const error=await rejects(()=>get(id+"?query",{with:{type:"json"}}),"ERR_UNKNOWN_FILE_EXTENSION",TypeError);
       if(!error.message.endsWith(path.join(folder,name)))throw error;
     }else if((await get(id)).default!==relative(id))throw Error("extensionless identity");
     if(relative(id).name!=="cjs")throw Error("unknown CommonJS extension");
   }
   const inner='data:application/json,"x"';
   const quoted=JSON.stringify(inner);
   const fromData=await import('data:text/javascript,export {default} from '+quoted+' with {type:"json"}');
   if(fromData.default!=="x")throw Error("quoted data URL");
   await rejects(()=>import('data:text/javascript,import '+quoted+' assert {type:"json"}'),undefined,SyntaxError);
   await rejects(()=>get("data:text/css,",{with:{type:"json"}}),"ERR_UNKNOWN_MODULE_FORMAT",RangeError);
`;

const checkDynamic = `
 (async()=>{
   const {make,relative,answer,embedded}=load("creator.mjs");
   if(relative.cache!==require.cache||relative("./original.cjs")!==load("original.cjs"))throw Error("created require");
   if(relative.resolve("./original.cjs")!==path.join(folder,"original.cjs")||answer!==42)throw Error("created path");
   if(relative.resolve("node:fs")!=="node:fs"||relative.resolve.paths("fs")!==null)throw Error("builtin lookup");
   if(relative.resolve.paths("./original.cjs")[0]!==folder||relative.resolve.paths("dep")[0]!==path.join(folder,"node_modules"))throw Error("search paths");
   if(relative("module").createRequire!==make)throw Error("module alias");
   let invalid;
   try{make("./relative");}catch(e){invalid=e;}
   if(!(invalid instanceof TypeError)||invalid.code!=="ERR_INVALID_ARG_VALUE")throw Error("invalid address");
   const value=await import("data:text/javascript,export default %7Bindex:19%7D");
   if(value.default!==embedded||embedded.index!==19)throw Error("embedded identity");
   const otherUrl=await import("data:text/javascript,export default %7Bindex:19%7D#second");
   if(otherUrl.default===embedded)throw Error("embedded fragment");
   const prefix="data:application/javascript;base64,";
   const decoded=await import(prefix+"ZXhwb3J0IGNvbnN0IG49NDI7");
   if(decoded.n!==42)throw Error("encoded module");
   const inline=await import("data:application/json,%7B%22n%22:30%7D",{with:{type:"json"}});
   if(inline.default.n!==30)throw Error("embedded JSON");
   let failure;
   try{await import("data:text/plain,no");}catch(e){failure=e;}
   if(failure?.code!=="ERR_UNKNOWN_MODULE_FORMAT")throw Error("MIME type");
   const get=load("dynamic.cjs");
   ${checkInFlight}
   ${checkFormats}
   let cycle;
   try{await get("./dynamic.mjs");}catch(cause){cycle=cause;}
   checkCycle(cycle,"require() ES Module "+path.join(folder,"dynamic.mjs"),"dyn-back.cjs");
   const direct=await import(fileName);
   if(direct.count!==1||direct.__esModule!==undefined||direct===ns)throw Error("facade");
   const via=await get("./state.mjs");
   if(via!==direct||await via.load("./state.mjs")!==direct)throw Error("shared URL");
   const [first,second]=await Promise.all([get("./parent.mjs"),get("./parent.mjs")]);
   if(first!==second||first.value!==43)throw Error("asynchronous dependency");
   let code;
   try{load("parent.mjs");}catch(error){
     code=error.code;
     if(node25 ? "requireStack" in error : error.requireStack.join()!==__filename||Object.keys(error).includes("requireStack"))throw Error("require stack");
   }
   if(code!=="ERR_REQUIRE_ASYNC_MODULE")throw Error("sync after async");
   const json=await get("./data.json",{with:{type:"json"}});
   if(json.default!==load("data.json"))throw Error("dynamic JSON");
   let error;
   try{await get("./side.mjs");}catch(e){error=e;}
   if(!error)throw Error("missing rejection");
   let repeated;
   try{await get("./side.mjs");}catch(e){repeated=e;}
   if(repeated!==error)throw Error("error identity");
   fs.writeFileSync("import.done",String(first.value));
 })().catch(error=>{console.error(error);proc.exitCode=90;});`;

const bodies = {
  ...modules,
  "mod.cjs": `const path=require("node:path");
 exports.dir=path.basename(__dirname);
 exports.answer=require("dep").answer;
 const value = require("@scope/mapped");
 if(value.n!==73 || value!==require("#value") || value!==require("copied/data")) throw Error("maps");
 if(value!==require("@scope/mapped/lib/right") || require.resolve("#package")!==require.resolve("@scope/mapped")) throw Error("patterns");
 for (const [id, expected] of [
   ["@scope/mapped/right.json","ERR_PACKAGE_PATH_NOT_EXPORTED"],
   ["@scope/mapped/lib/private","ERR_PACKAGE_PATH_NOT_EXPORTED"],
   ["@scope/mapped/bad","ERR_INVALID_PACKAGE_TARGET"],
   ["@scope/mapped/no-ext","MODULE_NOT_FOUND"],
   ["#absent","ERR_PACKAGE_IMPORT_NOT_DEFINED"],
   ["broken-main","MODULE_NOT_FOUND"],
   ["#no-extension","MODULE_NOT_FOUND"],
   ["@scope/mapped/lib/%2e%2e/right","ERR_INVALID_MODULE_SPECIFIER"]
 ]) {
   for(const load of [require, require.resolve]){
     let code;
     try {load(id);} catch(error){code=error.code;}
     if(code!==expected)throw Error(id+" got "+code);
   }
 }
 const alias="@scope/mapped/lib/json";
 const imported=require.resolve(alias);
 if(require(alias)!==require.cache[imported].exports)throw Error("JSON cache");
 require("node:fs").unlinkSync(imported);
 const target=require.resolve("@scope/mapped");
 require("node:fs").unlinkSync(target);
 if(require.resolve("@scope/mapped")!==target)throw Error("startup file probe");
 const proc=require("node:process");
 proc.nextTick(()=>{
   let missing;
   try{require(alias);}catch(error){missing=error.code;}
   if(missing!=="MODULE_NOT_FOUND"||!require.cache[imported])throw Error("stale JSON alias");
   if(require("@scope/mapped")!==value)throw Error("lost cached package");
   for(const load of [require.resolve,require]){
     if(load===require)delete require.cache[target];
     let code;
     try{load("@scope/mapped");}catch(error){code=error.code;}
     if(code!=="MODULE_NOT_FOUND")throw Error("stale exports target");
   }
   if(proc.exitCode===81)proc.exitCode=23;
 });
 exports.child=require("./child");
 exports.name=path.basename(__filename);`,
  "child.js": `exports.parent=require("./mod.cjs");
 exports.main=require.main===module.parent.parent;`,
  "value.js": `exports.answer=require("./value.json").n;`,
  "broken.js": `throw new RangeError("broken");`,
  "forward.cjs": `module.exports = require("#value");`,
};
function fixtures(root: string) {
  mkdirSync(join(root, "templates"));
  for (const [name, source] of Object.entries(bodies)) writeFileSync(join(root, "templates", name), source);
}

it(
  "shares guest copies across CommonJS cycles, package lookups and static and dynamic ES imports",
  { timeout: 900000 },
  async () => {
    const root = temp();
    fixtures(root);
    const entry = join(root, "main.cjs");
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub/lookup.cjs"), "module.exports = id => require.resolve(id);");
    writeFileSync(
      entry,
      `
 const fs=require("node:fs");
 const path=require("node:path");
 const proc=require("node:process");
 const folder=path.resolve("sub",proc.argv[2]);
 fs.mkdirSync(folder,{recursive:true});
 const dep=path.join(folder,"node_modules/dep");
 fs.mkdirSync(dep,{recursive:true});
 fs.writeFileSync(path.join(dep,"package.json"),'{"main":"value.js"}');
 fs.writeFileSync(path.join(dep,"value.json"),'{"n":42}');
 fs.copyFileSync("templates/value.js",path.join(dep,"value.js"));
 const broken=path.join(folder,"node_modules/broken-main");
 fs.mkdirSync(broken);
 fs.writeFileSync(path.join(broken,"package.json"),'{"main":"missing.js"}');
 const mapped=path.join(folder,"node_modules/@scope/mapped");
 fs.mkdirSync(mapped,{recursive:true});
 fs.copyFileSync("templates/named.js",path.join(mapped,"entry.mjs"));
 fs.writeFileSync(path.join(mapped,"json.json"),'{"n":73}');
 fs.writeFileSync(path.join(mapped,"right.json"),'{"n":73}');
 fs.writeFileSync(path.join(mapped,"package.json"),JSON.stringify({
   main:"missing.js",
   exports:{
     ".":{import:"./entry.mjs",require:["invalid","./right.json"]},
     "./lib/*":"./*.json","./lib/private":null,"./bad":"../outside.js","./no-ext":"./right"
   }
 }));
 fs.writeFileSync(path.join(folder,"package.json"),JSON.stringify({
   name:"copied",imports:{"#value":"@scope/mapped","#package":"@scope/mapped/lib/right","#no-extension":"dep/value"},
   exports:{"./data":{import:"./interop.mjs",require:"./forward.cjs"}}
 }));
 fs.copyFileSync("templates/forward.cjs",path.join(folder,"forward.cjs"));
 for(const name of ["mod.cjs","child.js","broken.js",...${JSON.stringify(Object.keys(modules))}])
   fs.copyFileSync("templates/"+name,path.join(folder,name));
 ${checkModules}
 const file=path.join(folder,"mod.cjs");
 if(require("./sub/lookup.cjs")("./"+proc.argv[2]+"/mod.cjs")!==file||require.resolve(file)!==file||require.cache[file])throw Error("lookup");
 const mod=require(file);
 if(mod.answer!==42||mod.dir!==proc.argv[2]||mod.name!=="mod.cjs")throw Error("copy");
 if(mod.child.parent!==mod||!mod.child.main||require.cache[file].exports!==mod)throw Error("cache");
 const before=module.children.length;
 for(let i=0;i<2;i++){
   let failure;
   try{require(path.join(folder,"broken.js"));}catch(e){failure=e;}
   if(!(failure instanceof RangeError)||module.children.length!==before)throw Error("retry");
 }
 fs.writeFileSync(file,"module.exports=123;");
 if(require(file)!==mod)throw Error("evicted too soon");
 if(proc.argv[3]){
   delete require.cache[file];
   try {require(file);} catch{}
   proc.exitCode=91;
 } else {
   proc.exitCode=81;
   fs.writeFileSync(path.join(folder,"data.json"),'{"answer":42}');
   ${checkDynamic}
 }`,
    );
    const native = temp();
    cpSync(root, native, { recursive: true });
    const compare = spawnSync(process.execPath, ["main.cjs", "live"], {
      cwd: native,
      encoding: "utf8",
      timeout: 30000,
    });
    expect([compare.status, compare.stderr]).toEqual([23, ""]);
    expect(readFileSync(join(native, "import.done"), "utf8")).toBe("43");
    const guestCommonJs = Object.keys(bodies).map((name) => "templates/" + name);
    const result = await compileProjectApart(entry, {
      target: "standalone",
      environment: "wasi",
      platform: "node",
      besideLinear: true,
      prefer: "quick-build",
      skipSemanticDiagnostics: true,
      emitWat: false,
      resolve: { projectRoot: root, guestCommonJs },
    });
    // The command's synthetic default export is not a callable Wasm export.
    expect(
      result.errors.filter((row) => row.severity !== "warning" || !row.message.includes("does not export 'default'")),
    ).toEqual([]);
    for (const image of [result, result.linear!]) {
      expect(image.success).toBe(true);
      const guest = temp();
      fixtures(guest);
      const preopens = { "/": guest };
      expect(runCommand(image.binary, { args: ["/main.cjs", "live"], preopens })).toBe(compare.status);
      expect(readFileSync(join(guest, "import.done"), "utf8")).toBe("43");
      expect(runCommand(image.binary, { args: ["/main.cjs", "other", "evict"], preopens })).toBe(1);
    }
  },
);
