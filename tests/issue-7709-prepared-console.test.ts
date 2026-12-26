// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7709) On the Prepared path `console` is the standalone realm's console object (#6671), like `Math`: an object
// whose log/warn/error/info/debug print their arguments as node does, joined by spaces, as one stdout line. Objects and
// format strings are `issue-7172-prepared-console-objects.test.ts`.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { GLOBAL_LIBRARIES } from "../src/compiler/global-libraries.js";
import { demandedLibraries } from "../src/compiler/realm-library-supply.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  preparedOptions,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** What node itself prints for `source`, stdout and stderr in order (the realm has one sink for both). */
function nodeOutput(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "issue-7709-")), "out.txt");
  const fd = openSync(file, "w");
  try {
    const child = spawnSync(process.execPath, ["-e", source], { stdio: ["ignore", fd, fd] });
    expect(child.status).toBe(0);
  } finally {
    closeSync(fd);
  }
  return readFileSync(file, "utf8");
}

/** The Prepared program's stdout after its top-level code ran. */
async function preparedStdout(source: string): Promise<string> {
  await yieldToRpc();
  const result = await compile(source, preparedOptions());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  (exports.__module_init as (() => void) | undefined)?.();
  const length = (exports.__stdout_prepare as () => number)();
  const char = exports.__stdout_char as (index: number) => number;
  return String.fromCharCode(...Array.from({ length }, (_, index) => char(index)));
}

/** `source` prints what node prints. */
async function printsAsNode(source: string): Promise<void> {
  expect(await preparedStdout(source)).toBe(nodeOutput(source));
}

describe("#7709 console on the Prepared path", () => {
  it("compiles acorn's guarded warning and agrees with node", async () => {
    await agreesWithNode(`function w(o) {
  if (o.x && typeof console !== "undefined" && console.warn) console.warn("x");
  return 1;
}
var out = String(w({}));`);
  }, 120_000);

  it("is an object with the output methods, tagged as node's console", async () => {
    await agreesWithNode(`var out = typeof console + ":" + !!console.warn + ":" + typeof console.log + ":" +
  Object.prototype.toString.call(console);`);
  }, 120_000);

  it("has enumerable, writable, configurable methods, as node's console does", async () => {
    await agreesWithNode(`var d = Object.getOwnPropertyDescriptor(console, "warn");
var out = [typeof console.warn, d.enumerable, d.writable, d.configurable].join();`);
  }, 120_000);

  // node's console has more members than the realm models (`table`, `time`, …): a read of any other key, the
  // inherited ones included (ToPrimitive's `toString`, `propertyIsEnumerable`), and a walk of its keys abort.
  it.each([
    "typeof console.table;",
    "console.time === undefined;",
    "console.nosuch;",
    "String(console);",
    'console.propertyIsEnumerable("log");',
    "for (var key in console);",
  ])(
    "aborts on a member the realm does not model: %s",
    async (source) => {
      await abortsAtRunTime(`console.warn; ${source}`);
    },
    120_000,
  );

  it("prints each call's primitive arguments as one line, as node does", async () => {
    await printsAsNode(`console.log("hi");
console.warn(1, "a", -0, 0, NaN, 1.5);
console.error();
console.info(true, null, undefined);
function f(o) { if (o.x) console.debug("x is", o.x); }
f({ x: 2 });`);
  }, 120_000);

  it("prints through a detached method and through call", async () => {
    await printsAsNode(`var f = console.log;
f("x", 2);
f();
console.warn.call(console, "c", -0, "d");`);
  }, 120_000);

  it("prints an object and a format string through each method, detached and through call", async () => {
    await printsAsNode(`console.warn({ a: 1 }); console.error("a%sb", 1); console.log("50%%", 1);
var f = console.log; f("%d items", 3, [1]); f.call(null, "50%"); f("100% sure", 3); console.info.call(console, [2]);
console.log("50% done", 1); console.debug("%x", 2); console.log("a", "b%s");`);
  }, 120_000);

  it("still throws for a read of an undeclared global", async () => {
    expect(() => new Function("nosuch.x;")()).toThrow(ReferenceError);
    expect(await runPrepared("nosuch.x;")).toBe("threw");
  }, 120_000);
});

describe("#9761 standalone console tasks", () => {
  it("only links tasks when both the realm console and its task method are used", () => {
    const linked = (source: string) => {
      const ast = analyzeMultiSource({ "main.mjs": source }, "main.mjs", undefined, { allowJs: true });
      return demandedLibraries(GLOBAL_LIBRARIES, ast, false, []).sources.some(
        ({ library }) => library.name === "console-tasks",
      );
    };
    expect(linked("console.log(1)")).toBe(false);
    expect(linked("const console = { createTask() {} }; console.createTask()")).toBe(false);
    expect(linked("const { createTask } = console; createTask('a')")).toBe(true);
    expect(linked("globalThis.console['createTask']('b')")).toBe(true);
  });

  const cases = [
    [
      "captured intrinsics and a forged receiver",
      `var make = console.createTask;
       WeakSet.prototype.add = WeakSet.prototype.has = Reflect.apply = function () { throw 1; };
       var task = make("outer"), caught = false;
       try { task.run.call(Object.create(task), function () {}); } catch (e) { caught = e instanceof Error; }
       if (!caught || task.run(function () { return 1; }) !== 1) throw 2;`,
    ],
    [
      "detached creation, shared run, receiver and return value",
      `var make = console.createTask, a = make("outer"), b = make("inner"), seen = 0;
       var answer = a.run.call(b, function () {
         "use strict";
         if (this !== undefined || arguments.length !== 0) throw 0;
         seen++;
         return b.run(function () { return a; });
       }, 1);
       if (a === b || a.run !== b.run || answer !== a || seen !== 1) throw 1;`,
    ],
    [
      "nonempty names, callback validation and receiver branding",
      `var task = console.createTask("a"), seen = 0;
       function fails(f) { try { f(); } catch (e) { if (e instanceof Error) seen++; } }
       fails(function () { console.createTask(""); });
       fails(function () { console.createTask({toString() { throw 1; }}); });
       fails(function () { task.run(null); });
       fails(function () { task.run.call({run: task.run}, function () { throw 1; }); });
       if (seen !== 4) throw 2;`,
    ],
    [
      "propagates callback exceptions and remains reusable",
      `var task = console["createTask"]("a"), caught;
       try { task.run(function () { throw task; }); } catch (e) { caught = e; }
       if (caught !== task || task.run(function () { return 7; }) !== 7) throw 1;`,
    ],
    [
      "method descriptors and replacements",
      `var d = Object.getOwnPropertyDescriptor(console, "createTask");
       if (!d.enumerable || !d.configurable || !d.writable || d.value.length !== 0) throw 1;
       var task = d.value("a");
       if (task.run.name !== "run" || task.run.length !== 0) throw 2;
       console.createTask = function () { return 5; };
       if (console.createTask("x") !== 5) throw 3;`,
    ],
  ];
  for (const target of ["standalone", "linear"] as const) {
    it.each(cases)(
      target + " %s",
      async (_name, source) => {
        expect(
          await runPrepared(source, {
            ...preparedOptions(),
            target,
            backend: target === "linear" ? "linear" : "wasmgc",
          }),
        ).toBe("returned");
      },
      120_000,
    );
  }
});
