// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7833 — on the standalone Prepared path a function declaration the `export` modifier exports (`export function`,
// `export default function`, generators included) is presented as #7829's `export { f }` is: when its signature is
// not primitive, its export is the `(mut externref)` global of its function value. A primitive signature keeps its
// direct function export, and a `--wit` program keeps refusing a non-primitive one.
import { afterEach, describe, expect, it, vi } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions, refusal, runPrepared, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const moduleOptions = () => ({ ...preparedOptions(), fileName: "test.mjs", skipSemanticDiagnostics: true });

/** Each export's kind and, for a global, its type in the module's text. */
function exportTypes(wat: string): Record<string, string> {
  const type = /^\s*\(global \$\S+ (\(mut [a-z0-9]+\)|\(mut \(ref [^)]*\)\)|\(ref [^)]*\)|[a-z0-9]+)/gm;
  const globals = [...wat.matchAll(type)].map((match) => match[1]!);
  const rows: Record<string, string> = {};
  for (const [, name, kind, index] of wat.matchAll(/\(export "([^"]+)" \((func|global) (\d+)\)\)/g))
    rows[name!] = kind === "func" ? "func" : globals[Number(index)]!;
  return rows;
}

async function compiled(source: string, options = moduleOptions()) {
  await yieldToRpc();
  const result = await compile(source, { ...options, emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  (exports.__module_init as (() => void) | undefined)?.();
  return { types: exportTypes(result.wat!), exports };
}

const BODY = `export function wrap(o) { return { inner: o, kind: typeof o }; }
var w = wrap({ a: 1 });
var out = w.kind + w.inner.a + typeof wrap + wrap.length + wrap.name;
`;
// node's answer: the body as strict function code, which holds no `export`.
const nodeAnswer = (): string =>
  String(new Function(`"use strict";\n${BODY.replace(/^export /gm, "")}\nreturn out;`)());
const asserting = (answer: string, later = "") => `${BODY}if (out !== ${JSON.stringify(answer)}) throw 1;\n${later}`;

describe("#7833 — `export function` declarations as carrier exports on the standalone Prepared path", () => {
  it(
    "exports `export function f(o)` as the live externref global of its function value, and runs as node does",
    async () => {
      const expected = nodeAnswer();
      // A later write of the binding is the export's own storage: the export shows it (a live binding).
      const { types, exports } = await compiled(asserting(expected, "var before = wrap;\nwrap = null;\n"));
      expect(types.wrap).toBe("(mut externref)");
      expect((exports.wrap as WebAssembly.Global).value).toBeNull();
      expect(await runPrepared(asserting(expected), moduleOptions())).toBe("returned");
      expect(await runPrepared(asserting(`${expected}!`), moduleOptions())).toBe("threw");
    },
    SLOW,
  );

  it(
    "exports generators, named and anonymous `export default` ones included, as their function values",
    async () => {
      const source = `var count = 0;
export function* g() {} if (true) { count += 1; }
export default function* () {}
g.tag = "t";
if (count !== 1 || g.tag !== "t" || typeof g !== "function") throw 1;
`;
      const { types, exports } = await compiled(source);
      expect(types).toMatchObject({ g: "(mut externref)", default: "(mut externref)" });
      for (const name of ["g", "default"]) expect((exports[name] as WebAssembly.Global).value).not.toBeNull();
      const named = await compiled("export default function* G() {}\nG.foo = '';\n");
      expect(named.types.default).toBe("(mut externref)");
      expect((named.exports.default as WebAssembly.Global).value).not.toBeNull();
    },
    SLOW,
  );

  it(
    "keeps the direct function export of a primitive signature",
    async () => {
      const { types, exports } = await compiled("export function add(a: number, b: number): number { return a + b; }", {
        ...moduleOptions(),
        fileName: "test.mts",
      });
      expect(types.add).toBe("func");
      expect((exports.add as (a: number, b: number) => number)(2, 3)).toBe(5);
    },
    SLOW,
  );

  // A `--wit` program has no carrier-export projection: an `export function` keeps its direct export and its refusal.
  it(
    "keeps refusing under --wit",
    async () => {
      const witOptions = { ...moduleOptions(), wit: true } as ReturnType<typeof moduleOptions>;
      expect(await refusal("export function f(x) { return x; } var out = f(1);", witOptions)).toContain(
        "complete synchronous numeric or Boolean function declarations are required",
      );
    },
    SLOW,
  );
});
