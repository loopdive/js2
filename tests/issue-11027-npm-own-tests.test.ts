// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addFrameworks, announcementOf, rewriteTest } from "./dogfood/own-tests/checkout.mjs";
import { REGISTRY_IN_NODE_SOURCE } from "./dogfood/own-tests/registry.mjs";
import { resultOfFile, runInNode, writeProgram } from "./dogfood/own-tests/run.mjs";
import { popularNames } from "./dogfood/popular/setup.mjs";

const pins = JSON.parse(readFileSync(join(import.meta.dirname, "dogfood/own-tests/packages.json"), "utf8"));
const root = mkdtempSync(join(tmpdir(), "own-tests-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
addFrameworks(root);

/** Runs test files written for a framework as one program in Node: what each test says, "" for a pass. */
async function outcomes(framework: string, ...sources: string[]): Promise<Record<string, string>[]> {
  const usesMocha = framework === "mocha";
  const files = sources.map((source, index) => {
    const file = `${framework.replace(":", "-")}-${index}.test.mjs`;
    const options = { toFrameworks: "./.own-tests", usesMocha, announcement: announcementOf(file) };
    writeFileSync(join(root, file), rewriteTest(source, options));
    return file;
  });
  const name = `program-${framework.replace(":", "-")}`;
  const entry = writeProgram(root, files, { name, framework, registry: REGISTRY_IN_NODE_SOURCE });
  const result = await runInNode(entry);
  return files.map((file) => {
    const { names, statuses, errors } = resultOfFile(result, file);
    return Object.fromEntries(
      names.map((test: string, index: number) => [test, statuses[index] === true ? "" : errors[index] || "failed"]),
    );
  });
}

describe("the npm packages' own tests", () => {
  it("pins each package's repository at one commit", () => {
    for (const [name, pin] of Object.entries<any>(pins)) {
      expect(popularNames).toContain(name);
      expect(pin.repo).toMatch(/^https:\/\/github\.com\//);
      expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(() => new RegExp(pin.tests)).not.toThrow();
    }
  });

  it("gives test files the frameworks that js2 compiles", () => {
    const options = { toFrameworks: "../.own-tests", usesMocha: false };
    expect(rewriteTest('import test from "ava";', options)).toBe('import test from "../.own-tests/ava.js";');
    expect(rewriteTest('const t = require("tap")', options)).toBe('const t = require("../.own-tests/tap.js").default');
    expect(rewriteTest('import x from "./tap";', options)).toBe('import x from "./tap";');
    expect(rewriteTest('"use strict";\nit("a", f);', { ...options, usesMocha: true })).toBe(
      '"use strict";var { it } = require("../.own-tests/mocha.js");\nit("a", f);',
    );
  });

  it.each([
    ["ava", 'import test from "ava"; test("good", (t) => t.is(1, 1)); test("bad", (t) => t.is(1, 2));'],
    [
      "tap",
      'import t from "tap"; t.test("good", (t) => { t.plan(1); setTimeout(() => t.equal(1, 1), 5); }); t.test("bad", (t) => { t.equal(1, 2); t.end(); });',
    ],
    [
      "node:test",
      'import test from "node:test"; import assert from "node:assert"; test("good", () => assert.throws(() => { throw new TypeError("x"); }, /^TypeError: x$/)); test("bad", () => assert.equal(1, 2));',
    ],
    [
      "mocha",
      'import assert from "assert"; it("good", (done) => setTimeout(done, 5)); it("bad", () => assert.equal(1, 2));',
    ],
    [
      "ubqtest",
      'import { assert, fakeClock, test } from "ubqtest"; test("good", async () => { const clock = fakeClock(); let ran = 0; setTimeout(() => ran++, 1000); await clock.tick(999); assert.equal(ran, 0); await clock.tick(1); assert.equal(ran, 1); }); test("bad", () => assert.equal(1, 2));',
    ],
  ])("tells a passing test from a failing one in %s", async (framework, source) => {
    const [result] = await outcomes(framework, source);
    expect(Object.keys(result)).toEqual(["good", "bad"]);
    expect(result.good).toBe("");
    expect(result.bad).not.toBe("");
  });

  it("fails a test whose assertions did not hold, or did not run", async () => {
    const [tap] = await outcomes(
      "tap",
      `import t from "tap";
       t.test("by the outer t", () => { t.equal(1, 2); });
       t.test("planned", (t) => { t.plan(2); t.equal(1, 1); return Promise.resolve(); });
       t.test("dates", (t) => { t.match(new Date(0), new Date(1)); t.end(); });
       t.test("within", (t) => { t.test("in", async (t) => { await null; t.equal(1, 2); }); t.end(); });
       t.equal(1, 2);`,
    );
    const [ava] = await outcomes(
      "ava",
      `import test from "ava";
       test("empty", () => {});
       test("planned", (t) => { t.plan(2); t.is(1, 1); });
       test("errors", (t) => t.deepEqual(new Error("a"), new Error("b")));
       test("caught", (t) => { try { t.is(1, 2); } catch {} });
       test("not awaited", (t) => { t.throwsAsync(async () => {}); });`,
    );
    const [node] = await outcomes(
      "node:test",
      `import test from "node:test"; import assert, { strict } from "node:assert";
       test("within", (t) => { t.test("in", async () => { await null; assert.ok(false); }); });
       test("strict", () => strict.equal(1, "1"));
       test("another error", () => assert.throws(() => { throw new Error("a"); }, new Error("b")));`,
    );
    for (const results of [tap, ava, node])
      for (const [name, outcome] of Object.entries(results)) expect(outcome, name).not.toBe("");
    expect([tap, ava, node].map((results) => Object.keys(results).length)).toEqual([5, 5, 3]);
  });

  it("keeps the files of a program apart, and cleans up after a failure", async () => {
    const [first, second] = await outcomes(
      "node:test",
      `import test, { beforeEach } from "node:test";
       await new Promise((resolve) => setTimeout(resolve, 5));
       beforeEach(() => { throw new Error("the hook of the first file"); });
       test("a", () => {});`,
      `import test from "node:test"; import assert from "node:assert";
       const now = Date.now;
       test("b", (t) => { t.mock.method(Date, "now", () => 1); throw new Error("no"); });
       test("c", () => assert.equal(Date.now, now));`,
    );
    expect(Object.keys(first)).toEqual(["a"]);
    expect(first.a).toContain("the hook of the first file");
    expect(second).toEqual({ b: expect.stringContaining("no"), c: "" });
  });

  it.each([
    ["tap", 'import t from "tap"; const { test, testdir } = t; const link = t.fixture("symlink", "file");'],
    [
      "ubqtest",
      'import { test as run, testdir } from "ubqtest"; const link = ""; const test = (name, body) => run(name, () => body());',
    ],
  ])("makes the directories that tests of %s describe", async (framework, imports) => {
    const [result] = await outcomes(
      framework,
      `import { existsSync, readFileSync } from "node:fs";
       ${imports}
       const shared = testdir({ "file": "of all", "deep": { "er": "" }, link });
       let own;
       const check = (holds) => { if (!holds) throw new Error("no"); };
       test("first", async () => {
         own = testdir({ a: "1" });
         check(readFileSync(own + "/a", "utf8") === "1" && own !== shared);
       });
       test("second", async () => {
         check(!existsSync(own) && existsSync(shared + "/deep/er"));
         check(readFileSync(shared + "/link", "utf8") === (link === "" ? "" : "of all"));
       });`,
    );
    expect(result).toEqual({ first: "", second: "" });
  });

  it("starts each file in one directory, and runs its tests in the one that it leaves", async () => {
    const file = (directory: string) => `import { assert, test } from "ubqtest";
      const before = process.cwd();
      ${directory ? `process.chdir(${JSON.stringify(directory)});` : ""}
      const after = process.cwd();
      test("begin", () => assert.equal(before.endsWith(${JSON.stringify(root.split("/").at(-1))}), true));
      test("run", () => assert.equal(process.cwd(), after));`;
    const results = await outcomes("ubqtest", file("/"), file(""), file(tmpdir()));
    expect(results).toEqual(Array(3).fill({ begin: "", run: "" }));
  });

  it("matches values by their class in tap alone", async () => {
    const pattern = "{ count: Number, name: String, list: Array, gone: undefined }";
    const value = '{ count: 1, name: "a", list: [] }';
    const [tap] = await outcomes(
      "tap",
      `import t from "tap";
       t.test("good", (t) => { t.match(${value}, ${pattern}); t.match(/a/, RegExp); t.end(); });
       t.test("bad", (t) => { t.match({ count: "1" }, { count: Number }); t.end(); });
       t.test("null", (t) => { t.match(null, Object); t.end(); });`,
    );
    expect(tap).toEqual({ good: "", bad: expect.stringContaining("match"), null: expect.stringContaining("match") });
    const [ubqtest] = await outcomes(
      "ubqtest",
      `import { assert, test } from "ubqtest"; test("class", () => assert.match(${value}, ${pattern}));`,
    );
    expect(ubqtest.class).not.toBe("");
  });

  it("does not count a test that skips itself", async () => {
    const [result] = await outcomes("ubqtest", 'import { test } from "ubqtest"; test("a", ({ skip }) => skip("why"));');
    expect(result.a).toContain("skipped: why");
  });
});
