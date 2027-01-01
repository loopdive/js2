// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10409. The runner must link modules in Wasm and still reject an invalid import before the body runs.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { ES_LIBRARY, nodeTestRunner } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2 node modules ")));
const library = new NodeLibrary(root);
const builtins = ["process", "path", "os", "timers", "internal/process/task_queues", "diagnostics_channel"];
const files = {
  ...ES_LIBRARY,
  // Observe the arguments passed to Node. The upstream module.import
  // tests exercise tracePromise itself with the complete Node library.
  "lib/diagnostics_channel.js": `
    const channels = Object.create(null);
    exports.tracingChannel = name => channels[name] ??= {
      subscribe(handlers) { this.start = handlers.start; },
      unsubscribe() { this.start = undefined; },
      tracePromise(load, context) { this.start?.(context); return load(); }
    };`,
  "lib/os.js": "exports.totalmem = internalBinding('os').getTotalMem;",
  "lib/timers.js": "exports.setImmediate = cb => internalBinding('timers').completer()(cb);",
  "test/lazy.mjs":
    "import {sep} from 'node:path'; import x from './entry.cjs'; if (!sep || x.value !== 2) throw Error('dependency'); globalThis.order += ':lazy'; export default 7;",
  "test/dir/forward.mjs": 'export function read() { return import("./lazy.mjs"); }',
  "test/throws.mjs": 'throw new Error("evaluated lazily");',
  "test/start.js": "export const original = 23;",
  "test/dir/lazy.mjs": "export default 8;",
  "test/dir/load.cjs": "'use strict'; module.exports = () => import('./lazy.mjs');",
  "test/names.cjs": "'use strict'; exports.get = () => './values.mjs';",
  "test/values.mjs": "export let x = 1; export function inc() { x++; }",
  "test/entry.cjs": "'use strict'; exports.value = 2; exports.main = require.main;",
  "test/dir/index.js": "'use strict'; module.exports = 1;",
  "test/sloppy.cjs": `#!/usr/bin/env node
    function loose(arg) { arguments[0] = 87; return this === globalThis && arg === 87; }
    function strict(arg) { "use strict"; arguments[0] = 87; return this === undefined && arg === 1; }
    if (this !== exports || arguments.length !== 5 || !loose(1) || !strict(1)) throw Error("wrong wrapper mode");
    const __node_import_0 = "local";
    const source = "./values.mjs";
    module.exports = {
      data: require("./a.json"),
      literal() { return import("./values.mjs"); },
      computed() { if (__node_import_0 !== "local") throw Error("hidden binding"); return import(source); }
    };`,
  "test/strict.cjs": `"strict control"; "use strict";
    module.exports = (function(arg) { arguments[0] = 87; return this === undefined && arg === 1; })(1);`,
  "test/loose.js": "module.exports = (function(){ return this; })();",
  "test/v%61lues.cjs": "'use strict'; module.exports = 3;",
  "test/values.cjs": "'use strict'; module.exports = 4;",
  "test/json.mjs": 'export {default as other} from "./a.json" with {type:"json"};',
  "test/json.cjs": `"use strict"; module.exports = () => import("./later.json", { with: {type:"json"} });`,
  "test/later.json": '{"n":2}',
  "test/a.json": '{"n":1}',
  "test/dep.mjs": `import { createRequire as make } from "module";
    const read = make(import.meta.filename);
    export default read("./entry.cjs");
    export const main = import.meta.main;`,
};
for (const [file, text] of Object.entries(files)) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
afterAll(() => rmSync(root, { recursive: true, force: true }));

function main(source: string) {
  const file = join(root, "test/main.mjs");
  writeFileSync(file, source);
  return file;
}

describe("ES module resolution", () => {
  const graph = (source: string) => loadTestGraph(main(source), root, library);

  it("uses URLs for imports and the CommonJS resolver for a created require", () => {
    const linked = graph(`import {createRequire} from "node:module";
      const require = createRequire(import.meta.url);
      require("./dir"); import "./values%2emjs";`);
    expect(linked.missingModules).toEqual([]);
    expect(linked.sources).toHaveLength(3);
    expect(linked.modules).toBeDefined();
    for (const specifier of ["./dir", "./values", "./values%2fmjs", "./values.mjs?other", "./absent.mjs"])
      expect(graph(`import 'node:path'; import '${specifier}';`).missingModules).toContain(specifier);
  });

  it("does not grant a namespace, arbitrary module APIs or attributes on the strength of createRequire", () => {
    expect(
      graph("import { createRequire } from 'module'; import { register } from 'node:module';").missingModules,
    ).toContain("module");
    expect(graph("import * as Module from 'module';").missingModules).toContain("module");
    expect(graph("import 'node:path'; import data from './a.json';").unverified).not.toEqual([]);
    expect(graph("import 'node:path' with {type:'json'};").unverified).not.toEqual([]);
  });

  it("only links JSON with a verified type attribute and a local file", () => {
    const linked = graph(`
      import data from "./a.json" with { type: "json" };
      export { default as reexported } from "./a.json" with { "type": "json" };
      import("./%61.json", { with: { type: "json" } });
    `);
    expect(linked.unverified).toEqual([]);
    const { files, projectResolutions } = linked.modules!.onLibrary();
    const links = Object.values(projectResolutions).find((row) => row["./a.json"])!;
    expect(links["./a.json"]).toBe(links["./%61.json"]);
    expect(files[links["./a.json"]!]).toContain("runtime.commonJS(");
    for (const code of [
      "import data from './a.json';",
      "import data from './a.json' with {type:'text'};",
      "import data from './a.json' assert {type:'json'};",
      "import('./a.json', {with:{type:'json', extra:'value'}})",
      "import('./a.json', {with:{get type(){return 'json'}}})",
      "import('./a.json', options)",
      "import('./a.json?query', {with:{type:'json'}})",
    ]) {
      const bad = graph("import 'node:path';" + code);
      expect([...bad.unverified, ...bad.missingModules], code).not.toEqual([]);
    }
  });

  it("resolves CommonJS imports once and leaves wrong attributes out of the eager graph", () => {
    const linked = graph(`
      import c from "./entry.cjs";
      import("./%65ntry.cjs");
      import("./a.json");
      import("./sloppy.cjs", { with: { type: "json" } });
      import("./values.cjs", { with: { type: "unknown" } });
      import("./values.mjs", { with: { type: "json" } });
    `);
    expect(linked.unverified).toEqual([]);
    expect(linked.sources).toEqual([join(root, "test/main.mjs"), join(root, "test/entry.cjs")]);
    const { files, projectResolutions } = linked.modules!.onLibrary();
    const links = Object.values(projectResolutions).find((row) => row["./entry.cjs"])!;
    expect(links["./%65ntry.cjs"]).toBe(links["./entry.cjs"]);
    expect(files[links["./entry.cjs"]!]).toContain("module.exports");
    expect(files["./start.js"]).toContain("ERR_IMPORT_ATTRIBUTE_MISSING");
    expect(files["./start.js"]).toContain("ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE");
    expect(files["./start.js"]).toContain("ERR_IMPORT_ATTRIBUTE_UNSUPPORTED");
  });

  it("bounds file URLs to the checkout and keeps unsupported imports visible", () => {
    const file = join(root, "test/urls.cjs");
    function load(code: string) {
      writeFileSync(file, "'use strict'; const {pathToFileURL: toURL} = require('node:url'); " + code);
      return loadTestGraph(file, root, library);
    }
    const supported = load("import(toURL(__dirname + '/values.mjs'));");
    expect(supported.sources).toContain(join(root, "test/values.mjs"));
    for (const code of [
      "import('./entry.cjs', options)",
      "import('./values.mjs?x')",
      "import(globalThis.path)",
      "function f(toURL){ import(toURL(__dirname + '/values.mjs')); }",
      "import(toURL(__dirname + '/values.mjs', {windows: true}))",
      "import('./values')",
      "import('./dir')",
    ]) {
      const result = load(code);
      expect(result.unverified.join(), code).toContain("dynamic import");
    }
  });

  it("links ES import expressions relative to their caller without marking them eager", () => {
    const linked = graph(`import "node:path"; if (true) import("./values.mjs"); import("./dir/forward.mjs");`);
    expect(linked.unverified).toEqual([]);
    expect(linked.sources).toContain(join(root, "test/dir/lazy.mjs"));
    const { files, projectResolutions } = linked.modules!.onLibrary();
    const key = Object.keys(projectResolutions).find((key) => projectResolutions[key]!["./values.mjs"])!;
    expect(files[key]).toContain('import("./values.mjs")');
    expect(files[projectResolutions[key]!["./values.mjs"]!]).toContain("export let x");
  });

  it("isolates non-strict CommonJS bodies only in a module launcher", () => {
    const linked = graph('import "node:path"; import "./loose.js"; import "./strict.cjs";');
    expect(linked.unverified).toEqual([]);
    const start = linked.modules!.onLibrary().files["./start.js"]!;
    expect(start.match(/Function\(/g)).toHaveLength(1);
    const file = join(root, "test/only.cjs");
    writeFileSync(file, 'require("node:path"); require("./loose.js");');
    const script = loadTestGraph(file, root, library);
    expect(script.unverified).toEqual([]);
    expect(script.script!.onLibrary()).not.toContain("Function(");
    expect(graph('import "node:path"; import "./sloppy.cjs"; import("./absent.cjs");').unverified.join()).toContain(
      "dynamic import",
    );
  });

  it("keeps unresolved dynamic imports, unbound names and unknown metadata visible", () => {
    for (const code of [
      "if (true) import(globalThis.name)",
      "import('node:path', {with:{type:'json'}})",
      "import('node:unavailable')",
      "import('missing-package', options)",
      "import('./values.cjs', {with:{type:unknown}})",
      "import('./values.mjs?query')",
      "import(flag ? './values.mjs' : './absent.mjs')",
      "typeof require",
      "import.meta.resolve('path')",
    ])
      expect(graph("import 'node:path';" + code).unverified).not.toEqual([]);
    const alias = "import { createRequire } from 'module'; const load = createRequire(import.meta.url);";
    for (const use of ["load.resolve(name);", "load(name);", "export default load;"])
      expect(graph(alias + use).unverified.join()).toContain("created require");
  });
});

describe("ES entry on the same compiled Node library", () => {
  let runner: Awaited<ReturnType<typeof nodeTestRunner>>;
  beforeAll(async () => {
    runner = await nodeTestRunner(root, ...builtins);
  }, 600_000);
  afterAll(() => runner?.close());

  async function compare(source: string, name = "main.mjs", fresh = false) {
    const file = main(source);
    const invoked = join(root, "test", name);
    if (invoked !== file) symlinkSync(file, invoked);
    return runner.compare(root, name, fresh);
  }

  async function common(source: string) {
    writeFileSync(join(root, "test/main.cjs"), "'use strict';\n" + source);
    return runner.compare(root, "main.cjs");
  }

  it("keeps sloppy wrappers, strict siblings and ES callers in their own modes", async () => {
    const result = await compare(`
      import {createRequire} from "node:module";
      import loose from "./sloppy.cjs";
      import bare from "./loose.js";
      import strict from "./strict.cjs";
      import * as values from "./values.mjs";
      const require = createRequire(import.meta.url);
      if (!strict || bare !== globalThis || (function() { return this; })() !== undefined)
        throw Error("wrong sibling mode");
      if (require("./sloppy.cjs") !== loose || loose.data !== require("./a.json")) throw Error("cache");
      if (await loose.literal() !== values || await loose.computed() !== values) throw Error("import identity");
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("keeps the original function mode when the vm binding needs a module launcher", async () => {
    writeFileSync(
      join(root, "test/vm-main.cjs"),
      `
      const vm = require("node:vm");
      function loose(a) { arguments[0] = 9; return this === globalThis && a === 9; }
      if (!loose(1) || vm.runInNewContext("value + 1", {value: 41}) !== 42) throw Error("vm wrapper");
    `,
    );
    const result = await runner.compare(root, "vm-main.cjs");
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("shares static, computed and CommonJS JSON imports without eager cache entries", async () => {
    const result = await compare(`
      import {createRequire} from "node:module";
      import first from "./a.json" with {type:"json"};
      import {other} from "./json.mjs";
      const require = createRequire(import.meta.url);
      const path = require.resolve("./later.json");
      if (require.cache[path]) throw Error("not lazy");
      if (first.n !== 1 || first !== other || first !== require("./a.json")) throw Error("not shared");
      const ns = await import("./%61.json", {with:{type:"json"}});
      if (ns.default !== first || Object.keys(ns).join() !== "default") throw Error("wrong namespace");
      const source = "./later.json";
      const lazy = await import(source, {with:{type:"json"}});
      if (lazy.default.n !== 2 || lazy.default !== require("./later.json")) throw Error("wrong lazy value");
      if (await require("./json.cjs")() !== lazy) throw Error("wrong CJS import");
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("keeps dynamic CommonJS imports lazy and checks attributes even after a successful load", async () => {
    const result = await compare(`
      import {createRequire} from "node:module";
      const require = createRequire(import.meta.url);
      const file = require.resolve("./entry.cjs");
      const typed = () => import("./entry.cjs", {with:{type:"json"}});
      const data = () => import("./a.json");
      const pending = typed();
      if (require.cache[file]) throw Error("early evaluation");
      const rejected = async (result, code) => {
        try { await result; } catch (e) {
          if (e instanceof TypeError && e.code === code && e.message.includes("file:")) return;
          throw e;
        }
        throw Error("unexpected fulfillment");
      };
      await rejected(pending, "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE");
      if (require.cache[file]) throw Error("loaded on mismatch");
      const name = "./entry.cjs";
      const ns = await import(name);
      const again = await import("./%65ntry.cjs");
      if (ns !== again || ns.default !== require(name) || ns["module.exports"] !== ns.default || ns.value !== 2)
        throw Error("wrong namespace");
      await rejected(typed(), "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE");
      await rejected(data(), "ERR_IMPORT_ATTRIBUTE_MISSING");
      if ((await import("./a.json",{with:{type:"json"}})).default !== require("./a.json")) throw Error("JSON");
      await rejected(data(), "ERR_IMPORT_ATTRIBUTE_MISSING");
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("isolates valid and invalid requests for one URL from a CommonJS caller", async () => {
    const result = await common(`
      const load = js => import(js ? "./entry.cjs" : "./a.json", {with:{type:"json"}});
      Promise.allSettled([load(true), import("./entry.cjs"), load(false), import("./a.json")])
        .then(([wrong, cjs, data, missing]) => {
          if (wrong.reason.code !== "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE" ||
              missing.reason.code !== "ERR_IMPORT_ATTRIBUTE_MISSING" ||
              cjs.value.default !== require("./entry.cjs") || data.value.default !== require("./a.json"))
            throw Error("wrong results");
        });
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("preserves ES import timing, metadata, namespace identity and evaluation failures", async () => {
    const result = await compare(`
      import {original} from "./start.js";
      import {read} from "./dir/forward.mjs";
      import * as values from "./values.mjs";
      let count = 0;
      const __node_import_0 = 5;
      function choose() { count++; return "./lazy.mjs"; }
      globalThis.order = "start";
      const pending = import(choose());
      if (count !== 1 || globalThis.order !== "start") throw Error("not lazy");
      globalThis.order += ":sync";
      const [first, second, child] = await Promise.all([pending, import("./l%61zy.mjs"), read()]);
      if (first !== second || first.default !== 7 || child.default !== 8 || globalThis.order !== "start:sync:lazy")
        throw Error("bad identity or evaluation");
      const same = await import("./values.mjs");
      if (same !== values || original !== 23 || !import.meta.main || __node_import_0 !== 5) throw Error("wrong scope");
      try { await import("./throws.mjs"); } catch (e) {
        if (e.message === "evaluated lazily") globalThis.caught = true;
      }
      if (!globalThis.caught) throw Error("missing rejection");
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("shares builtin namespaces and rejects proven package misses lazily", async () => {
    const result = await compare(`
      import path from "path";
      import { createRequire } from "node:module";
      const require = createRequire(import.meta.url);
      import { tracingChannel } from "node:diagnostics_channel";
      const channel = tracingChannel("module.import");
      const seen = [];
      const handlers = { start(ctx) { seen.push(ctx); } };
      channel.subscribe(handlers);
      const first = await import("node:path");
      const choose = flag => import(flag ? "path" : "node:path");
      if (first.default !== path || first.sep !== "/" || first.default !== require("path") ||
          first !== await choose(true) || first !== await choose(false)) throw Error("builtin identity");
      let sync = true;
      const load = () => import("never-resolved");
      const pending = load().then(() => { throw Error("unexpected package"); }, error => {
        if (sync || error.code !== "ERR_MODULE_NOT_FOUND" || error.constructor !== Error ||
            error.message !== "Cannot find package 'never-resolved' imported from " + import.meta.filename ||
            "url" in error) throw error;
        return error;
      });
      sync = false;
      const error = await pending;
      const again = await load().catch(e => e);
      if (again === error || again.code !== error.code) throw Error("cached rejection");
      channel.unsubscribe(handlers);
      await choose(true);
      if (seen.map(ctx => ctx.url).join() !== "node:path,path,node:path,never-resolved,never-resolved" ||
          seen.some(ctx => ctx.parentURL !== import.meta.url || Object.getPrototypeOf(ctx) !== null))
        throw Error("import trace");
    `);
    expect(result, result.stderr || result.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass", missingModules: [], unverified: [] },
    });
  }, 300_000);

  it("reports an unexpected ES import choice even when its rejection is caught", async () => {
    const result = await compare(`
      const names = ["./values.mjs"];
      names[0] = "./entry.cjs";
      await import(names[0]).catch(() => {});
    `);
    expect(result).toMatchObject({
      exitCode: 0,
      row: { status: "fail", reason: "not provided: dynamic import ./entry.cjs" },
    });
  }, 300_000);

  it("loads ES imports lazily from each CommonJS caller and retains namespace identity", async () => {
    const observation = await common(`
      let calls = 0, done = false;
      process.emit = (event) => {
        if (event === "exit" && !done) throw Error("missing callback");
        return false;
      };
      if (require.cache[require.resolve("./entry.cjs")]) throw Error("early cache");
      function name() { calls++; return "./lazy.mjs"; }
      globalThis.order = "start";
      const pending = import(name());
      if (calls !== 1 || globalThis.order !== "start" || require.main !== module) throw Error("entry");
      globalThis.order += ":sync";
      Promise.all([pending, import("./l%61zy.mjs"), require("./dir/load.cjs")()]).then(([a,b,c]) => {
        if (a !== b || a.default !== 7 || c.default !== 8 || globalThis.order !== "start:sync:lazy") throw Error("load");
        done = true;
      });
    `);
    expect(observation, observation.stderr || observation.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it("reports an unexpected computed import even if the caller handles the rejection", async () => {
    const observation = await common(`
      const names = require("./names.cjs");
      // Direct assignments to names.get are linked candidates. Change the method through a parameter.
      function replace(target) { target.get = () => "./entry.cjs"; }
      replace(names);
      import(names.get()).catch(() => {});
    `);
    expect(observation).toMatchObject({
      exitCode: 0,
      row: { status: "fail", reason: "not provided: dynamic import ./entry.cjs" },
    });
  }, 300_000);

  it("shares live imports, built-ins and the CommonJS cache, including across two URLs", async () => {
    const name = process.platform === "win32" ? "main.mjs" : "alias.mjs";
    const observation = await compare(
      `
      import { createRequire } from "node:module";
      import path, {sep} from "node:path";
      import {totalmem} from "node:os";
      import {x, inc} from "./values.mjs";
      import * as a from "./values%2Emjs";
      import * as b from "./values.mjs";
      import c, {value} from "./entry.cjs";
      import encoded from "./v%61lues.cjs";
      import d, {main} from "./dep.mjs";
      const require = createRequire(import.meta.url);
      if (x !== 1 || a !== b || !sep || this !== undefined) throw Error("module");
      inc();
      if (await Promise.resolve(x) !== 2 || x !== a.x) throw Error("live binding");
      if (c !== d || value !== 2 || c !== require("./entry.cjs") || c.main !== undefined) throw Error("cache");
      if (require("path") !== path || require("./dir") !== 1) throw Error("resolution");
      if (encoded !== 4 || require("./v%61lues.cjs") !== 3) throw Error("URL resolution");
      if (totalmem() !== ${totalmem()}) throw Error("system memory");
      if (process.argv[1] !== ${JSON.stringify(join(root, "test", name))}) throw Error("argv");
      if (import.meta.filename !== ${JSON.stringify(join(root, "test/main.mjs"))} || main || !import.meta.main)
        throw Error("metadata");
    `,
      name,
    );
    expect(observation, observation.stderr || observation.row.reason).toMatchObject({
      exitCode: 0,
      phases: ["compile", "run"],
      row: { status: "pass" },
    });
  }, 300_000);

  it.each(["node:path", "./values.mjs", "./entry.cjs"])(
    "refuses an unused missing export of %s",
    async (specifier) => {
      const observation = await compare(`import "node:path"; import { missing } from "${specifier}";`);
      expect(observation.exitCode).toBe(1);
      expect(observation.phases).toEqual(["compile"]);
      expect(observation.row).toMatchObject({ status: "compile-refusal", reason: expect.stringContaining("missing") });
    },
    120_000,
  );

  it("reads a failure during module evaluation before the launcher can finish", async () => {
    const { exitCode, row } = await compare('import "node:path"; throw new Error("module failed");');
    expect(exitCode).toBe(1);
    expect(row).toMatchObject({ status: "fail", reason: "Error: module failed" });
  }, 300_000);

  it("observes a throw from a callback after evaluation with a fresh library", async () => {
    const observation = await compare(
      'import { setImmediate } from "node:timers"; setImmediate(() => { throw Error("late"); });',
      "main.mjs",
      true,
    );
    expect(observation).toMatchObject({
      exitCode: 1,
      phases: ["compile", "run"],
      row: { status: "fail", reason: "Error: late" },
    });
  }, 600_000);

  it("cannot load a hidden module from another program in the shared build", async () => {
    const { row, exitCode } = await compare(`
      import { createRequire } from "node:module";
      const read = createRequire(import.meta.url);
      try { read("internal/process/task_queues"); } catch {}
    `);
    expect(exitCode).toBe(0);
    expect(row).toMatchObject({ status: "fail", reason: "not provided: the module 'internal/process/task_queues'" });
  }, 300_000);

  it.each([
    ["fixture", "fail"],
    ["Windows only", "platform-skip"],
  ])(
    "classifies an explicit skip for %s just like a script",
    async (why, status) => {
      const reason = `1..0 # Skipped: ${why}`;
      const observation = await compare(`import "node:path"; console.log(${JSON.stringify(reason)});`);
      expect(observation.row).toMatchObject({ status, reason });
    },
    300_000,
  );
});
