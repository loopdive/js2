// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { startupOptions } from "../scripts/node/lib/startup-options.mts";
import { rejectedSources } from "../scripts/node/tests/unverified.mts";
import { sourceFacts } from "../scripts/node/tests/source-facts.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { ES_LIBRARY, nodeTestRunner } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2 require esm ")));
function write(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
for (const [file, text] of Object.entries(ES_LIBRARY)) write(file, text);
write("lib/internal/v8/startup_snapshot.js", "");
// The shared library does not expose a constructor. Link the formatter
// from its original declaration just as the runner does with Node's file.
write(
  "lib/internal/errors.js",
  `
  E("ERR_REQUIRE_ASYNC_MODULE", function(file, parent, locations) {
    if (arguments.length !== 3 || locations !== undefined) throw Error("wrong arguments");
    this.requireStack = require("internal/modules/helpers").getRequireStack(parent);
    if (this.requireStack.length !== 1 || this.requireStack[0] !== parent.filename) throw Error("wrong require stack");
    return file;
  }, Error);
`,
);
write(
  "test/value.mjs",
  `
  globalThis.runs++;
  export let value = 1;
  export function inc() { value++; }
`,
);
write("test/forward.mjs", 'export { value } from "./value.mjs";');
write("test/default.mjs", "export default 7;");
write("test/custom.mjs", "export const __esModule = false; export default 8;");
write("test/direct.mjs", 'const x = {}; export {x as "module.exports"}; export default 1;');
write("test/later.mjs", "globalThis.started = true; export const value = await Promise.resolve(3);");
write("test/async.mjs", 'export * from "./later.mjs";');
write("test/fail.mjs", 'throw new Error("load failed");');

write("test/node_modules/shared/package.json", JSON.stringify({ type: "module", main: "value.js" }));
write("test/node_modules/shared/value.js", "export const key = {};");
write(
  "test/node_modules/choice/package.json",
  JSON.stringify({ exports: { import: "./for-import.mjs", require: "./for-require.cjs" } }),
);
write("test/node_modules/choice/for-import.mjs", "export const kind='import';");
write("test/node_modules/choice/for-require.cjs", "exports.kind='require';");
write("test/forward-package.mjs", 'export * from "shared"; export {kind} from "choice";');

const common = write("test/lib/first.cjs", "globalThis.runs++; module.exports = { value: 1 };");
const esm = write(
  "test/lib/second.mjs",
  "globalThis.runs++; const exports = { value: 2 }; export const value = exports.value;",
);
const owner = write("test/lib/owner.cjs", "exports.load = require;");

const library = new NodeLibrary(root);
const graph = (source: string) => loadTestGraph(write("test/entry.cjs", source), root, library);

it("distinguishes resolve, disabled require and explicitly re-enabled require", () => {
  const args = ["--no-require-module", "--experimental_require_module"];
  expect(startupOptions(args)).toEqual({
    startup: { execArgv: args, values: { "--require-module": true } },
    unsupported: [],
  });
  const lookup = graph("require.resolve('./value.mjs');");
  expect(lookup.sources).not.toContain(join(root, "test/value.mjs"));
  const off = graph("// Flags: --no-experimental-require-module\nrequire('./value.mjs');");
  expect(off.sources).not.toContain(join(root, "test/value.mjs"));
  const on = graph("// Flags: " + args.join(" ") + "\nrequire('./value.mjs');");
  expect(on.unverified).toEqual([]);
  expect(on.modules?.onLibrary().files["./start.js"]).toContain("import defer");
});

let runner: Awaited<ReturnType<typeof nodeTestRunner>>;
beforeAll(async () => {
  runner = await nodeTestRunner(root, "process", "timers", "internal/process/task_queues");
}, 600_000);
afterAll(() => {
  runner?.close();
  rmSync(root, { recursive: true, force: true });
});

async function compare(file: string, source: string) {
  write("test/" + file, source);
  const observed = await runner.compare(root, file);
  expect(observed, observed.stderr || observed.row.reason).toMatchObject({
    exitCode: 0,
    phases: ["compile", "run"],
    row: { status: "pass", unverified: [] },
  });
}

it("runs a direct require once and shares live bindings with later imports across cache eviction", async () => {
  await compare(
    "load.cjs",
    `'use strict';
    const pkg = require("shared");
    const forwarded = require("./forward-package.mjs");
    if (forwarded.key !== pkg.key || forwarded.kind !== "import" || require("choice").kind !== "require") throw Error("package");
    globalThis.runs = 0;
    const file = require.resolve("./value.mjs");
    if (require.cache[file]) throw Error("early");
    const via = require("./forward.mjs");
    if (via.value !== 1 || globalThis.runs !== 1 || require.cache[file]) throw Error("indirect");
    const ns = require("./value.mjs");
    const record = require.cache[file];
    if (!record.loaded || record.exports !== ns) throw Error("cache");
    ns.inc();
    delete require.cache[file];
    if (require("./value.mjs") !== ns || require.cache[file] === record || via.value !== 2) throw Error("eviction");
    if (require("./default.mjs").__esModule !== true || require("./custom.mjs").__esModule !== false) throw Error("marker");
    if (require("./direct.mjs") !== require("./direct.mjs") || "default" in require("./direct.mjs")) throw Error("override");
    import("./value.mjs").then(other => { if (other !== ns || other.value !== 2 || globalThis.runs !== 1) throw Error("identity"); });
  `,
  );
}, 300_000);

it("keeps a failed require out of the cache and rejects nested top-level await before evaluation", async () => {
  await compare(
    "retry.mjs",
    `
    import {createRequire} from "node:module";
    const load = createRequire(import.meta.url);
    const file = load.resolve("./async.mjs");
    for (let i=0; i<2; ++i) {
      try { load("./async.mjs"); throw Error("accepted"); }
      catch (e) {
        // Node v24.24 exposes requireStack. v25.9 reports the caller in the message.
        const caller = e.requireStack ? e.requireStack[0] === import.meta.filename : e.message.includes(import.meta.filename);
        if(e.code !== "ERR_REQUIRE_ASYNC_MODULE" || !caller) throw e;
      }
      if (globalThis.started || load.cache[file]) throw Error("early evaluation");
    }
    try { load("./fail.mjs"); throw Error("missed throw"); }
    catch (e) { if (e.message !== "load failed" || load.cache[load.resolve("./fail.mjs")]) throw e; }
    const later = await import("./async.mjs");
    if (!globalThis.started || later.value !== 3 || load.cache[file]) throw Error("retry");
  `,
  );
}, 300_000);

// #10936. The caller supplies the names, the wrapper supplies the base.
it("retains the original base for loop inputs passed to a forwarded wrapper", () => {
  const g = graph(`
    const { load } = require('./lib/owner.cjs');
    const items = [['./first.cjs', 1], ['./second.mjs', 2]];
    for (const [id] of items) { load(id); load(id); }
  `);
  expect(g.unverified).toEqual([]);
  expect(g.sources.slice(1)).toEqual([owner, common, esm]);
});

it("keeps oversized, mutable and unknown loop inputs out of the linked candidates", () => {
  for (const loop of [
    "const id of ['./lib/first.cjs',unknown]",
    "let id of ['./lib/first.cjs']",
    "const id of " + JSON.stringify(Array(65).fill("./lib/first.cjs")),
    "const id of ['./lib/first.cjs', ...unknown]",
  ]) {
    const g = graph("for (" + loop + ") require(id);");
    expect(g.sources, loop).toHaveLength(1);
    expect(g.conditionalModules, loop).not.toEqual([]);
  }
});

it("distinguishes a module-local binding from an absent wrapper name", () => {
  const reasons = (code: string) => [...sourceFacts("read.mjs", code).unverified];
  expect(reasons("const exports = {}; export default exports;")).toEqual([]);
  for (const code of [
    "{ const exports = {}; } void exports;",
    "const exports = {}; globalThis.exports;",
    "module.exports = 1;",
    "const require = something; require(id);",
  ])
    expect(reasons(code).join(), code).toContain("which Node defines");
});

it("allows only strict comparisons without letting a constructor call or escape go unchecked", () => {
  const reasons = (code: string) => [...sourceFacts("read.cjs", code).unverified];
  expect(reasons("obj.constructor === Object; Object !== obj['constructor'];")).toEqual([]);
  for (const code of [
    "fn.constructor('x') === Object;",
    "const x=fn.constructor;",
    "use(fn['constructor']);",
    "fn.constructor == x;",
    "obj.constructor === eval('1');",
  ])
    expect(reasons(code).join(), code).toContain("from a string");
});

it("loads each loop target once and preserves identity across iterations", async () => {
  const source = `
    'use strict';
    globalThis.runs = 0;
    const ids = ['./lib/first.cjs', './lib/second.mjs', './lib/first.cjs'];
    let total = 0;
    for (const id of ids) {
      const first = require(id);
      if (first !== require(id)) throw Error('different');
      total += first.value;
    }
    if (total !== 4 || globalThis.runs !== 2) throw Error('count');
  `;
  const g = graph(source);
  expect(g.sources.slice(1)).toEqual([common, esm]);
  expect(g.unverified).toEqual([]);
  await compare("loop.cjs", source);
}, 300_000);

it("shares data modules across re-exports, require and import while keeping fragments distinct", async () => {
  const id =
    "data:text/javascript," +
    encodeURIComponent(
      "export default { text: 'Grüße', url: import.meta.url, main: import.meta.main, file: import.meta.filename };",
    );
  const first = id + "#one.json";
  const second = id + "#two";
  const base64 = "data:application/javascript;base64," + Buffer.from("export default 42").toString("base64");
  write("test/forward-data.mjs", `export {default as data} from "${first}";`);
  await compare(
    "data.cjs",
    `
    'use strict';
    const { data } = require('./forward-data.mjs');
    (async () => {
      const first = await import("${first}");
      const second = await import("${second}");
      if (first.default !== data || second.default === data) throw Error("module identity");
      if (data.url !== "${first}" || second.default.url !== "${second}") throw Error("URL identity");
      if (data.main !== false || data.file !== undefined || data.text !== 'Grüße') throw Error("metadata");
      if ((await import("${base64}")).default !== 42) throw Error("base64");
    })();
  `,
  );
}, 600_000);

it("verifies data module source as ESM and refuses unsupported requests", () => {
  const invalid = "data:text/javascript,export const broken =";
  expect(rejectedSources([invalid]).join()).toContain("SyntaxError");
  const valid = "data:text/javascript,throw Error('must never execute')";
  expect(rejectedSources([valid])).toEqual([]);
  expect(graph(`import("data:text/javascript,import './other.mjs'");`).unverified.join()).toContain(
    "unsupported request from data URL",
  );
  for (const code of [
    'import("data:text/javascript,export default 1", {with:{type:unknown}});',
    'import("data:application/json,1", {with:{get type(){return "json"}}});',
    'import("data:application/wasm;base64,AGFzbQ==");',
    'import("data:application/json,1", {with:{type:"json",other:"cache-sensitive"}});',
    'import("data:text/javascript,export{}",{with:{other:"cache-sensitive"}});',
  ])
    expect(graph(code).unverified.join(), code).toContain("unverified ES request");
  const file = write("test/unlinked.mjs", 'import "data:application/json,1";');
  expect(loadTestGraph(file, root, library).unverified.join()).toContain("unverified ES request");
});

it("shares typed data across static and dynamic imports without entering require.cache", async () => {
  const id = "data:application/json," + encodeURIComponent('{"__proto__":8,"value":42}');
  write("test/typed.mjs", `export {default as data} from "${id}" with {type:"json"};`);
  await compare(
    "typed.cjs",
    `
    'use strict';
    const { data } = require('./typed.mjs');
    (async () => {
      const first = await import("${id}",{with:{type:"json"}});
      const second = await import("${id}",{with:{type:"json"}});
      const other = await import("${id}#other",{with:{type:"json"}});
      if (first !== second || first.default !== data || other.default === data) throw Error("module identity");
      if (data.value !== 42 || data.__proto__ !== 8 || require.cache["${id}"]) throw Error("JSON");
      if ((await import("data:application/json;base64,MA==",{with:{type:"json"}})).default !== 0) throw Error("base64");
    })();
  `,
  );
}, 600_000);

it("rejects data imports at the call site in Node loader order", async () => {
  await compare(
    "errors.cjs",
    `
    'use strict';
    async function check(p, kind, code, message) {
      try { await p; } catch (e) {
        if (!(e instanceof kind) || e.code !== code || message && e.message !== message) throw e;
        return e;
      }
      throw Error("import succeeded");
    }
    (async () => {
      await check(import("data:text/plain,x",{with:{type:"css"}}),RangeError,"ERR_UNKNOWN_MODULE_FORMAT",
        "Unknown module format: text/plain for URL data:text/plain,x");
      await check(import("data:text/css,x",{with:{extra:"no"}}),TypeError,"ERR_IMPORT_ATTRIBUTE_UNSUPPORTED");
      const bad = await check(import("data:text/javascript;base64,!!!"),TypeError,"ERR_INVALID_URL");
      if(bad.input !== "data:text/javascript;base64,!!!") throw Error("invalid input");
      await check(import("data:text/javascript,throw Error('must never execute')",{with:{type:"json"}}),
        TypeError,"ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE");
      await check(import("data:application/json,1"),TypeError,"ERR_IMPORT_ATTRIBUTE_MISSING");
      await check(import("data:application/json,1",{assert:{type:"json"}}),TypeError,"ERR_IMPORT_ATTRIBUTE_MISSING");
      await check(import("data:text/javascript,export const = 1"),SyntaxError,undefined);
      await check(import("data:text/javascript,import 'data:application/json,1'"),TypeError,"ERR_IMPORT_ATTRIBUTE_MISSING");
      await check(import("data:application/json,%7B",{with:{type:"json"}}),SyntaxError,undefined);
    })();
  `,
  );
}, 600_000);

it("links only bounded encoded requests and respects local bindings", () => {
  const valid = graph(`
    {const module = import("data:text/javascript," + encodeURIComponent("export default 1")); module.then(()=>{});}
    import("data:application/javascript;base64," + Buffer.from("export default 42").toString("base64"));
  `);
  expect(valid.sources.filter((file) => file.startsWith("data:"))).toEqual([
    "data:text/javascript,export%20default%201",
    "data:application/javascript;base64,ZXhwb3J0IGRlZmF1bHQgNDI=",
  ]);
  expect(valid.unverified.join()).not.toContain("lacks the name module");
  for (const code of [
    'function f(encodeURIComponent){return import(encodeURIComponent("a"));}',
    'function f(Buffer){return import(Buffer.from("a").toString("base64"));}',
    'import(Buffer.from("a","hex").toString("base64"));',
    "import(encodeURIComponent(globalThis.input));",
  ])
    expect(graph(code).unverified.join(), code).toContain("dynamic import");
  expect(graph("module.unknown;").unverified.join()).toContain("lacks the name module");
});
