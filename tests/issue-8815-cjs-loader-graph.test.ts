// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8815 — CommonJS on the Prepared path. Each program runs three times: as written in Node, as the loader graph (plain
// ES modules) in Node, and compiled from the loader graph. All three must agree.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.ts";
import { cjsExportNames } from "../src/cjs-export-names.ts";
import { ModuleResolver } from "../src/index.ts";
import { withNodeModules } from "../src/node-library/with-node-modules.ts";
import { resolveCjsLoaderGraph } from "../src/resolve/cjs-loader-graph.ts";
import type { KeyedProjectGraph } from "../src/resolve.ts";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.ts";
import { ts } from "../src/ts-api.ts";

type Files = Record<string, string>;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writeTree(files: Files): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-8815-")));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

function graphOf(root: string, entry: string, externals: string[] = []): { graph: KeyedProjectGraph; key: string } {
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", externals });
  const graph = resolveCjsLoaderGraph(join(root, entry), root, resolver);
  expect(resolver.getDiagnostics()).toEqual([]);
  return { graph, key: graph.fileKeys.get(join(root, entry))! };
}

/** `result` of the module, printed by a Node process of its own. */
function runInNode(file: string): string {
  const script = `import(${JSON.stringify(pathToFileURL(file).href)}).then((m) => process.stdout.write(String(m.result())))`;
  return execFileSync(process.execPath, ["--no-warnings", "-e", script], { encoding: "utf8" });
}

/** Writes the graph's ES modules with their edges as relative paths, and runs `key`. */
function runGraphInNode({ files, projectResolutions }: KeyedProjectGraph, key: string): string {
  const modules: Files = {};
  for (const [name, text] of Object.entries(files)) {
    let linked = text;
    for (const [specifier, target] of Object.entries(projectResolutions[name] ?? {})) {
      const path = posix.relative(posix.dirname(name), target);
      for (const keyword of ["from", "import"])
        linked = linked.replaceAll(`${keyword} ${JSON.stringify(specifier)}`, `${keyword} "./${path}.mjs"`);
    }
    modules[`${name}.mjs`] = linked;
  }
  return runInNode(join(writeTree(modules), `${key}.mjs`));
}

/** The compiled `result()`, read one character at a time. */
async function runCompiled({ files, projectResolutions }: KeyedProjectGraph, key: string) {
  const driver = `import { result } from ${JSON.stringify(key)};
let text = "";
export function prepare() { text = String(result()); return text.length; }
export function at(index) { return text.charCodeAt(index); }
`;
  const typed = typedEntryProgram(driver, [
    { name: "prepare", arity: 0 },
    { name: "at", arity: 1 },
  ]);
  const build = await compilePreparedBenchmark(
    { files: { ...files, ...typed.files }, entry: typed.entry, projectResolutions },
    { target: "standalone" },
  );
  if (!build.ok) return build;
  const { instance } = await WebAssembly.instantiate(build.binary, {});
  const exports = instance.exports as Record<string, (index?: number) => number>;
  exports.__module_init?.();
  let text = "";
  for (let index = 0, length = exports.prepare!(); index < length; index++)
    text += String.fromCharCode(exports.at!(index));
  return text;
}

/** An entry `main.mjs` that gives `expression` over what `imports` binds. */
const main = (imports: string, expression: string): Files => ({
  "main.mjs": `${imports}\nexport function result() { return ${expression}; }\n`,
});

const LOG = { "log.js": "module.exports = [];" };

const jsonRows = Array.from({ length: 513 }, (_, i) => [[i, i + 1], i % 4, String.fromCodePoint(i + 0x10000)]);
const jsonData = String.raw`{"rows":${JSON.stringify(jsonRows)},"extra":[-0,1e999,-1e999,{"\u005f_proto__":1,"__proto__":2}]}`;
const jsonProperties = Array.from({ length: 257 }, (_, i) => `"k${i}":${i}`).join(",");
const jsonObject = String.raw`{"first":1,${jsonProperties},"\u005f_proto__":null,"3":-0,"__proto__":2,"k2":99}`;

const PROGRAMS: Record<string, Files> = {
  "module.exports replaced by a function": {
    ...main(`import f from "./f.js";`, `f(2) + "," + f.twice(4)`),
    "f.js": "module.exports = function (x) { return x + 1; };\nmodule.exports.twice = function (x) { return x * 2; };",
  },
  "a cycle sees the exports so far": {
    ...main(`import a from "./a.js";`, `a.done + "," + a.seen + "," + a.late()`),
    "a.js":
      "exports.done = false;\nvar b = require('./b');\nexports.seen = b.seen;\nexports.late = b.late;\nexports.done = true;",
    "b.js": "var a = require('./a');\nexports.seen = a.done;\nexports.late = function () { return a.done; };",
  },
  "a conditional require loads nothing else": {
    ...main(`import a from "./a.js";\nimport log from "./log.js";`, `a.pick(true) + "," + log.join("")`),
    ...LOG,
    "a.js": "exports.pick = function (yes) { return yes ? require('./yes') : require('./no'); };",
    "yes.js": "require('./log').push('y');\nmodule.exports = 'yes';",
    "no.js": "require('./log').push('n');\nmodule.exports = 'no';",
  },
  "a module runs where it is first required, and once": {
    ...main(`import "./a.js";\nimport log from "./log.js";`, `log.join("")`),
    ...LOG,
    "a.js": "const log = require('./log');\nlog.push('1');\nrequire('./b');\nlog.push('2');\nrequire('./b');",
    "b.js": "require('./log').push('b');",
  },
  "files evaluated as modules keep the order of the ones loaded on demand": {
    ...main(`import "./a.js";\nimport "./z.js";\nimport log from "./log.js";`, `log.join("")`),
    ...LOG,
    "a.js":
      "function late() { return require('./z'); }\nconst log = require('./log'), b = require('./b');\nconst { c } = require('./c');\nconst d = require('./d');\nlog.push('a' + c);\nif (b) late();",
    "b.js": "const e = require('./e');\nrequire('./log').push('b' + e);\nmodule.exports = e;",
    "c.js": "Object.defineProperty(exports, 'c', { get: function () { require('./log').push('g'); return 1; } });",
    "d.js": "require('./log').push('d');",
    "e.js": "require('./log').push('e');\nmodule.exports = 5;",
    "z.js": "require('./log').push('z');",
  },
  "this is exports": {
    ...main(`import a from "./a.js";`, `a.same + "," + a.arrow + "," + a.umd`),
    "a.js":
      "exports.same = this === exports && this === module.exports;\nexports.arrow = (() => this === exports)();\n(function (root) { root.umd = 1; })(this);",
  },
  "exports is an alias until it is replaced": {
    ...main(`import a from "./a.js";`, `a.kept + "," + a.lost + "," + a.both`),
    "a.js":
      "exports.lost = 1;\nmodule.exports = { kept: 2 };\nexports.lost = 3;\nexports = module.exports;\nexports.both = 4;",
  },
  "a file may declare exports again": {
    ...main(`import a from "./a.js";`, `a.x + "," + a.y`),
    "a.js": "var exports = module.exports = { x: 1 };\nvar x = require('./b');\nexports.y = x;",
    "b.js": "module.exports = 2;",
  },
  "a require binding with defaults and a rest": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js": "const { x = 5, y, ...rest } = require('./b');\nmodule.exports = [x, y, Object.keys(rest).length].join();",
    "b.js": "module.exports = { y: 1, z: 2, w: 3 };",
  },
  "a require of the file's own is left alone": {
    ...main(`import a from "./a.js";`, `a.bundled + "," + a.local`),
    "a.js":
      "exports.bundled = (function (modules) { function load(id) { return modules[id](load); } return load(0); })([function (require) { return require(1) + 1; }, function () { return 41; }]);\nexports.local = (function () { function require(id) { return 'own ' + id; } return require('./b'); })();",
    "b.js": "module.exports = 'b';",
  },
  "a missing module can be caught": {
    ...main(`import a from "./a.js";`, `a.code + "," + a.message`),
    "a.js":
      "try { require('./missing'); } catch (error) { exports.code = error.code; exports.message = error.message.split('\\n')[0]; }",
  },
  "a module that throws is loaded again": {
    ...main(`import a from "./a.js";\nimport log from "./log.js";`, `a.second + "," + log.join("")`),
    ...LOG,
    "a.js":
      "try { require('./b'); } catch (error) { exports.first = error.message; }\nexports.second = require('./b').ok;",
    "b.js":
      "const log = require('./log');\nlog.push('b');\nif (log.length < 2) throw new Error('first');\nexports.ok = 'ok';",
  },
  "large JSON arrays and unusual numbers across chunk boundaries (#10275)": {
    ...main('import answer from "./read.cjs";', "answer"),
    "data.json": jsonData,
    "read.cjs": `
      const fail = () => { throw Error("user code ran"); };
      const iterator = Array.prototype[Symbol.iterator];
      Array.prototype[Symbol.iterator] = fail;
      Object.defineProperty(Array.prototype, "256", { set: fail, configurable: true });
      const data = require("./data.json");
      delete Array.prototype[256];
      Array.prototype[Symbol.iterator] = iterator;
      const rows = data.rows;
      let sum = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        sum += row[0][0] + row[0][1] + row[1] + row[2].charCodeAt(1);
      }
      const extra = data.extra;
      module.exports = [rows.length, sum, data === require("./data"), 1 / extra[0], extra[1], extra[2],
        Object.keys(extra[3])[0], extra[3]["__proto__"]].join("|");
    `,
  },
  "wide JSON objects retain key order, own __proto__ and the last duplicate value (#10275)": {
    ...main('import answer from "./read.cjs";', "answer"),
    "wide.json": jsonObject,
    "read.cjs": `
      const value = require("./wide.json");
      const keys = Object.keys(value);
      module.exports = [keys.length, keys[0], keys[1], keys[4], keys[258], keys[259],
        value.k2, value.k256, 1 / value[3], value["__proto__"],
        Object.getPrototypeOf(value) === Object.prototype].join("|");
    `,
  },
  "JSON array beyond the dense literal limit ignores inherited setters (#10275)": {
    ...main('import answer from "./read.cjs";', "answer"),
    "long.json": JSON.stringify(Array.from({ length: 16385 }, (_, i) => i)),
    "read.cjs": `
      let hits = 0;
      Object.defineProperty(Array.prototype, "16384", { set() { hits++; }, configurable: true });
      const values = require("./long.json");
      if (hits || values.length !== 16385) throw Error("reservation");
      for (let i = 0; i < values.length; i++) if (values[i] !== i) throw Error("index " + i);
      const probe = [];
      probe[16384] = 1;
      delete Array.prototype[16384];
      module.exports = values[16384] + "," + hits;
    `,
  },
  "JSON, by name and by extension": {
    ...main(`import a from "./a.js";`, `a.version + "," + a.same + "," + a.list`),
    "a.js":
      "const data = require('./data.json');\nexports.version = data.version;\nexports.same = data === require('./data');\nexports.list = data.list.length;",
    "data.json": `{ "version": "1.2.3", "list": [1, null, { "a": true }] }`,
  },
  "JSON with a key __proto__, escaped or nested, or as a value": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js":
      "module.exports = [Object.keys(require('./escaped.json')), Object.keys(require('./nested.json').list[0]), require('./value.json').a].join();",
    "escaped.json": `{ "\\u005f_proto__": { "a": 1 } }`,
    "nested.json": `{ "list": [{ "b": 1, "__proto__": null }] }`,
    "value.json": `{ "a": "__proto__" }`,
  },
  "an ES module that creates its require (#9551)": {
    ...main(`import { version } from "./version.mjs";\nimport log from "./log.js";`, `version + "," + log.join("")`),
    ...LOG,
    "version.mjs":
      "import { createRequire } from 'module';\nconst require = createRequire(import.meta.url);\nrequire('./log').push('v');\nexport const { version } = require('./data.json');\nif (version === '0') require('./other');\nrequire('./log').push('w');",
    "data.json": `{ "version": "1.2.3" }`,
    "other.js": "require('./log').push('o');",
  },
  "a created require by another name, of modules and of missing ones (#9551)": {
    ...main(
      `import { createRequire as make } from "node:module";\nimport * as own from "./b.mjs";\nconst load = make(import.meta.url);
const code = (id) => { try { return typeof load("./missing"); } catch (error) { return error.code; } };
function shadowed(load) { return load("./b.mjs"); }`,
      `[code(), load("./b.mjs").b === own.b, load("./a").a, shadowed((id) => id.length), load("./a") === load("./a.js")].join()`,
    ),
    "a.js": "exports.a = 'a';",
    "b.mjs": "export const b = {};",
  },
  "what an ES module imports runs before what its created require loads (#9551)": {
    ...main(
      `import "./x1.js";\nimport "./x2.js";\nimport log from "./log.js";\nimport module from "node:module";\nconst load = module.createRequire(import.meta.url);`,
      `[load("./x2.js"), load("./y.js"), log.join("")].join()`,
    ),
    ...LOG,
    "x1.js": "require('./log').push('1');",
    "x2.js": "require('./log').push('2');\nmodule.exports = 2;",
    "y.js": "require('./log').push('y');\nmodule.exports = require('./x2.js') + 1;",
  },
  "JSON that is not valid throws where it is required": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js": "try { module.exports = require('./bad.json').a; } catch (error) { module.exports = error.name; }",
    "bad.json": "{ a: 1 }",
  },
  "an ES module imports default and names": {
    ...main(`import d, { a, renamed as b } from "./a.js";`, `a + "," + b + "," + d.a + "," + d.hidden`),
    "a.js": "exports.a = 1;\nexports['renamed'] = 2;\nexports['hid' + 'den'] = 3;",
  },
  "an ES module imports a namespace": {
    ...main(`import * as ns from "./a.js";`, `ns.a + "," + ns.default.a + "," + ns.b`),
    "a.js": "const a = 1, b = 2;\nmodule.exports = { a, b };",
  },
  "an ES module sees the names of what a file re-exports": {
    ...main(`import { a, b } from "./index.js";`, `a + b`),
    "index.js": "module.exports = require('./all');",
    "all.js":
      "Object.defineProperty(exports, '__esModule', { value: true });\nvar _a = require('./a');\nObject.keys(_a).forEach(function (key) {\n  if (key === 'default' || key === '__esModule') return;\n  exports[key] = _a[key];\n});\nexports.b = 'b';",
    "a.js": "exports.a = 'a';",
  },
  "a package chooses by process.env and by the require condition": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js":
      "if (process.env.JS2_8815 === 'x') { module.exports = 'never'; } else { module.exports = require('dep') + (function () { return process.env.JS2_8815 === undefined; })(); }",
    "node_modules/dep/package.json": `{ "name": "dep", "exports": { "import": "./esm.mjs", "require": "./cjs.js" } }`,
    "node_modules/dep/esm.mjs": "export default 'esm';",
    "node_modules/dep/cjs.js": "module.exports = 'cjs';",
  },
  "a named export is read once, when the file has run, and is undefined if its getter throws": {
    ...main(
      `import d, { a, b, c } from "./a.js";\nimport log from "./log.js";`,
      `[a, b, c, a, log.join("")].join() + (() => { try { return d.a; } catch (error) { return error.message; } })()`,
    ),
    ...LOG,
    "a.js":
      "const log = require('./log');\nObject.defineProperty(exports, 'b', { enumerable: true, get: function () { return late.b; } });\nObject.defineProperty(exports, 'a', { enumerable: true, get: function () { return late.a; } });\nexports.c = 3;\nvar late = { get a() { log.push('a'); throw new Error('no a'); }, get b() { log.push('b'); return 'b'; } };\nlog.push('run ');",
  },
  "a getter over a module that is not loaded yet": {
    ...main(`import { x, y } from "./a.js";`, `x + "," + y`),
    "a.js":
      "Object.defineProperty(exports, 'x', { enumerable: true, get: function () { return b.x; } });\nexports.y = 2;\nvar b;",
  },
  "only own properties of module.exports are named exports": {
    ...main(`import a, { x, y, toString as t } from "./a.js";`, `String(x) + "," + a.x + "," + y + "," + typeof t`),
    "a.js":
      "function F() {}\nF.prototype.x = 'inherited';\nif (0) { exports.x = 1; exports.toString = 1; }\nmodule.exports = new F();\nmodule.exports.y = exports.y = 'own';",
  },
  "the file's own module, exports and require in inner scopes and patterns": {
    ...main(`import a from "./a.js";\nimport b from "./b.js";`, `a.x + "," + b.x`),
    "a.js": "exports.x = 'good';\nmodule = { exports: { x: 'bad' } };",
    "b.js":
      "exports.x = 'good';\ntry { throw { exports: {} }; } catch (module) { module.exports = 'bad'; }\n(function (module, exports) { module.exports = exports.x = 'bad'; })({}, {});\n{ let module = {}; const require = 1; module.exports = require; }",
  },
  "require with more arguments, of a template, on module": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js": "module.exports = [require('./b', 0), require(`./b`), module.require('./b'), typeof require].join();",
    "b.js": "module.exports = 'b';",
  },
  "names like the loader's own": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js": "function __cjs_dep0() { return 'mine'; }\nmodule.exports = __cjs_dep0() + require('./b')();",
    "b.js": "function __cjs_load() { return 'b'; }\nmodule.exports = __cjs_load;",
  },
  "require.main in a program started by an ES module": {
    ...main(`import a from "./a.js";`, `a`),
    "a.js": "module.exports = require.main === module ? 'main' : 'library';",
  },
  "a counter behind files that only forward": {
    ...main(`import f from "./a.js";\nimport { g } from "./b.js";`, `f(3) + "," + g(3)`),
    "a.js": "module.exports = require('./x');",
    "b.js":
      "Object.defineProperty(exports, '__esModule', { value: true });\nexports.g = void 0;\nvar _x = _interopRequireDefault(require('./x'));\nfunction _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }\nexports.g = function (n) { return _x.default(n); };",
    "x.js":
      "'use strict';\nlet count = 0;\nfunction inc() { count++; return count; }\nmodule.exports = function f(n) { inc(); return inc() + n; };",
  },
  "a store between two requires is seen by the second": {
    ...main(`import a from "./a.js";`, `a.seen`),
    "a.js": "module.exports = require('./b');\nmodule.exports.z = 1;\nmodule.exports.seen = require('./c').v;",
    "b.js": "module.exports = {};",
    "c.js": "exports.v = require('./b').z;",
  },
  "files run in the order of their requires, not of their names": {
    ...main(
      `import a from "./a.js";\nimport z from "./z.js";\nimport c from "./c.js";\nimport log from "./log.js";`,
      `a + "," + z + "," + c + "," + log.join("")`,
    ),
    ...LOG,
    "a.js": "var z = require('./setup'), c = require('./lib');\nmodule.exports = c.v;",
    "setup.js": "require('./cfg').on = true;\nrequire('./log').push('setup ');",
    "lib.js": "var g = require('./cfg');\nexports.v = g.on;\nrequire('./log').push('lib ');",
    "cfg.js": "module.exports = { on: false };",
    "z.js": "require('./log').push('z ');\nmodule.exports = require('./y')();",
    "y.js": "const log = require('./log'), cfg = require('./cfg');\nlog.push('y ');\nmodule.exports = () => cfg.on;",
    "c.js": "require('./log').push('c');\nmodule.exports = require('./b') + require('./a');",
    "b.js": "module.exports = 'b';",
  },
  "a branch that is not taken loads nothing": {
    ...main(`import "./a.js";\nimport log from "./log.js";`, `log.join("")`),
    ...LOG,
    "a.js": "var x = 0 ? require('./b') : 1;\nvar y = 0 && require('./b');\nvar z = require('./c');",
    "b.js": "require('./log').push('b');",
    "c.js": "require('./log').push('c');",
  },
  "a file that returns, after a #! line": {
    ...main(`import a from "./a.js";`, `a.early + "," + a.late`),
    "a.js": "#!/usr/bin/env node\nexports.early = 1;\nif (exports.early) return;\nexports.late = 2;",
  },
  "the namespace of an ES module, as CommonJS sees it": {
    ...main(
      `import a from "./a.js";`,
      `[a.named.x, Object.keys(a.named), a.both.default, a.both.__esModule, Object.keys(a.both), a.replaced]`,
    ),
    "a.js":
      "exports.named = require('./named.mjs');\nexports.both = require('./both.mjs');\nexports.replaced = require('./replaced.mjs');",
    "named.mjs": "export let x = 1;\nexport function bump() { x++; }\nbump();",
    "both.mjs": "export const y = 1;\nexport default 'd';",
    "replaced.mjs": `const value = 'whole';\nexport { value as "module.exports" };\nexport default 1;`,
  },
};

describe("#8815 CommonJS as Node runs it", () => {
  it.each(Object.entries(PROGRAMS))("%s", { timeout: 120_000 }, async (_name, files) => {
    const root = writeTree(files);
    const expected = runInNode(join(root, "main.mjs"));
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe(expected);
    expect(await runCompiled(graph, key)).toBe(expected);
  });
});

describe("#8815 the loader graph", () => {
  it("fails at a built-in and an external, only when it runs", { timeout: 120_000 }, async () => {
    const root = writeTree({
      ...main(`import a from "./a.js";`, `[a("fs"), a("ext"), typeof a].join()`),
      "a.js": `function attempt(load) { try { load(); return "loaded"; } catch (error) { return error.message; } }
module.exports = function (what) {
  if (what === "fs") return attempt(function () { return require("node:fs"); });
  return attempt(function () { return require("ext"); });
};`,
      "node_modules/ext/index.js": "module.exports = 1;",
    });
    const { graph, key } = graphOf(root, "main.mjs", ["ext"]);
    expect(Object.keys(graph.files)).not.toContain("./node_modules/ext/index.js");
    const missing = ["node:fs", "ext"].map((id) => `Cannot find module '${id}'`);
    expect(await runCompiled(graph, key)).toBe([...missing, "function"].join());
  });

  it.each([
    [
      "a CommonJS file util by require and process as a global (#9439)",
      {
        "index.js": `const util = require("util");
const own = (function (process) { return process; })("own");
const windows = typeof process === "object" && process.platform === "win32";
function A() {}
function B() {}
util.inherits(B, A);
module.exports = () => [new B() instanceof A, windows, process.version.split(".")[0], own].join();`,
      },
      "true,false,v24,own",
    ],
    [
      "an ES module process as a global, also where it creates its require (#9551)",
      {
        "package.json": `{ "type": "module", "main": "index.js" }`,
        "index.js": `import { createRequire } from "node:module";
import { own } from "./own.js";
const require = createRequire(import.meta.url);
const [major] = process.version.split(".");
export default () => [major, require("./data.json").a, own].join();`,
        "own.js": `const process = "own";\nexport { process as own };`,
        "data.json": `{ "a": 1 }`,
      },
      "v24,1,own",
    ],
  ])("gives %s, in a package", async (_what, files, expected) => {
    const dependency = Object.entries(files).map(([name, text]) => [`node_modules/dep/${name}`, text]);
    const root = writeTree({ ...main(`import facts from "dep";`, `facts()`), ...Object.fromEntries(dependency) });
    const { graph, key } = graphOf(root, "main.mjs");
    const program = await withNodeModules({ ...graph, resolutions: graph.projectResolutions });
    // The compiler finds the library by its name, Node by an edge.
    const library = "<node-library>.js";
    const edges = Object.keys(program.files).map((name) => [
      name,
      { ...program.resolutions![name], [library]: library },
    ]);
    const joined = { ...graph, files: program.files, projectResolutions: Object.fromEntries(edges) };
    expect(runGraphInNode(joined, key)).toBe(expected);
  });

  it.each([
    ["require of a computed name", "require('./' + name)"],
    ["require.resolve", "typeof require.resolve('./b')"],
    ["module.parent", "module.parent.id"],
    ["arguments of the module", "arguments.length"],
    ["__dirname", "[{ __dirname }]"],
  ])("ends the program, uncaught, at what no loader provides: %s", { timeout: 120_000 }, async (detail, use) => {
    const root = writeTree({
      ...main(`import a from "./a.js";`, `a`),
      "a.js": `var name = 'b';\nvar r;\ntry { r = ${use}; } catch (error) { r = 'caught'; }\nmodule.exports = r;`,
      "b.js": "module.exports = 'b';",
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(() => runGraphInNode(graph, key)).toThrow(/js2-unsupported:/);
    // A CI benchmark takes no program with such a function; the compiler itself builds it, and it traps there.
    expect(await runCompiled(graph, key)).toMatchObject({ ok: false, stage: "abort-body" });
    const typed = typedEntryProgram(graph.files[key]!, [{ name: "result", arity: 0 }], key);
    const compiled = await compileMulti({ ...graph.files, ...typed.files }, typed.entry, {
      allowJs: true,
      target: "standalone",
      projectResolutions: graph.projectResolutions,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(requiredPreparedAbortBodies(compiled)).toMatchObject([{ code: "body-shape-rejected", detail }]);
    const module = new WebAssembly.Module(compiled.binary as BufferSource);
    // The module runs when it is instantiated, and its `try` does not see the trap.
    expect(() => new WebAssembly.Instance(module, {})).toThrow(WebAssembly.RuntimeError);
  });

  /** A file that hands `require` on, and what it then loads: all must be in the graph. */
  it.each([
    ["an alias", "var r = require;\nexports.v = r('./b');"],
    [
      "TypeScript's UMD wrapper",
      "(function (factory) {\n  if (typeof module === 'object' && typeof module.exports === 'object') { var v = factory(require, exports); if (v !== undefined) module.exports = v; }\n  else if (typeof define === 'function' && define.amd) { define(['require', 'exports', './b'], factory); }\n})(function (require, exports) { exports.v = require('./b'); });",
    ],
    ["a var that starts as Node's", "var require = require || null;\nexports.v = require('./b');"],
    ["module as a value", "var m = module;\nexports.v = m.require('./b');"],
    ["a name known from another call", "var name = './b';\nexports.v = require(name);\nif (0) require('./b');"],
  ])("links what a passed-on require loads: %s", (_what, text) => {
    const root = writeTree({
      ...main(`import a from "./a.js";`, `a.v`),
      "a.js": text,
      "b.js": "module.exports = 'b';",
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe("b");
  });

  it("links what a created require loads that is no constant, passed on, exported or called at once (#9551)", () => {
    const root = writeTree({
      ...main(
        `import { createRequire } from "node:module";\nimport { createRequire as made, load as other } from "./other.mjs";
let load = createRequire(import.meta.url);\nconst first = load("./a.js").a;\nload = (id) => "mine " + id;
const held = createRequire ? createRequire(import.meta.url) : undefined;
const call = (f, id) => f(id);\nconst passed = createRequire(import.meta.url);`,
        `[typeof createRequire, typeof made, passed.main, first, load("./a.js"), held("./a.js").a, call(passed, held.name && "./a.js").a, createRequire(import.meta.url)("./a.js").a, other("./a.js").a].join()`,
      ),
      "a.js": "exports.a = 'a';",
      "other.mjs":
        "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nload('./a.js');\nexport { createRequire, load };",
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe(runInNode(join(root, "main.mjs")));
  });

  it("takes no file of the machine for a module, in a file that passes require on (#9094)", () => {
    const root = writeTree({ ...main(`import a from "./a.js";`, `a.v`), script: "#!/bin/sh\necho {\n" });
    const script = JSON.stringify(join(root, "script"));
    writeFileSync(
      join(root, "a.js"),
      `var name = "fs";\nexports.r = function () { return require(name); };\nvar read = function (file) { return file.length > 0; };\nexports.v = read(${script});`,
    );
    const { graph, key } = graphOf(root, "main.mjs");
    expect(Object.keys(graph.files).filter((file) => file.endsWith("script"))).toEqual([]);
    expect(runGraphInNode(graph, key)).toBe("true");
  });

  it("links and misses absolute names of modules, in a file that passes require on (#9094)", () => {
    const root = writeTree({ ...main(`import a from "./a.js";`, `a`), "b.js": "module.exports = 'b';" });
    const [held, missing] = ["b.js", "none.js"].map((file) => JSON.stringify(join(root, file)));
    writeFileSync(
      join(root, "a.js"),
      `var load = function (name) { try { return require(name); } catch (error) { return error.code; } };\nmodule.exports = [load(${held}), load(${missing})].join();`,
    );
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe("b,MODULE_NOT_FOUND");
  });

  it("does not fold a process.env name the file stores into", () => {
    const text = "try { process.env.JS2_X = 'on'; } catch (error) {}\nmodule.exports = process.env.JS2_X;";
    const root = writeTree({ ...main(`import a from "./a.js";`, `a`), "a.js": text });
    const { files } = graphOf(root, "main.mjs").graph;
    expect(files["./a.js"]).toContain(text);
  });

  it("finds no names in JSON a file re-exports", () => {
    const root = writeTree({
      ...main(`import { b } from "./a.js";`, `b`),
      "a.js": "module.exports = require('./d.json');",
      "d.json": `{ "b": 2 }`,
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(() => runInNode(join(root, "main.mjs"))).toThrow("SyntaxError");
    expect(() => runGraphInNode(graph, key)).toThrow("SyntaxError");
  });

  it("evaluates a file as a module only where nothing can tell", () => {
    const root = writeTree({
      ...main(`import "./a.js";`, `0`),
      "a.js": "var first = require('./first');\nvar cycle = require('./cycle');\nvar after = require('./after');",
      "first.js": "exports.f = function () { return require('./nested') + require('./timeless'); };",
      "cycle.js": "require('./back');",
      "back.js": "require('./cycle');",
      "after.js": "exports.now = Date.now();",
      "nested.js": "exports.now = Date.now();",
      "timeless.js": "exports.f = require('./forward');\nexports.f.twice = function (x) { return 2 * x; };",
      "forward.js": "function F() {}\nF.prototype.x = 60 * 60;\nmodule.exports = F;",
    });
    const { files } = graphOf(root, "main.mjs").graph;
    const onDemand = Object.keys(files).filter((name) => files[name]!.includes("function __cjs_body("));
    // `timeless.js` stores into what `forward.js` made, so it has an order; `forward.js` has none.
    expect(onDemand.sort()).toEqual(["./after.js", "./back.js", "./cycle.js", "./nested.js", "./timeless.js"]);
  });

  it.each([
    "function x() { return 1; }\nfunction x() { return 2; }\nmodule.exports = x();",
    "var x;\nfunction x() { return 2; }\nmodule.exports = x();",
    "function exports() {}\nmodule.exports = 2;",
    "exports.v = 2;\nfor (var module of [{ exports: 'bad' }]) {}",
    "exports.v = 2;\nvar { module } = { module: { exports: 'bad' } };",
    "if (true) { var { module: [module] } = { module: [{}] }; }\nmodule.exports = 1;\nthis.v = 2;",
  ])("keeps in a function what no module may declare: %s", (text) => {
    const root = writeTree({ ...main(`import a from "./a.js";`, `a.v ?? a`), "a.js": text });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(graph.files["./a.js"]).toContain("function __cjs_body(");
    expect(runGraphInNode(graph, key)).toBe("2");
  });

  it("takes a CommonJS entry to the module that loads it, and leaves ES modules as they are", () => {
    const text = `import a from "./a.js";\nexport const b = a;\n`;
    const root = writeTree({ "main.js": "exports.result = () => require('./e.mjs').b;", "e.mjs": text, "a.js": "" });
    const { graph, key } = graphOf(root, "main.js");
    expect(key).not.toBe("./main.js");
    expect(graph.files["./e.mjs"]).toBe(text);
    expect(runGraphInNode(graph, key)).toBe("[object Object]");
  });
});

describe("#8815 the names of a CommonJS file", () => {
  /** What Node's own lexer finds, seen as the keys of the namespace. */
  function namesInNode(source: string): string[] {
    const file = join(writeTree({ "a.cjs": source }), "a.cjs");
    const script = `import(${JSON.stringify(pathToFileURL(file).href)}).then((m) => process.stdout.write(JSON.stringify(Object.keys(m))))`;
    const keys = JSON.parse(execFileSync(process.execPath, ["-e", script], { encoding: "utf8" })) as string[];
    return keys.filter((name) => name !== "default" && name !== "module.exports");
  }

  it.each([
    "exports['\\u{D83C}']=1;exports['\\u{D83C}\\u{DF10}']=2;exports['\\u{DF10}']=3;",
    "exports['\\ud83c']=1;exports['\\ud83c\\udf10']=2;exports['a\\udf10b']=3;",
    "Object.defineProperty(exports,'x\\udfff',{value:1});Object.defineProperty(exports,'x\\ud83c\\udf10',{value:2});",
    "const x=1;module.exports={'\\ud83c':x,after:x,'z\\ud83c\\udf10':x};",
    "exports.a = exports.b = 1; module.exports.c = 2; exports['d-e'] = 3;",
    "(function (exports) { exports.inner = 1; })({}); (function (e) { e.renamed = 1; })(exports);",
    "var x = 1; module.exports = { a: x, 'b': x, x, c: x.y, d: x };",
    "var x = 1; module.exports = { a: 1, x };",
    "function f() {} module.exports = { f, g() {}, h: f };",
    "function f() {} module.exports = { f, h: function () {}, i: f };",
    "var o = {}; module.exports = { ...o, a: o };",
    "Object.defineProperty(exports, 'a', { value: 1 }); Object.defineProperty(exports, 'b', { enumerable: true, value: 1 });",
    "var q = {}; Object.defineProperty(exports, 'a', { enumerable: true, get: function () { return q.p; } });",
    "var q = {}; Object.defineProperty(exports, 'a', { get() { return q['p']; } });",
    "function q() {} Object.defineProperty(exports, 'a', { enumerable: true, get: function () { return q(); } }); if (0) exports.a = 1;",
    "Object.defineProperty(exports, 'a', { enumerable: false, value: 1 });",
    "if (exports.a === undefined) exports.b = 1; exports.c += 1; if (exports.d) exports.e;",
    "var __esm = 1; 0 && (module.exports = { __esm, other });",
    "foo.exports.a = 1; foo.module.exports.b = 1; var foo;"
      .replace("foo.exports.a", "var foo = { exports: {}, module: { exports: {} } }; foo.exports.a")
      .replace("; var foo;", ";"),
    "// exports.comment = 1;\nvar s = 'exports.string = 1'; exports.real = `${(exports.template = 1)}`;",
  ])("%s", (source) => {
    const { names } = cjsExportNames(ts.createSourceFile("a.cjs", source, ts.ScriptTarget.Latest, true));
    expect([...names].sort()).toEqual(namesInNode(source).sort());
  });
});
