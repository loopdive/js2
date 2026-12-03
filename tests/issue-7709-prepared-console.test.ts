// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7709) On the Prepared path `console` is the standalone realm's console object (#6671), like `Math`: an object
// whose log/warn/error/info/debug write each argument's ToString, joined by spaces, as one stdout line.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  agreesWithNode,
  preparedOptions,
  refusal,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** node's console lines for `source`, each argument by ToString (the realm console's rendering, B1). */
function nodeStdout(source: string): string {
  let out = "";
  const write = (...args: unknown[]) => {
    out += args.map(String).join(" ") + "\n";
  };
  runInNewContext(source, { console: { log: write, warn: write, error: write, info: write, debug: write } });
  return out;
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
    // node's console has more members; the realm's has none but the output methods (#6671).
    expect(await runPrepared(`if (console.createTask !== undefined) throw 1;`)).toBe("returned");
    expect(await runPrepared(`if (console.createTask === undefined) throw 1;`)).toBe("threw");
  }, 120_000);

  it("writes each call's arguments as one line", async () => {
    const source = `console.log("hi");
console.warn(1, "a");
console.error();
console.info(true, null, undefined, -0, 1.5);
console.debug({ toString: function () { return "T"; } });
function f(o) { if (o.x) console.log("x is", o.x); }
f({ x: 2 });`;
    const expected = nodeStdout(source);
    expect(expected).toBe("hi\n1 a\n\ntrue null undefined 0 1.5\nT\nx is 2\n");
    expect(await preparedStdout(source)).toBe(expected);
  }, 120_000);

  it("refuses a console method called through a value, and an undeclared global's read still throws", async () => {
    expect(await refusal(`var f = console.log; f("x");`)).toContain("js.closure.call");
    expect(() => new Function("nosuch.x;")()).toThrow(ReferenceError);
    expect(await runPrepared("nosuch.x;")).toBe("threw");
  }, 120_000);
});
