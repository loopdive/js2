// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8737 — a program that makes no closure of its own still calls through values.
import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 900_000;
const compiled = (source: string) =>
  compileAfterRpc(source, { ...preparedOptions(), fileName: "test.ts", skipSemanticDiagnostics: true });
const CALLS = "function big(f: any): any { return f(1); }\n";
const MAX = "const m: any = Math.max; return Number(m(k, 2));";

/** `run(argument)` of the module `source`, which has no top-level code. */
async function run(source: string, argument: number): Promise<unknown> {
  const result = await compiled(source);
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return (instantiatePreparedArtifact(result).instance.exports.run as (k: number) => unknown)(argument);
}

it(
  "calls through a parameter: a call not reached, and the TypeError of one that is",
  async () => {
    expect(
      await run(
        `${CALLS}export function run(k: number): number { if (k < 0) return Number(big(k)); return k + 1; }`,
        3,
      ),
    ).toBe(4);
    expect(
      await run(
        `${CALLS}export function run(k: number): number {
  let r = 0; try { big(k); } catch (e) { r = e instanceof TypeError ? 5 : 6; } return r;
}`,
        3,
      ),
    ).toBe(5);
  },
  SLOW,
);

it(
  "answers a built-in called through a value at the call (#8720), and aborts where the realm's caller is needed",
  async () => {
    const source = `export function run(k: number): number { if (k < 0) { ${MAX} } return k + 1; }`;
    expect(await run(source, 3)).toBe(4);
    expect(await run(source, -3)).toBe(2);
    const called =
      "export function run(k: number): number { const m: any = Math.max; return Number(m.call(null, k, 2)); }";
    await expect(run(called, 3)).rejects.toThrow("unreachable");
  },
  SLOW,
);

it(
  "aborts at an argument list, whose elements the realm's caller reads (#8720)",
  async () => {
    const source = `export function run(k: number): number {
  if (k < 0) return Number(Reflect.apply(Math.max as any, undefined, [k, 2])); return k + 1;
}`;
    expect(await run(source, 3)).toBe(4);
    await expect(run(source, -3)).rejects.toThrow("unreachable");
  },
  SLOW,
);

it(
  "answers a string replacement, and aborts at a function one, whose arguments are such a list (#8720)",
  async () => {
    const source = `function go(a: any, b: any): any { return a.replace(/x/g, b); }
export function run(k: number): number { return go("axbx", k < 0 ? function () { return "y"; } : "y") === "ayby" ? 1 : 0; }`;
    expect(await run(source, 3)).toBe(1);
    await expect(run(source, -3)).rejects.toThrow("unreachable");
  },
  SLOW,
);
