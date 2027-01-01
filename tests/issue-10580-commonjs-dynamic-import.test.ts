// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { nodeCommands } from "../scripts/wasi/node-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { ModuleResolver } from "../src/resolve.js";
import { runCommand } from "../src/threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

beforeEach(yieldToRpc);
const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-conditions-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, value: string | object) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}
const command = {
  target: "standalone",
  environment: "wasi",
  platform: "node",
  resolve: { projectRoot: root },
} as const;
write("package.json", {
  name: "owner",
  type: "module",
  imports: {
    "#/local": "./local.mjs",
    "#blocked": null,
    "#exact": "./local",
    "#redirect": "dual",
    "#here": { "module-sync": "./local.mjs", import: "./other.mjs" },
  },
  exports: "./local.mjs",
});
write("local.mjs", "export const branch='here'");
write("other.mjs", "export const branch='other'");
for (const sub of ["", "lib/"]) {
  const dir = sub + "node_modules/dual/";
  const marker = sub ? "lib" : "root";
  write(dir + "package.json", {
    type: "module",
    main: "./other.js",
    exports: {
      ".": {
        module: "./other.js",
        node: { require: "./legacy.cjs", "module-sync": "./sync.js", import: "./other.js" },
        default: "./other.js",
      },
      "./ordered": { import: "./other.js", "module-sync": "./sync.js" },
      "./*": "./other.js",
      "./*.js": "./sync.js",
      "./secret": null,
      "./invalid": "../outside.js",
      "./numeric": { 0: "./sync.js", default: "./other.js" },
      "./alternative": ["bad", null, "./sync.js"],
      "./missing": ["./absent.js", "./other.js"],
      "./blocked": { node: null, default: "./other.js" },
    },
  });
  write(dir + "sync.js", `export const branch='${marker}-sync'`);
  write(dir + "other.js", `export const branch='${marker}-other'`);
  write(dir + "legacy.cjs", `exports.branch='${marker}-require'`);
}
write("lib/provider.mjs", "function fetchModule(id){return import(id)} export {fetchModule as pick};");
write("lib/provider.cjs", "exports.pick=function(id){return import(id)};");
write("barrel.mjs", 'export {pick as get} from "./lib/provider.mjs";');

async function compare(name: string, status: number, source: string) {
  const entry = write(name, source);
  const native = spawnSync(process.execPath, [entry], { cwd: root, encoding: "utf8" });
  expect(native.status, native.stderr).toBe(status);
  const programs = await nodeCommands(root, name, []);
  expect(programs.map((p) => p.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) expect(runCommand(binary, command)).toBe(native.status);
}

it("selects command conditions in manifest order without changing bundler conditions", () => {
  const file = write("entry.mjs", "");
  const cmd = new ModuleResolver(root, command);
  const resolve = (id: string) => cmd.resolve(id, file, "esm-import");
  const path = (name: string) => join(root, "node_modules/dual", name);
  expect(resolve("dual")).toBe(path("sync.js"));
  expect(resolve("dual/ordered")).toBe(path("other.js"));
  expect(resolve("dual/item.js")).toBe(path("sync.js"));
  expect(resolve("dual/secret")).toBeNull();
  expect(resolve("dual/blocked")).toBeNull();
  expect(cmd.resolveRequire("dual", file)).toBe(path("legacy.cjs"));
  expect(resolve("#here")).toBe(join(root, "local.mjs"));
  expect(resolve("owner")).toBe(join(root, "local.mjs"));
  expect(cmd.resolve("#redirect", join(root, "lib/provider.mjs"), "esm-import")).toBe(path("sync.js"));
  for (const platform of ["node", "web"] as const) {
    const bundled = new ModuleResolver(root, { platform, target: "standalone" });
    expect(bundled.resolve("dual", file, "esm-import")).toBe(path("other.js"));
  }
});

it(
  "links forwarded import arguments at the provider and preserves namespace identity",
  { timeout: 240000 },
  async () => {
    await compare(
      "forward.mjs",
      51,
      `
 import process from "node:process";
 import {get} from "./barrel.mjs";
 import * as direct from "dual";
 async function wrap(id){return await get(id)}
 const first=await wrap("dual");
 const second=await wrap("dual/ordered");
 if(first.branch!=="lib-sync"||second.branch!=="lib-other"||first!==await get("dual"))throw Error("provider");
 if(direct.branch==="root-sync" && direct===await import("#redirect"))process.exitCode=51;
 `,
    );
  },
);

it("preserves the CommonJS importer before its entry rewrite", { timeout: 240000 }, async () => {
  await compare(
    "forward.cjs",
    53,
    `
 const provider=require("./lib/provider.cjs");
 const direct=require("dual");
 provider.pick("dual").then(m=>{
   if(m.branch==="lib-sync" && direct.branch==="root-require")process.exitCode=53;
 });
 `,
  );
});

it("rejects hidden and absent targets lazily without executing the fallback", { timeout: 240000 }, async () => {
  await compare(
    "rejections.mjs",
    55,
    `
 import process from "node:process";
 async function check(id){
   try {await import(id)} catch(e){return e.code}
   throw Error("not rejected");
 }
 if(await check("dual/secret")==="ERR_PACKAGE_PATH_NOT_EXPORTED" &&
    await check("dual/blocked")==="ERR_PACKAGE_PATH_NOT_EXPORTED" &&
    await check("#absent")==="ERR_PACKAGE_IMPORT_NOT_DEFINED" &&
    await check("not-installed-here")==="ERR_MODULE_NOT_FOUND") process.exitCode=55;
 `,
  );
});

it("keeps package failures lazy and distinct from ordinary CommonJS misses", { timeout: 240000 }, async () => {
  await compare(
    "failures.cjs",
    57,
    `
 const lookup=()=>require.resolve("dual/invalid");
 let first;
 try{lookup()}catch(e){first=e}
 if(!first || first.code!=="ERR_INVALID_PACKAGE_TARGET" || first.requireStack!==undefined)throw Error("lookup");
 try{require("dual/invalid")}catch(e){
   if(e===first || e.message!==first.message || e.code!==first.code) throw Error("load");
   try{require.resolve("dual/missing")}catch(missing){
     if(missing.code!=="MODULE_NOT_FOUND" || !missing.path.endsWith("/node_modules/dual"))throw Error("missing");
     try{require("#blocked")}catch(blocked){
       if(blocked instanceof TypeError && blocked.code==="ERR_PACKAGE_IMPORT_NOT_DEFINED" &&
          require("dual/alternative").branch==="root-sync")process.exitCode=57;
     }
   }
 }
 `,
  );
});

it("checks target syntax before trying alternatives and file existence afterwards", { timeout: 240000 }, async () => {
  write("node_modules/mixed/package.json", { exports: { ".": "./index.js", node: "./other.js" } });
  write("node_modules/broken/package.json", "{broken");
  await compare(
    "alternatives.mjs",
    59,
    `
 import process from "node:process";
 async function check(id){
   try {await import(id)} catch(e){return e.code}
   throw Error("not rejected");
 }
 if((await import("dual/alternative")).branch==="root-sync" &&
    (await import("#/local")).branch==="here" &&
    await check("dual/invalid")==="ERR_INVALID_PACKAGE_TARGET" &&
    await check("dual/numeric")==="ERR_INVALID_PACKAGE_CONFIG" &&
    await check("mixed")==="ERR_INVALID_PACKAGE_CONFIG" &&
    await check("broken")==="ERR_INVALID_PACKAGE_CONFIG" &&
    await check("dual/missing")==="ERR_MODULE_NOT_FOUND" &&
    await check("#exact")==="ERR_MODULE_NOT_FOUND" &&
    await check("#blocked")==="ERR_PACKAGE_IMPORT_NOT_DEFINED")process.exitCode=59;
 `,
  );
});

it("ignores shadowed loader parameters and excludes unrelated package branches", () => {
  const entry = write(
    "shadow.mjs",
    `
 import {get} from "./barrel.mjs";
 function unused(get){return get("dual/ordered")}
 get("dual");
 `,
  );
  const result = resolveProject(entry, command);
  expect(result.failures).toEqual([]);
  const linked = [...result.fileKeys.keys()].filter((file) => file.includes("/node_modules/dual/"));
  expect(linked).toEqual([join(root, "lib/node_modules/dual/sync.js")]);
});

write("paths.cjs", 'exports.pick = name => "./" + name + ".mjs";');

it("uses relative CommonJS default imports to compute requests at runtime", { timeout: 240000 }, async () => {
  await compare(
    "computed.mjs",
    61,
    `
 import process from "node:process";
 import paths from "./paths.cjs";
 import {default as alias} from "./paths.cjs";
 const first=await import(paths.pick("local"));
 if(first.branch==="here" && first===await import(alias.pick("local")) &&
    (await import(alias.pick("other"))).branch==="other")process.exitCode=61;
 `,
  );
});

it("does not read a default import through a shadowing parameter", () => {
  const entry = write(
    "shadow-builder.mjs",
    `import paths from "./paths.cjs";
     function load(paths) { return import(paths.pick("other")); }
     import(paths.pick("local"));`,
  );
  const result = resolveProject(entry, command);
  expect(result.fileKeys.has(join(root, "local.mjs"))).toBe(true);
  expect(result.fileKeys.has(join(root, "other.mjs"))).toBe(false);
});
