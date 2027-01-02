// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addFrameworks, copyDependencies, linkRepository, rewriteTest } from "./dogfood/own-tests/checkout.mjs";
import { addComputedImports, useNamesOfNode } from "./dogfood/own-tests/computed-imports.mjs";
import { addOwnModules } from "./dogfood/own-tests/replaced-modules.mjs";
import { withFirstLine } from "./dogfood/own-tests/mocks.mjs";
import { REGISTRY_IN_NODE_SOURCE } from "./dogfood/own-tests/registry.mjs";
import { resultOfFile, runInNode, writeProgram } from "./dogfood/own-tests/run.mjs";
import { popularNames } from "./dogfood/popular/setup.mjs";

const pins = JSON.parse(readFileSync(join(import.meta.dirname, "dogfood/own-tests/packages.json"), "utf8"));
const ownDependencies = JSON.parse(
  readFileSync(join(import.meta.dirname, "dogfood/own-tests/package.json"), "utf8"),
).dependencies;
const root = mkdtempSync(join(tmpdir(), "own-tests-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
addFrameworks(root);

/** Runs test files written for a framework as one program in Node: what each test says, "" for a pass. */
async function outcomes(framework: string, ...sources: string[]): Promise<Record<string, string>[]> {
  const files = sources.map((source, index) => {
    const file = `${framework.replace(":", "-")}-${index}.test.mjs`;
    const options = {
      toFrameworks: "./.own-tests",
      givesPlaces: framework === "jest",
    };
    writeFileSync(join(root, file), rewriteTest(source, options));
    return file;
  });
  for (const file of files) await addOwnModules(root, file, framework);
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
      expect(popularNames.includes(name) || Object.hasOwn(ownDependencies, name), name).toBe(true);
      expect(pin.repo).toMatch(/^https:\/\/github\.com\//);
      expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(() => new RegExp(pin.tests)).not.toThrow();
    }
  });

  it("gives test files the frameworks that js2 compiles", () => {
    const options = { toFrameworks: "../.own-tests" };
    expect(rewriteTest('import test from "ava";', options)).toBe('import test from "../.own-tests/ava.js";');
    expect(rewriteTest('const t = require("tap")', options)).toBe('const t = require("../.own-tests/tap.js").default');
    expect(rewriteTest('import x from "./tap";', options)).toBe('import x from "./tap";');
    expect(rewriteTest("export const here = __dirname;", { ...options, givesPlaces: true })).toBe(
      "const __dirname = import.meta.dirname;export const here = __dirname;",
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
      "jest",
      'export {}; test("good", (done) => setTimeout(done, 5)); test("bad", () => expect({ a: 1 }).toEqual({ a: 2 }));',
    ],
    [
      "vitest",
      'import { expect, test, vi } from "vitest"; test("good", async ({ signal }) => { const f = vi.fn().mockResolvedValue(1); await expect(f()).resolves.toBe(1); expect(signal.aborted).toBe(false); }); test("bad", () => expect.poll(() => 1, { timeout: 20 }).toBe(2));',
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

  it("reads a file's suites when the whole file has run, as Jest and Vitest do", async () => {
    const [vitest] = await outcomes(
      "vitest",
      `import { describe, expect, it } from "vitest";
       describe("suite", () => { const held = later; it("has it", () => expect(held).toBe(1)); });
       const later = 1;`,
    );
    expect(vitest).toEqual({ "suite > has it": "" });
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

  it("lets a file that cannot be loaded cost only its own tests (#11039)", async () => {
    const [first, second] = await outcomes(
      "mocha",
      `it("a", () => {}); throw new Error("the first file");`,
      `it("b", () => {});`,
    );
    expect(first).toEqual({});
    expect(second).toEqual({ b: "" });
  });

  it.each(["mocha", "jest", "vitest"])(
    "lets a suite of %s that throws cost only its own file (#11039)",
    async (name) => {
      const files = [
        `describe("suite", () => { it("a", () => {}); throw new Error("the suite"); });`,
        `describe("waits", async () => { it("early", () => {}); });`,
        `it("b", () => {});`,
      ];
      expect(await outcomes(name, ...files)).toEqual([{}, {}, { b: "" }]);
    },
  );

  it("holds errors to the whole text that Jest and Vitest store (#11039)", async () => {
    const [result] = await outcomes(
      "jest",
      `const fails = () => { throw new TypeError("abc def"); };
      for (const text of ['"abc def"', "[TypeError: abc def]", "abc", "[Error: abc def]"])
        it(text, () => expect(fails).toThrowErrorMatchingInlineSnapshot(text));
      it("none", () => expect(() => {}).toThrowErrorMatchingInlineSnapshot('"abc"'));`,
    );
    const isHeld = Object.values(result!).map((error) => error === "");
    // Vitest writes the second one.
    expect(isHeld).toEqual([true, false, false, false, false]);
  });

  it("takes tables with options, skipped ones too, and cleans up when a test is finished (#11039)", async () => {
    const [result] = await outcomes(
      "vitest",
      `let open = 0;
      test.each([1, 2])("number %i", { timeout: 50 }, (value) => { open++; onTestFinished(() => void open--); expect(open).toBe(1); });
      test.skipIf(true).each([1])("left out %i", () => { throw new Error(); });
      test("closed", () => expect(open).toBe(0));`,
    );
    expect(result).toEqual({ "number 1": "", "number 2": "", closed: "" });
  });

  it("calls a function once for its promise, and knows its mocks after a restore (#11039)", async () => {
    const [result] = await outcomes(
      "jest",
      `const f = jest.fn(async () => { throw new Error("x"); });
      beforeEach((done) => { jest.clearAllMocks(); setTimeout(done, 1); });
      it("once", async () => { await expect(f).rejects.toThrow("x"); expect(f).toHaveBeenCalledTimes(1); jest.restoreAllMocks(); });
      it("cleared", () => expect(f).not.toHaveBeenCalled());
      it("clock", async () => {
        jest.useFakeTimers();
        jest.setSystemTime("2020-01-01T00:00:00Z");
        const at = [];
        setTimeout(() => setTimeout(() => at.push(Date.now()), 5), 5);
        await jest.advanceTimersByTimeAsync(10);
        setInterval(() => at.push("tick"), 2);
        jest.advanceTimersByTime(4);
        jest.useRealTimers();
        expect(at).toEqual([Date.UTC(2020, 0, 1) + 10, "tick", "tick"]);
      });`,
    );
    expect(result).toEqual({ once: "", cleared: "", clock: "" });
  });

  it("compares with the snapshots that the repository has (#11029)", async () => {
    const stored = [
      "exports[`values > a b 1`] = `\n{\n  'b-c': Kind {\n    d: undefined\n  },\n  a: [\n    1,\n    \\`'\"\\\\n\\`\n  ]\n}\n`\n",
      "exports[`values 1`] = `\nas it is\n`\n",
      "exports[`other 1`] = `\n1\n`\n",
    ];
    mkdirSync(join(root, "ubq-snapshots"));
    writeFileSync(join(root, "ubq-snapshots/ubqtest-0.test.mjs.snap"), stored.join("\n"));
    const [result] = await outcomes(
      "ubqtest",
      `import { assert, test } from "ubqtest"; class Kind { d = undefined; }
       test("values", () => {
         assert.snapshot({ "b-c": new Kind(), a: [1, "'\\"\\n"] }, " a  b");
         assert.snapshot("as it is");
       });
       test("other", () => assert.snapshot(2));
       test("new", () => assert.snapshot(1));`,
    );
    rmSync(join(root, "ubq-snapshots"), { recursive: true });
    expect(result).toEqual({
      values: "",
      other: expect.stringContaining("expected"),
      new: "no stored snapshot new 1",
    });
  });

  it("loads modules with mocks as new instances (#11029)", async () => {
    writeFileSync(
      join(root, "place.mjs"),
      'import { sep } from "node:path"; export const place = () => sep; export const state = {};',
    );
    writeFileSync(
      join(root, "user.mjs"),
      'import { place, state } from "./place.mjs"; export const use = () => "at " + place(); export { state };',
    );
    writeFileSync(
      join(root, "user.cjs"),
      'const path = require("path"); module.exports = () => path.join("a", "b"); module.exports.state = {};',
    );
    writeFileSync(join(root, "hands-on.cjs"), 'module.exports = require("path");');
    writeFileSync(join(root, "default.cjs"), 'module.exports = require("./user.cjs")();');
    writeFileSync(join(root, "default.mjs"), 'import path from "path"; export default path.sep + path.join("/");');
    writeFileSync(join(root, "all.mjs"), 'export * from "./user.mjs"; export * from "./place.mjs";');
    const [ubqtest] = await outcomes(
      "ubqtest",
      `import { assert, mockImport, test } from "ubqtest"; import * as real from "./user.mjs";
       test("a module", async () => {
         const { state, use } = await mockImport(() => import("./user.mjs"), [[() => import("./place.mjs"), { place: () => "home" }]]);
         assert.equal(use(), "at home");
         assert.notEqual(state, real.state);
         assert.equal(real.use(), "at /");
       });
       test("a module of Node", async () => {
         const load = () => mockImport(() => import("./user.mjs"), [[() => import("path"), { sep: "|" }]]);
         assert.equal((await load()).use(), "at |");
         assert.notEqual((await load()).state, (await load()).state);
       });`,
    );
    const [tap] = await outcomes(
      "tap",
      `import t from "tap"; import real from "./user.cjs";
       t.test("CommonJS", async (t) => {
         const mocks = {};
         const copy = t.mock("./user.cjs", mocks);
         t.equal(copy(), real()); t.not(copy.state, real.state);
         mocks.path = { join: () => "mocked" };
         t.equal(t.mock("./user.cjs", mocks)(), "mocked");
         const { use } = await t.mockImport("./user.mjs", { path: { sep: "|" } });
         t.equal(use(), "at |");
         t.equal(t.mock("./default.cjs", { "./user.cjs": () => "a function" }), "a function");
         t.equal((await t.mockImport("./default.mjs", { path: { sep: "|", join: () => "/" } })).default, "|/");
       });
       t.test("as a whole, by a constant name", async (t) => {
         const place = "./hands-on.cjs";
         const whole = { own: 1 };
         t.equal(t.mock(place, { path: whole }), whole);
         t.throws(() => t.mock("./user.cjs", { path: whole })(), TypeError);
       });
       const load = (t, given) => t.mock("./user.cjs", given);
       t.test("unseen", (t) => { load(t, { path: {} }); t.end(); });
       t.test("computed", (t) => { const late = {}; late["pa" + "th"] = {}; t.mock("./user.cjs", late); t.end(); });
       t.test("missing", (t) => { t.mock("./none.cjs", {}); t.end(); });`,
    );
    const [vitest] = await outcomes(
      "vitest",
      `import { expect, it, vi } from "vitest"; import * as real from "./user.mjs";
       it("resets", async () => {
         expect((await import("./user.mjs")).state === real.state).toBe(true);
         vi.resetModules();
         const copy = await import("./user.mjs");
         expect(copy.state === real.state).toBe(false);
         expect((await import("./place.mjs")).state === copy.state).toBe(true);
         expect((await import("./all.mjs")).state === copy.state).toBe(true);
       });`,
    );
    expect([ubqtest, tap, vitest]).toEqual([
      { "a module": "", "a module of Node": "" },
      {
        CommonJS: "",
        "as a whole, by a constant name": "",
        unseen: expect.stringContaining("not a function"),
        computed: expect.stringContaining("did not see the mock of path"),
        missing: expect.stringContaining("instance"),
      },
      { resets: "" },
    ]);
  });

  it("replaces modules before a test file's imports (#11051)", async () => {
    mkdirSync(join(root, "nested"), { recursive: true });
    const files = {
      "dependency.mjs":
        'import { level } from "./config.mjs"; export const name = `real ${level}`; export const spare = 1; export default () => "default";',
      "config.mjs":
        "export let level = 1; export const raise = () => level++; export const flag = globalThis.ownTestsFlag; export default undefined;",
      "dependent.mjs":
        'import { sep } from "node:path"; import make, { name, spare } from "./dependency.mjs"; export const all = () => `${name} ${make()} ${sep}`; export const unused = () => spare;',
      "nested/helper.mjs":
        'export const place = import.meta.dirname; jest.mock("../dependency.mjs", () => ({ __esModule: true, name: "from a helper", default: () => "" }));',
      "late.mjs": "export const top = 1;",
      "between.mjs": 'export * from "./nested/helper.mjs";',
      "whole.mjs": 'import run from "./config.mjs"; export const ran = () => run();',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    const check = 'import { all, unused } from "./dependent.mjs"; import * as path from "node:path";';
    const vitest = await outcomes(
      "vitest",
      `import { expect, it, vi } from "vitest"; ${check} import made from "./dependency.mjs"; import { level, raise, flag } from "./config.mjs";
       const { mark, state } = vi.hoisted(() => { globalThis.ownTestsFlag = "set"; return { mark: vi.fn(() => "mocked"), state: { level: 5 } }; });
       const later = vi.fn(() => "later");
       vi.mock("./dependency.mjs", async (importOriginal) => ({ name: (await importOriginal()).name, default: mark }));
       vi.mock("./config.mjs", () => ({ get level() { return state.level; }, raise: () => later(), flag: globalThis.ownTestsFlag }));
       vi.mock("./late.mjs", () => vi.importActual("./late.mjs").then((real) => ({ ...real, top })));
       const top = "declared below";
       it("waits for its factory", async () => expect((await import("./late.mjs")).top).toBe(top));
       vi.mock("path", async () => ({ ...(await vi.importActual("path")), sep: "|" }));
       it("is replaced", () => {
         expect(all()).toBe("real 5 mocked |"); expect(path.sep).toBe("|");
         expect(made).toBe(mark); expect(mark).toHaveBeenCalledTimes(1);
       });
       it("is live", () => { state.level = 6; expect(level).toBe(6); expect(raise()).toBe("later"); expect(flag).toBe("set"); });
       it("has no other exports", () => expect(unused).toThrow("has no export spare"));`,
      `import { expect, it } from "vitest"; ${check} import { level, raise } from "./config.mjs";
       it("is its own", () => { expect(all()).toBe("real 1 default /"); raise(); expect(level).toBe(2); });`,
      `import { expect, it, vi } from "vitest"; import { flag } from "./config.mjs"; vi.hoisted(() => { globalThis.ownTestsFlag = "early"; });
       it("runs first", () => expect(flag).toBe("early"));`,
    );
    const jest = await outcomes(
      "jest",
      `import { place } from "./between.mjs"; import { ran } from "./whole.mjs"; ${check}
       jest.mock("path", () => ({ ...jest.requireActual("path"), sep: "|" }));
       jest.mock("./config.mjs", () => () => "a function");
       it("is replaced", () => {
         expect(all()).toBe("from a helper  |"); expect(path.sep).toBe("|"); expect(ran()).toBe("a function");
         expect(place.endsWith("nested")).toBe(true);
       });`,
    );
    expect([...vitest, ...jest]).toEqual([
      { "is replaced": "", "is live": "", "has no other exports": "", "waits for its factory": "" },
      { "is its own": "" },
      { "runs first": "" },
      { "is replaced": "" },
    ]);
  });

  it("compares inline snapshots as Vitest and Jest write them (#11051)", async () => {
    const value = `class Point { y = [1, , -0]; x = new Map([["a", new Set()]]); }
      const value = { point: new Point(), date: new Date(0), "a b": /a.b/, run() {}, none: undefined, "": 'say "hi"' };`;
    const snapshot = `\`
      {
        "": "say "hi"",
        "a b": /a\\\\.b/,
        "date": 1970-01-01T00:00:00.000Z,
        "none": undefined,
        "point": Point {
          "x": Map {
            "a" => Set {},
          },
          "y": [
            1,
            ,
            -0,
          ],
        },
        "run": [Function],
      }
    \``;
    const tests = (error: string) => `${value}
      it("object", () => expect(value).toMatchInlineSnapshot(${snapshot}));
      it("text", () => expect("a").toMatchInlineSnapshot('"a"'));
      it("error", () => expect(() => { throw new TypeError("no"); }).toThrowErrorMatchingInlineSnapshot('${error}'));
      it("other", () => expect([1]).toMatchInlineSnapshot("[]"));
      it("none", () => expect(1).toMatchInlineSnapshot());
      it("not", () => expect(1).not.toMatchInlineSnapshot("2"));`;
    const [vitest] = await outcomes("vitest", `import { expect, it } from "vitest"; ${tests("[TypeError: no]")}`);
    const [jest] = await outcomes("jest", `import { expect, it } from "@jest/globals"; ${tests('"no"')}`);
    const expected = {
      object: "",
      text: "",
      error: "",
      other: expect.stringContaining("inline snapshot"),
      none: expect.stringContaining("needs one"),
      not: expect.stringContaining("not allowed"),
    };
    expect([vitest, jest]).toEqual([expected, expected]);
  });

  it("loads what import() names while the test runs, with the names that Node saw (#11050)", async () => {
    writeFileSync(join(root, "counter.mjs"), "export let count = 0; export const add = () => ++count;");
    const sources = [
      `import { it } from "mocha"; import { add } from "./counter.mjs";
       const load = (name, query = "") => import("./" + name + ".mjs" + query);
       it("once", async () => {
         const before = (await load("counter")).count;
         if (add() !== before + 1 || (await load("counter")).count !== before + 1) throw new Error("another module");
       });
       it("anew for each query", async () => {
         const [one, same, two] = [await load("counter", "?1"), await load("counter", "?1"), await load("counter", "?2")];
         await load("gone", "?1").then(() => { throw new Error("found") }, () => {});
         if (one !== same || one === two || one.add() !== 1 || two.count !== 0) throw new Error("not its own module");
       });`,
      `"use strict"
        const { pathToFileURL } = require("node:url"); const load = (name) => import(name);
       it("CommonJS", async () => {
         (await load("node:path")).join("a");
         const { count } = await load(pathToFileURL(__dirname + "/counter.mjs"));
         if (count !== 1 || (function () { return this; })()) throw new Error("another module, or not strict");
       });`,
    ];
    const files = ["computed.test.mjs", "computed.test.cjs"];
    for (const [index, file] of files.entries()) {
      writeFileSync(join(root, file), rewriteTest(sources[index]!, { toFrameworks: "./.own-tests" }));
      expect(addComputedImports(root, file)).toBe(true);
    }
    const entry = writeProgram(root, files, {
      name: "computed",
      framework: "mocha",
      registry: REGISTRY_IN_NODE_SOURCE,
    });
    const inNode = await runInNode(entry);
    for (const file of files) await useNamesOfNode(root, file);
    for (const result of [inNode, await runInNode(entry)])
      expect(files.map((file) => resultOfFile(result, file).statuses)).toEqual([[true, true], [true]]);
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
       process.chdir(shared + "/deep");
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

  it("names the directory of the repository as a compiled program does", async () => {
    const name = "JSON.stringify([process.cwd(), process.cwd() + '/a'])";
    const [names] = await outcomes("ubqtest", `import { test } from "ubqtest"; test(${name}, () => {});`);
    expect(names).toEqual({ '["/","/a"]': "" });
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

  it("finds the directive behind many comments (#11086)", () => {
    const comments = "/** a * b */\n".repeat(40);
    expect(withFirstLine(`${comments}"use strict";`, "line;")).toBe(`${comments}"use strict";line;`);
    expect(withFirstLine(`${comments}code;`, "line;")).toBe(`line;${comments}code;`);
  });

  it("gives the tests' helpers the repository by the package's name (#11086)", () => {
    const write = (path: string, text: string) => {
      mkdirSync(join(root, "helpers", path, ".."), { recursive: true });
      writeFileSync(join(root, "helpers", path), text);
    };
    write("node_modules/a/index.js", 'module.exports = "another copy";');
    write("node_modules/helper/index.js", 'module.exports = require("a");');
    write("node_modules/other/index.js", 'module.exports = require("a");');
    write("node_modules/outer/index.js", 'module.exports = require("inner");');
    write("node_modules/outer/node_modules/inner/index.js", 'module.exports = require("a");');
    write("repository/index.js", 'module.exports = "the repository";');
    const helper = { peerDependencies: { a: "*" } };
    const packages = {
      "": {},
      "node_modules/helper": helper,
      "node_modules/other": {},
      "node_modules/outer/node_modules/inner": helper,
    };
    write("package-lock.json", JSON.stringify({ packages }));
    linkRepository("a", join(root, "helpers"), join(root, "helpers/repository"));
    const load = createRequire(join(root, "helpers/repository/index.js"));
    expect(["helper", "a", "outer", "other"].map((name) => load(name))).toEqual([
      "the repository",
      "the repository",
      "the repository",
      "another copy",
    ]);
  });

  it("gives the repository copies of its dependencies, which find it by the package's name (#11098)", () => {
    const write = (path: string, text: string) => {
      mkdirSync(join(root, "release", path, ".."), { recursive: true });
      writeFileSync(join(root, "release", path), text);
    };
    const packages = {
      a: { b: "1", c: "1", shared: "1" },
      b: { a: "1", shared: "1", deep: "1" },
      c: { shared: "2", deep: "1" },
      "c/node_modules/shared": {},
      deep: { shared: "1" },
      shared: {},
    };
    for (const [name, dependencies] of Object.entries(packages)) {
      const loads = Object.keys(dependencies).map((needed) => `${needed}: require("${needed}")`);
      write(`node_modules/${name}/package.json`, JSON.stringify({ dependencies }));
      write(`node_modules/${name}/index.js`, `module.exports = { is: "${name}", ${loads.join()} };`);
    }
    write("node_modules/a/index.js", 'module.exports = "the published package";');
    write("repository/index.js", 'module.exports = "the repository";');
    write("package-lock.json", JSON.stringify({ packages: {} }));
    const repository = join(root, "release/repository");
    linkRepository("a", join(root, "release"), repository);
    copyDependencies(join(root, "release/node_modules/a"), repository);
    const load = createRequire(join(repository, "index.js"));
    expect(load("b")).toMatchObject({ a: "the repository", deep: { shared: { is: "shared" } } });
    expect(load("b").shared).toBe(load("shared"));
    // Each finds the version that it was installed with.
    expect(load("c").shared.is).toBe("c/node_modules/shared");
  });

  it("does not count a test that skips itself", async () => {
    const [result] = await outcomes("ubqtest", 'import { test } from "ubqtest"; test("a", ({ skip }) => skip("why"));');
    expect(result.a).toContain("skipped: why");
  });

  it("cleans up after a file where no test follows the hook", async () => {
    const [, second] = await outcomes(
      "tap",
      'import t from "tap"; t.test("a", (t) => t.end()); t.teardown(() => void (globalThis.isOver = true));',
      'import t from "tap"; t.test("b", (t) => { t.equal(globalThis.isOver, true); t.end(); });',
    );
    expect(second).toEqual({ b: "" });
  });
});
