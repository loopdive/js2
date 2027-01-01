// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10422. A path lookup has no module side effects. An ES import can see a different export than require.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { sourceFacts } from "../scripts/node/tests/source-facts.mts";
import { ES_LIBRARY, nodeTestRunner } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-resolve-")));
const library = new NodeLibrary(root);
function write(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
for (const [file, text] of Object.entries(ES_LIBRARY)) write(file, text);
write("test/node_modules/blocked/package.json", '{"exports":{".":"./index.js"}}');
write("test/dir/index.js", "'use strict'; require('never-linked'); throw Error('evaluated');");
write("test/value.js", "'use strict'; module.exports = 1;");
write("test/broken.js", "'use strict'; module.loaded = true; throw Error('failed load');");
write("test/object.js", "'use strict'; exports.n = 1; exports['module.exports'] = 7;");
write(
  "test/change.js",
  `'use strict';
  const file = require.resolve('./value');
  const pending = require.cache[file];
  if (!pending || pending.loaded) throw Error('link');
  if (require('./value.js') !== 1 || !pending.loaded || require.cache[file] !== pending) throw Error('load');
  require.cache[file].exports++;
  const obj = require('./object');
  obj.n++;
  require.cache[require.resolve('./object')].exports = {n: 9};
`,
);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const creator = "import { createRequire as make } from 'node:module'; const load = make(import.meta.url);";
const graph = (code: string, name = "main.cjs") => loadTestGraph(write("test/" + name, code), root, library);

it("does not follow a module or bundle a builtin for a path lookup", () => {
  const g = graph("require.resolve('./dir'); require.resolve('node:fs');");
  expect(g.missingModules).toEqual([]);
  expect(g.unverified).toEqual([]);
  expect(g.sources).toEqual([join(root, "test/main.cjs")]);
  expect(g.script?.parts.builtins).toEqual([]);
});

it("links invalid CommonJS names while keeping unavailable implementations and imports visible", () => {
  const g = graph('require("node:no-such-js2-builtin"); require.resolve("node:no-such-js2-builtin");');
  expect(g.unverified).toEqual([]);
  expect(g.missingModules).toEqual([]);
  expect(g.script?.parts.builtins).toEqual([]);
  expect(graph('require("node:fs");').missingModules).toContain("fs");
  expect(graph('import "node:no-such-js2-builtin";', "main.mjs").missingModules).toContain("no-such-js2-builtin");
});

it("retains doubts for unresolved, escaped, computed and redirected requests", () => {
  expect(graph(`require.resolve(${JSON.stringify(process.execPath)});`).unverified).not.toEqual([]);
  for (const use of [
    "resolve('../../outside')",
    "resolve(name)",
    "resolve('./value',{paths:unknown})",
    "resolve.paths(unknown)",
    "resolve",
  ]) {
    expect(graph("require." + use).unverified, use).not.toEqual([]);
    expect(graph(creator + "load." + use, "main.mjs").unverified, use).not.toEqual([]);
  }
});

it("keeps search results separate from loadable targets and unverified lookups", () => {
  for (const [name, source] of [
    ["main.cjs", "require"],
    ["main.mjs", "load"],
  ] as const) {
    const g = graph(
      (name.endsWith("mjs") ? creator : "") +
        source +
        ".resolve('./dir',{paths:['./test']});" +
        source +
        ".resolve.paths('fs');",
      name,
    );
    expect(g.sources).toEqual([join(root, "test", name)]);
    expect(g.unverified).toEqual([]);
  }
  expect(graph("require.resolve('external',{paths:['../outside']});").unverified).not.toEqual([]);
});

it("does not turn unsupported requests or broken packages into ordinary misses", () => {
  write("test/node_modules/broken-package/package.json", '{"main":"./no-such-entry.js"}');
  const denied = graph('require.resolve("blocked/private")');
  expect(denied.unverified).toEqual([]);
  expect(denied.script?.onLibrary()).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
  for (const name of ["broken-package", "internal/unavailable", "#unknown", "../../outside"]) {
    expect(graph("require.resolve(" + JSON.stringify(name) + ")").unverified, name).not.toEqual([]);
  }
  expect(graph("require.resolve('./absent')").unverified).toEqual([]);
});

it("reads JSON data for request discovery without running a lookup's target", () => {
  write("test/table.json", '\uFEFF{"paths":{"load":"./value","unused":"./dir"}}');
  const g = graph(`const data=require("./table.json");
    require(data.paths.load);
    require.resolve(data.paths.unused);`);
  expect(g.unverified).toEqual([]);
  expect(g.missingModules).toEqual([]);
  expect(g.sources).toEqual([join(root, "test/main.cjs"), join(root, "test/value.js")]);
  const dynamic = graph(`const values=JSON.parse('["./value","./object"]'); require(values[process.argv[2]]);`);
  expect(dynamic.sources.slice(1).sort()).toEqual([join(root, "test/object.js"), join(root, "test/value.js")]);
});

it("resolves computed names without loading a directory or authorizing other lookups", () => {
  const text = `function find(name){return require.resolve(name)}
    find("./dir");find("./object");`;
  const g = graph(text);
  expect(g.unverified).toEqual([]);
  expect(g.sources).toEqual([join(root, "test/main.cjs")]);
  for (const extra of ["exports.find=find;", "find(process.argv[2]);"]) {
    expect(graph(text + extra).unverified, extra).not.toEqual([]);
  }
});

it("keeps a lookup separate from an unrelated loader and from a conditional load", () => {
  const code = `require.resolve('./dir');
    function f(require) { return require.resolve('./not-here'); }
    if (false) require('./dir');`;
  expect([...sourceFacts("main.cjs", code, "/fixtures").lookups]).toEqual(["./dir"]);
  const g = graph(code);
  expect(g.missingModules).toEqual([]);
  expect(g.conditionalModules).toContain("never-linked");
  expect(g.sources).toContain(join(root, "test/dir/index.js"));
});

it("keeps literal and computed directory requests distinct from the same-named file", () => {
  write("test/both.js", "exports.kind='file'");
  write("test/both/index.js", "exports.kind='dir'");
  const g = graph('require("./both/fake/.."); require(__dirname+"/both");');
  expect(g.missingModules).toEqual([]);
  expect(g.sources.slice(1)).toEqual([join(root, "test/both/index.js"), join(root, "test/both.js")]);
});

it("retains unknown targets and does not use a shadowed or replaced loader for path analysis", () => {
  for (const text of [
    "function f(require){require(ok?'./value':'./dir')} f(() => 1);",
    "var require = f; require(ok?'./value':'./dir');",
    "require(ok?'./value':unknown)",
    "import(ok?'./value':'./dir')",
  ]) {
    const g = graph(text);
    expect(g.sources, text).not.toContain(join(root, "test/value.js"));
  }
  for (const code of [
    "var require = f; require.resolve('./dir');",
    "function f(require){require.resolve('./dir')}",
    "require.resolve?.('./dir')",
  ])
    expect([...sourceFacts("main.cjs", code).lookups], code).toEqual([]);
  expect(graph(creator + "load(unknown)", "main.mjs").unverified).toContain("unresolved use of a created require");
});

describe("Node reference and compiled loader", () => {
  let runner: Awaited<ReturnType<typeof nodeTestRunner>>;
  beforeAll(async () => {
    runner = await nodeTestRunner(root, "process", "timers", "path");
  }, 600_000);
  afterAll(() => runner?.close());
  async function check(name: string, source: string) {
    write("test/" + name, source);
    const result = await runner.compare(root, name);
    expect(result, JSON.stringify(result)).toMatchObject({
      phases: ["compile", "run"],
      exitCode: 0,
      row: { status: "pass" },
    });
  }
  it("uses explicit directories for lookups and validates each relative search", async () => {
    write("test/alt/value.js", 'throw Error("eager")');
    await check(
      "search.cjs",
      `
      const get = () => require.resolve('./value',{paths:[__dirname+'/alt']});
      const key=get();
      if(key!==__dirname+'/alt/value.js'||key in require.cache)throw Error('wrong location');
      if(require.resolve('./value')===key || require.resolve.paths('fs')!==null)throw Error('regular');
      const list=require.resolve.paths('pkg');list.shift();
      if(require.resolve.paths('pkg')[0]!==__dirname+'/node_modules') throw Error('shared');
      try{require.resolve('./value',{paths:[]});throw Error('found');}catch(e){if(e.code!=='MODULE_NOT_FOUND'||e.requireStack[0]!==__filename)throw e;}
      for(const value of [false,null,1]) {
        try{require.resolve('.',{paths:[value]});throw Error('no error');}catch(e){if(e.code!=='ERR_INVALID_ARG_TYPE')throw e;}
      }
    `,
    );
  }, 300_000);
  it("fails an uncaught package lookup in the guest just as Node does", async () => {
    write("test/uncaught.cjs", "require.resolve('js2-uninstalled-example');");
    const result = await runner.compare(root, "uncaught.cjs");
    expect(result, JSON.stringify(result)).toMatchObject({
      phases: ["compile", "run"],
      exitCode: 1,
      stderr: expect.stringContaining("Cannot find module 'js2-uninstalled-example'"),
      row: {
        status: "fail",
        reason: expect.stringContaining("Cannot find module 'js2-uninstalled-example'"),
        unverified: [],
      },
    });
  }, 300_000);
  it("reports failed lookups, uncached JSON errors and a BOM as Node does", async () => {
    write("test/invalid.json", '{"unfinished":');
    write("test/valid.json", '\uFEFF{"__proto__":9,"value":7}');
    await check(
      "failed.cjs",
      `
      const file=require.resolve("./invalid.json");
      const size=module.children.length;
      let previous;
      for(let i=0;i<2;++i){
        try {require("./invalid.json");throw Error("accepted");}
        catch(e){
          if(!(e instanceof SyntaxError)||!e.message.startsWith(file+": ")||e===previous||
            file in require.cache ||module.children.length!==size)throw e;
          previous=e;
        }
      }
      const value=require("./valid.json");
      if(value.value!==7 || value.__proto__!==9 || value!==require("./valid.json"))throw Error("JSON");
      for(const check of [()=>require.resolve("./absent"),()=>require("./absent"),()=>require("js2-uninstalled-example")]){
        try { check();throw Error("found"); }
        catch(e){if(e.code!=="MODULE_NOT_FOUND"||e.requireStack[0]!==__filename)throw e;}
      }
    `,
    );
  }, 300_000);
  it("links delayed calls through exported path builders without executing them at build time", async () => {
    write(
      "test/names.js",
      `
      const p=require("path");
      function build(...parts) { return [__dirname,...parts].join(p.sep); }
      module.exports={pick:build};
    `,
    );
    await check(
      "computed.cjs",
      `
      const names = require("./names");
      const later = (a) => require(names.pick(a ? "value" : "object"));
      if(later(true)!==1 || later(false).n!==1)throw Error("wrong branch");
      const id=require.resolve(names.pick("value"));
      if(require(id)!==1)throw Error("lookup");
    `,
    );
  }, 300_000);
  it("retains first parents when an exported function runs after eviction", async () => {
    write("test/owner.js", "module.exports = require('./nested');");
    write(
      "test/nested.js",
      String.raw`
      const first = module.parent;
      module.exports = () => {
        if (first !== module.parent) throw Error("changed parent");
        try { require.resolve("node:nowhere"); }
        catch (error) {
          const files = error.requireStack;
          if (files[0] !== __filename || files[1] !== first.filename ||
              files[files.length - 1] !== require.main.filename ||
              error.message !== "Cannot find module 'node:nowhere'\nRequire stack:\n- " + files.join("\n- "))
            throw Error("bad chain");
          return files.length;
        }
      };
    `,
    );
    await check(
      "main.cjs",
      `
      const old = require("./owner");
      if(module.parent !== null || require("./nested") !== old || old() !== 3) throw Error("owner");
      delete require.cache[require.resolve("./nested")];
      if(require("./nested")() !== 2 || old() !== 3) throw Error("evicted");
    `,
    );
  }, 300_000);
  it("throws the operation-specific error when an invalid request executes", async () => {
    await check(
      "main.cjs",
      String.raw`'use strict';
let calls = 0;
const check = (act, code, message) => {
  let first;
  for (let i=0; i<2; ++i) {
    try { act(); }
    catch (error) {
      if (error === first || error.code !== code || error.message !== message)
        throw Error("wrong error " + error.code + " " + error.message);
      if (code === 'MODULE_NOT_FOUND' &&
          (error.requireStack.length !== 1 || error.requireStack[0] !== __filename)) throw Error("require stack");
      first = error;
      continue;
    }
    throw Error("unexpected return");
  }
};
check(() => require("node:no-such-js2-builtin", ++calls), "ERR_UNKNOWN_BUILTIN_MODULE", "No such built-in module: node:no-such-js2-builtin");
if (calls !== 2) throw Error("extra argument");
check(() => require("node:internal/test/binding"), "ERR_UNKNOWN_BUILTIN_MODULE", "No such built-in module: node:internal/test/binding");
check(() => require(""), "ERR_INVALID_ARG_VALUE", "The argument 'id' must be a non-empty string. Received ''");
check(() => require.resolve("node:no-such-js2-builtin"), "MODULE_NOT_FOUND", "Cannot find module 'node:no-such-js2-builtin'\nRequire stack:\n- " + __filename);
check(() => require.resolve(""), "MODULE_NOT_FOUND", "Cannot find module ''\nRequire stack:\n- " + __filename);
const manifest = __dirname + '/node_modules/blocked/package.json';
for (const load of [() => require('blocked/private'), () => require.resolve('blocked/private')])
  check(load, 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'Package subpath \'./private\' is not defined by "exports" in ' + manifest);
check(() => require("a\u0000b"), "MODULE_NOT_FOUND", "Cannot find module 'a\u0000b'\nRequire stack:\n- " + __filename);
check(() => require.resolve("\u0000ab"), "MODULE_NOT_FOUND", "Cannot find module '\u0000ab'\nRequire stack:\n- " + __filename);
if (false) require("node:unused");
`,
    );
  }, 300_000);
  it("uses a constant request and checks the cache before a bare builtin", async () => {
    await check(
      "main.cjs",
      `'use strict';
      const name = "pa" + "th";
      const file = "./value";
      const key = require.resolve(file);
      const marker = {};
      require.cache[key] = { exports: marker };
      require.cache[name] = { exports: marker };
      if (require(file) !== marker || require(name) !== marker) throw Error("cached module");
      if (require("node:path") === marker) throw Error("prefixed builtin");
      delete require.cache[name];
      delete require.cache[key];
      if (require(name) !== require("node:path") || require(file) !== 1) throw Error("restore");
      `,
    );
  }, 300_000);
  it("resolves directory indexes, filenames and builtin spellings without populating the cache", async () => {
    await check(
      "main.cjs",
      `'use strict';
      const file = require.resolve('./dir');
      if (file !== ${JSON.stringify(join(root, "test/dir/index.js"))} || file in require.cache) throw Error('path');
      if (require.resolve('node:fs') !== 'node:fs' || require.resolve('fs') !== 'fs') throw Error('builtin');
      if (require.resolve('./value') !== require['resolve']('./value.js')) throw Error('extension');
      const path = require.resolve('./value');
      require('./value');
      const child = require.cache[path];
      child.exports = 3;
      if (require('./value') !== 3 || module.children.length !== 1) throw Error('cached exports');
      module.children.pop();
      if (require('./value') !== 3 || module.children[0] !== child) throw Error('removed child');
      delete require.cache[path];
      if (require('./value') !== 1 || require.cache[path] === child) throw Error('reload');
      const size = module.children.length;
      try { require('./broken'); } catch (error) { if (error.message !== 'failed load') throw error; }
      if (module.children.length !== size || require.cache[require.resolve('./broken')]) throw Error('failed entry');
    `,
    );
  }, 300_000);
  it("retains the original value and object identity after a different module overwrites cache.exports", async () => {
    await check(
      "main.mjs",
      creator +
        `
      import './change.js';
      import one from './value.js';
      import obj, {n, 'module.exports' as snapshot} from './object.js';
      if (obj !== snapshot || snapshot['module.exports'] !== 7) throw Error('namespace marker');
      if (one !== 1 || load('./value') !== 2) throw Error('number');
      if (obj.n !== 2 || n !== 2 || load('./object').n !== 9) throw Error('object');
      const key = load.resolve(true ? './object' : './value');
      if (load.cache[key].exports !== load(key)) throw Error('cache');
      if (load.resolve('node:fs') !== 'node:fs') throw Error('builtin');
    `,
    );
  }, 300_000);
});
