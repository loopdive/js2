// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) Runs a program whose sealed constructors have structs, and compares its answer with the JS engine's. Without
 * structs the same program is what it was before, which the tests of those features cover.
 */
import { createContext, runInContext } from "node:vm";
import { expect, vi } from "vitest";
import * as facts from "../../src/ir/classes/sealed-facts.js";
import { compile } from "../../src/test262/test262-prepared-entry.js";

/** `wrong`: the claim that nothing but instances of sealed constructors reaches any access of one. */
type Claims = "real" | "none" | "wrong";

const structs = { claims: "real" as Claims, names: [] as string[] };
const { sealedFacts } = facts;
vi.spyOn(facts, "sealedFacts").mockImplementation((source, known) => {
  const real = sealedFacts(source, known);
  if (structs.claims === "none") return { ...real, constructors: [] };
  structs.names = real.constructors.map(({ layout }) => layout.name).sort();
  if (structs.claims === "real") return real;
  const accesses = new Map([...real.accesses].map(([node, access]) => [node, { ...access, hasOtherReceivers: false }]));
  return { ...real, accesses };
});

const OPTIONS = {
  fileName: "sealed.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  // The reader's `export` makes it a module, whose code would be strict, unlike the engine's script.
  inferModuleStrictArguments: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

/** The program's `test()` gives a string; the module answers it one unit at a time. */
const READER = `
var __text;
export function unit(i: number): number { if (i === 0) __text = String(test()); return i < __text.length ? __text.charCodeAt(i) : -1; }`;

export async function binaryOf(source: string, claims: Claims): Promise<Uint8Array> {
  structs.claims = claims;
  structs.names = [];
  const result = await compile(source + READER, { ...OPTIONS } as never);
  expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
  return result.binary;
}

/** What the compiled `test()` gives, and the constructors that the compiler made structs for. */
export async function run(source: string, claims: Claims = "real"): Promise<{ answer: string; sealed: string[] }> {
  const binary = await binaryOf(source, claims);
  const { exports } = (await WebAssembly.instantiate(binary as BufferSource, {})).instance;
  const unit = exports.unit as (i: number) => number;
  let answer = "";
  for (let i = 0, code = unit(0); code >= 0; code = unit(++i)) answer += String.fromCharCode(code);
  return { answer, sealed: structs.names };
}

/** The program answers as in the JS engine, with the instances of `sealed` as structs. */
export async function check(source: string, sealed: readonly string[]): Promise<void> {
  const answer = String(runInContext(`${source}\ntest()`, createContext({})));
  expect(await run(source)).toEqual({ answer, sealed });
}

export const POINT = `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.add = function (o) { return new P(this.x + o.x, this.y + o.y); };
P.prototype.who = function () { return "P"; };
`;
export const REPORT = `
var out = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other"); } }
function id(v) { return v; }
`;
