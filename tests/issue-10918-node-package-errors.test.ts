// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10918. A rejected export is neither an absent package nor a missing implementation.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { nodeTestRunner } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-package-errors-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, text: string) {
  const file = join(root, "test", name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
write("package.json", '{"imports":{"#valid":"./child.cjs"}}');
write("child.cjs", 'module.exports = require("choice");');
write("node_modules/choice/package.json", '{"exports":{"require":"./ok.cjs"}}');
write("node_modules/choice/ok.cjs", "module.exports = 42;");
write("inner/node_modules/choice/package.json", '{"exports":{"import":"./unused.mjs"}}');
write("inner/node_modules/choice/unused.mjs", 'throw Error("imported");');
write("node_modules/bad/package.json", '{"exports":"../outside.cjs"}');
write("node_modules/absent/package.json", '{"exports":"./absent.cjs"}');
const graph = (entry: string) => loadTestGraph(entry, root, new NodeLibrary(root));

it("retains failures only for the requesting file without pulling in the forbidden export", () => {
  const entry = write("inner/link.cjs", 'require.resolve("choice");require("choice");require("../child.cjs");');
  const g = graph(entry);
  expect(g.unverified).toEqual([]);
  expect(g.missingModules).toEqual([]);
  expect(g.sources).toEqual([entry, join(root, "test/child.cjs"), join(root, "test/node_modules/choice/ok.cjs")]);
  expect(graph(write("miss.cjs", 'require("no-such-js2-package");')).missingModules).toContain("no-such-js2-package");
  expect(graph(write("unknown.cjs", "require.resolve(process.argv[2]);")).unverified).not.toEqual([]);
});

it("throws fresh Node errors at require and resolve, preserving the original path and class", async () => {
  const entry = "inner/main.cjs";
  write(
    entry,
    `
    'use strict';
    let previous;
    function check(call, code, kind, fragment, path) {
      let caught;
      try { call(); } catch (e) { caught = e; }
      if (!caught || previous === caught || caught.code !== code ||
          !(caught instanceof kind) || !caught.message.includes(fragment) ||
          caught.path !== path || caught.requireStack !== undefined ||
          String(caught) !== caught.name + (code === 'MODULE_NOT_FOUND' ? '' : ' [' + code + ']') + ': ' + caught.message) throw Error('bad ' + code + ': ' + caught);
      previous = caught;
    }
    const denied = () => require('choice');
    if (require('../child.cjs') !== 42) throw Error('wrong parent');
    for (const load of [denied, denied, () => require.resolve('choice')])
      check(load, 'ERR_PACKAGE_PATH_NOT_EXPORTED', Error, __dirname + '/node_modules/choice/package.json');
    check(() => require.resolve('bad'), 'ERR_INVALID_PACKAGE_TARGET', Error, 'outside.cjs');
    check(() => require('#unknown'), 'ERR_PACKAGE_IMPORT_NOT_DEFINED', TypeError, __filename);
    const dir = __dirname.slice(0, -6) + '/node_modules/absent';
    check(() => require('absent'), 'MODULE_NOT_FOUND', Error, dir + '/absent.cjs', dir);
    try { require.resolve(''); throw Error('found'); }
    catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || e.requireStack[0] !== __filename) throw e; }
  `,
  );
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
