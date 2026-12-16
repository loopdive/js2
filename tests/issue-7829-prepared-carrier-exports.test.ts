// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7829 — a standalone Prepared module presents its non-numeric exports as globals of the dynamic-value carrier: an
// object, a string, a RegExp, a constructor function, and a function with dynamic parameters (its function value).
// Numeric exports keep their numeric global and a parameterless numeric function its direct function export. A
// `--wit` program keeps refusing a non-numeric export.
import { afterEach, describe, expect, it, vi } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions, refusal, runPrepared, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const moduleOptions = () => ({ ...preparedOptions(), fileName: "test.mjs" });
// `LATER` writes values of another type than the checker infers (`r = null`), which a JS program may.
const writingOptions = () => ({ ...moduleOptions(), skipSemanticDiagnostics: true });

const BODY = `var o = { a: 1, b: "x" };
var s = "str";
var r = /a+/g;
var P = function P(v) { this.v = v; };
P.prototype.get = function () { return this.v; };
function wrap(x) { return { inner: x, held: new P(x).get() }; }
function sum(a, b) { return a + b; }
function answer() { return 42; }
var n = 3;
n++;
export var list = [1, 2];
export const k = 5;
var w = wrap(o);
var out = String(w.inner.a) + w.inner.b + w.held.b + s + r.test("caaa") + sum(2, 3) + sum("p", "q") + answer() +
  n + list.length + k + typeof wrap + (new P(7) instanceof P);
`;
// Writes after `out`: an export is the binding's own storage, so it shows each one (a live binding).
const LATER = "r = null; o = P; s = list; wrap = sum;\n";
const EXPORTS = "export { o, s, r, P, wrap, sum as add, answer, n };\n";
// node's answer: the body as strict function code, which holds no `export`; none changes a value.
const nodeAnswer = (): string =>
  String(new Function(`"use strict";\n${BODY.replace(/^export /gm, "")}\nreturn out;`)());
const asserting = (answer: string) => `${BODY}if (out !== ${JSON.stringify(answer)}) throw 1;\n${LATER}${EXPORTS}`;

/** Each export's kind and, for a global, its type in the module's text. */
function exportTypes(wat: string): Record<string, string> {
  const type = /^\s*\(global \$\S+ (\(mut [a-z0-9]+\)|\(mut \(ref [^)]*\)\)|\(ref [^)]*\)|[a-z0-9]+)/gm;
  const globals = [...wat.matchAll(type)].map((match) => match[1]!);
  const rows: Record<string, string> = {};
  for (const [, name, kind, index] of wat.matchAll(/\(export "([^"]+)" \((func|global) (\d+)\)\)/g))
    rows[name!] = kind === "func" ? "func" : globals[Number(index)]!;
  return rows;
}

describe("#7829 — carrier exports on the standalone Prepared path", () => {
  it(
    "exports each non-numeric binding as its live externref global, keeps numeric exports, and runs as node does",
    async () => {
      const expected = nodeAnswer();
      await yieldToRpc();
      const result = await compile(asserting(expected), { ...writingOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const module = new WebAssembly.Module(result.binary);
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const types = exportTypes(result.wat!);
      const carrier = "(mut externref)";
      expect(types).toMatchObject({
        o: carrier,
        s: carrier,
        r: carrier,
        P: carrier,
        wrap: carrier,
        add: carrier,
        list: carrier,
        answer: "func",
        n: "(mut f64)",
        k: "(mut f64)",
      });
      const exports = instantiatePreparedArtifact(result).instance.exports;
      (exports.__module_init as (() => void) | undefined)?.();
      expect((exports.n as WebAssembly.Global).value).toBe(4);
      expect((exports.answer as () => number)()).toBe(42);
      const value = (name: string) => (exports[name] as WebAssembly.Global).value as unknown;
      for (const name of ["P", "add", "list"]) expect(value(name)).not.toBeNull();
      expect(value("r")).toBeNull();
      expect(value("o")).toBe(value("P"));
      expect(value("s")).toBe(value("list"));
      expect(value("wrap")).toBe(value("add"));
      expect(await runPrepared(asserting(`${expected}!`), writingOptions())).toBe("threw");
    },
    SLOW,
  );

  // A `--wit` program has no carrier-export projection: its IR and refusals are those of a program before #7829.
  it.each([
    [
      "a function with a dynamic parameter, which keeps its direct export",
      "function f(x) { return x; } var out = f(1); export { f };",
      "source unit, export ABI and actual function-space export must join exactly",
    ],
    [
      "an object",
      "var o = { a: 1 }; var out = o.a; export { o };",
      "source binding slot, global ABI slot and physical export must join exactly",
    ],
  ])(
    "keeps refusing under --wit %s",
    async (_label, program, message) => {
      const witOptions = { ...moduleOptions(), wit: true } as ReturnType<typeof moduleOptions>;
      expect(await refusal(program, witOptions)).toContain(message);
    },
    SLOW,
  );
});
