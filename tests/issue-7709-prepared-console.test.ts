// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7709) On the Prepared path `console` is the standalone realm's console object (#6671), like `Math`: an object
// whose log/warn/error/info/debug print their primitive arguments as node does, joined by spaces, as one stdout line.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  preparedOptions,
  runPrepared,
  runnerOptions,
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

  // node's console has more members than the realm models (`table`, `createTask`, …): a read of any other key, the
  // inherited ones included (ToPrimitive's `toString`, `propertyIsEnumerable`), and a walk of its keys abort.
  it.each([
    "typeof console.table;",
    "console.createTask === undefined;",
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

  it("aborts on an object argument, which node prints by inspection", async () => {
    await abortsAtRunTime(
      `console.log({ a: 1 });`,
      runnerOptions(),
      "console output of an object: node prints it by inspection",
    );
  }, 120_000);

  it("aborts on a format string followed by more arguments, which node formats", async () => {
    // A `%` that is no directive, a directive alone, or one in a later argument prints as it is.
    await printsAsNode(`console.log("50%"); console.log("50% done", 1); console.log("%x", 2);
console.log("a", "b%s"); var f = console.log; f("%d"); f("100% sure", 3);`);
    const formatted: Readonly<Record<string, string>> = {
      'console.log("a%sb", 1);': "a1b\n",
      'console.log("50%%", 1);': "50% 1\n",
      'var f = console.log; f("%d items", 3);': "3 items\n",
    };
    for (const [source, printed] of Object.entries(formatted)) {
      expect(nodeOutput(source)).toBe(printed);
      await abortsAtRunTime(
        source,
        runnerOptions(),
        "console output of a format string: node formats it with util.format",
      );
    }
  }, 120_000);

  it("still throws for a read of an undeclared global", async () => {
    expect(() => new Function("nosuch.x;")()).toThrow(ReferenceError);
    expect(await runPrepared("nosuch.x;")).toBe("threw");
  }, 120_000);
});
