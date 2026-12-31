// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10422. A path lookup has no module side effects. An ES import can see a different export than require.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node-lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node-tests/graph.mts";
import { sourceFacts } from "../scripts/node-tests/source-facts.mts";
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

it("retains doubts for unresolved, escaped, computed and redirected requests", () => {
  expect(graph(`require.resolve(${JSON.stringify(process.execPath)});`).unverified).not.toEqual([]);
  for (const use of [
    "resolve('./absent')",
    "resolve(name)",
    "resolve('./value',{paths:['.']})",
    "resolve.paths('fs')",
    "resolve",
  ]) {
    expect(graph("require." + use).unverified, use).not.toEqual([]);
    expect(graph(creator + "load." + use, "main.mjs").unverified, use).not.toEqual([]);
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

describe("Node reference and compiled loader", () => {
  let runner: Awaited<ReturnType<typeof nodeTestRunner>>;
  beforeAll(async () => {
    runner = await nodeTestRunner(root, "process", "timers");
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
      if (load.cache[load.resolve('./object')].exports !== load('./object')) throw Error('cache');
      if (load.resolve('node:fs') !== 'node:fs') throw Error('builtin');
    `,
    );
  }, 300_000);
});
