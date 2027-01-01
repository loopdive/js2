// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { nodeTestRunner } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-forward-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, text: string) {
  const file = join(root, "test", name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const graph = (entry: string) => loadTestGraph(entry, root, new NodeLibrary(root));
const owner = write("inner/owner.cjs", "exports.load = require;");
const local = write("inner/node_modules/choice/index.js", "module.exports = { value: 42 };");
const outer = write("node_modules/choice/index.js", "module.exports = { value: 1 };");
write("inner/unused.cjs", 'throw Error("eager");');
write("inner/path.cjs", 'throw Error("lookup only");');
write("bridge.cjs", 'const { load } = require("./inner/owner.cjs"); exports.read = load;');

it("follows a renamed binding without treating a lookup or a shadowed call as a load", () => {
  const entry = write(
    "alias.cjs",
    `
    const { read } = require("./bridge.cjs");
    read.resolve("./path.cjs");
    function other(read) { read("./unused.cjs"); }
    read("choice");
  `,
  );
  const result = graph(entry);
  expect(result.unverified).toEqual([]);
  expect(result.sources).toEqual([entry, join(root, "test/bridge.cjs"), owner, local]);
});

it("finds another consumer in a forwarded load and terminates on a cycle", () => {
  const start = write("cycle.cjs", 'require("./inner/owner.cjs").load("./more.cjs");');
  const more = write("inner/more.cjs", 'const {load} = require("./owner.cjs"); load("./more.cjs"); load("choice");');
  expect(graph(start).sources).toEqual([start, owner, more, local]);
});

it("keeps the original base for an ES default import of module.exports", () => {
  const exported = write("inner/export.cjs", "module.exports = require;");
  const start = write("esm.mjs", 'import obtain from "./inner/export.cjs"; obtain("choice");');
  expect(graph(start).sources).toEqual([start, exported, local]);
});

it("does not grant a load for a lookup even if the caller loads the same file", () => {
  const entry = write(
    "look.cjs",
    `
    const {load} = require('./inner/owner.cjs');
    load.resolve('./path.cjs');
    require('./inner/path.cjs');
  `,
  );
  const result = graph(entry);
  const target = join(root, "test/inner/path.cjs");
  expect(result.sources).toContain(target);
  expect(result.script!.onLibrary()).toContain(JSON.stringify({ pathOnly: target }));
});

it("uses the exporting wrapper's directory and cache at runtime", async () => {
  const entry = "main.cjs";
  const main = write(
    entry,
    `
    'use strict';
    const { load } = require('./inner/owner.cjs');
    const original = require('choice');
    if (original.value !== 1 || load('choice').value !== 42) throw Error('wrong parent');
    if (load.resolve('choice') !== __dirname + '/inner/node_modules/choice/index.js') throw Error('wrong path');
    if (load('choice') !== require('./inner/node_modules/choice')) throw Error('cache');
    if (load.resolve.paths('choice')[0] !== __dirname + '/inner/node_modules') throw Error('paths');
    if (load.resolve('./path.cjs', { paths: [__dirname + '/inner'] }) !== __dirname + '/inner/path.cjs') throw Error('search');
    if (false) load('./unused.cjs');
    if (load.resolve('./path.cjs') !== __dirname + '/inner/path.cjs') throw Error('lookup');
  `,
  );
  const { sources } = graph(main);
  expect(sources).toContain(outer);
  expect(sources).toContain(local);
  expect(sources).not.toContain(join(root, "test/inner/path.cjs"));
  const runner = await nodeTestRunner();
  try {
    const result = await runner.compare(root, entry);
    expect(result, JSON.stringify(result)).toMatchObject({
      phases: ["compile", "run"],
      exitCode: 0,
      row: { status: "pass", missingModules: [], unverified: [] },
    });
  } finally {
    runner.close();
  }
}, 300_000);
