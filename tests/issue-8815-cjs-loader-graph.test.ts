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
import { resolveCjsLoaderGraph } from "../src/resolve/cjs-loader-graph.ts";
import type { KeyedProjectGraph } from "../src/resolve.ts";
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
      linked = linked.replaceAll(JSON.stringify(specifier), JSON.stringify(`./${path}.mjs`));
    }
    modules[`${name}.mjs`] = linked;
  }
  return runInNode(join(writeTree(modules), `${key}.mjs`));
}

/** The compiled `result()`, read one character at a time. */
async function runCompiled({ files, projectResolutions }: KeyedProjectGraph, key: string): Promise<string> {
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
  if (!build.ok) return `${build.stage}: ${build.error}`;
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
  "JSON, by name and by extension": {
    ...main(`import a from "./a.js";`, `a.version + "," + a.same + "," + a.list`),
    "a.js":
      "const data = require('./data.json');\nexports.version = data.version;\nexports.same = data === require('./data');\nexports.list = data.list.length;",
    "data.json": `{ "version": "1.2.3", "list": [1, null, { "a": true }] }`,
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
  "a file that returns, after a #! line": {
    ...main(`import a from "./a.js";`, `a.early + "," + a.late`),
    "a.js": "#!/usr/bin/env node\nexports.early = 1;\nif (exports.early) return;\nexports.late = 2;",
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
  it("gives CommonJS the namespace of an ES module", { timeout: 120_000 }, async () => {
    const root = writeTree({
      ...main(
        `import a from "./a.js";`,
        `[a.named.x, Object.keys(a.named), a.both.default, a.both.__esModule, Object.keys(a.both), a.replaced]`,
      ),
      "a.js":
        "exports.named = require('./named.mjs');\nexports.both = require('./both.mjs');\nexports.replaced = require('./replaced.mjs');",
      "named.mjs": "export let x = 1;\nexport function bump() { x++; }\nbump();",
      "both.mjs": "export const y = 1;\nexport default 'd';",
      "replaced.mjs": `const value = 'whole';\nexport { value as "module.exports" };\nexport default 1;`,
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe(runInNode(join(root, "main.mjs")));
    // The Prepared path has no namespace object yet (#8162): a refusal, not a wrong answer.
    expect(await runCompiled(graph, key)).toContain("refused: ");
  });

  it("fails at a built-in, an external and a computed require, only when it runs", { timeout: 120_000 }, async () => {
    const root = writeTree({
      ...main(`import a from "./a.js";`, `[a("fs"), a("ext"), a("computed"), typeof a].join()`),
      "a.js": `function attempt(load) { try { load(); return "loaded"; } catch (error) { return error.message; } }
module.exports = function (what) {
  if (what === "fs") return attempt(function () { return require("node:fs"); });
  if (what === "ext") return attempt(function () { return require("ext"); });
  return attempt(function () { return require("./" + what); });
};`,
      "node_modules/ext/index.js": "module.exports = 1;",
    });
    const { graph, key } = graphOf(root, "main.mjs", ["ext"]);
    expect(Object.keys(graph.files)).not.toContain("./node_modules/ext/index.js");
    const missing = ["node:fs", "ext", "./computed"].map((id) => `Cannot find module '${id}'`);
    expect(await runCompiled(graph, key)).toBe([...missing, "function"].join());
  });

  it("keeps `__proto__` in JSON a property", () => {
    const root = writeTree({
      ...main(`import a from "./a.js";`, `Object.keys(a).join()`),
      "a.js": "module.exports = require('./d.json');",
      "d.json": `{ "__proto__": 1, "b": 2 }`,
    });
    const { graph, key } = graphOf(root, "main.mjs");
    expect(runGraphInNode(graph, key)).toBe("__proto__,b");
  });

  it("evaluates a file as a module only where nothing can tell", () => {
    const root = writeTree({
      ...main(`import "./a.js";`, `0`),
      "a.js": "var first = require('./first');\nvar cycle = require('./cycle');\nvar after = require('./after');",
      "first.js": "exports.f = function () { return require('./nested'); };",
      "cycle.js": "require('./back');",
      "back.js": "require('./cycle');",
      "after.js": "",
      "nested.js": "",
    });
    const { files } = graphOf(root, "main.mjs").graph;
    const onDemand = Object.keys(files).filter((name) => files[name]!.includes("function __cjs_body("));
    expect(onDemand.sort()).toEqual(["./after.js", "./back.js", "./cycle.js", "./nested.js"]);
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
