// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9810) `Object.create(null)` is a call like any other of the realm's `Object`: whatever the program does to that name
// or to its member, the call does what it does in Node. Until then a proof over the whole program (#3518) chose a
// lowering of its own for some of these calls.
import { afterEach, describe, expect, it, vi } from "vitest";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../src/ir/core/nodes.js";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { sourceInput, sourcePacket } from "./helpers/typed-program-fixtures.js";

afterEach(() => vi.restoreAllMocks());

const PROGRAMS: Readonly<Record<string, string>> = {
  "an object without a prototype": `function f(n) { var o = Object.create(null); o.v = n; return typeof o + o.v + ("toString" in o); }
var out = f(1);`,
  "a parameter with the name": `function f(Object) { return Object.create(null); } var out = "" + f({ create: function () { return 7; } });`,
  "a replaced member": `var old = Object.create; Object.create = function (p) { return p === null ? "mine" : old(p); };
function f() { return Object.create(null); } var out = f();`,
  "a member that another name replaces": `var other = Object; other.create = function () { return "mine"; };
function f() { return Object.create(null); } var out = f();`,
  "a replaced constructor": `function f() { return Object.create(null); } var before = typeof f();
Object = { create: function () { return "mine"; } }; var out = before + f();`,
  "other forms of the call": `var create = Object.create;
var out = [create(null), (Object.create)(null), Object["create"](null), Object?.create(null), Object.create?.(...[null])]
  .map(function (o) { return Object.getPrototypeOf(o) === null; }).join();`,
};

describe("agrees with Node", () => {
  it.each(Object.entries(PROGRAMS))(
    "%s",
    (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut),
    60_000,
  );
});

function calls(functions: readonly IrFunction[]): string[] {
  const names: string[] = [];
  const visit = (instr: IrInstr): void => void (instr.kind === "call" && names.push(instr.target.name));
  for (const fn of functions)
    for (const block of fn.blocks) for (const instr of block.instrs) forEachInstrDeep(instr, visit);
  return names;
}

it("(#7354) lowers a plain literal as an ordinary object", () => {
  const { source } = sourcePacket({ "./entry.ts": "export function run(){const x={value:7};return 7;}" });
  expect(calls(source.ir.functions)).toContain("js.object.create-default");
});

it.each([
  { target: "host", backend: "wasmgc" },
  { target: "wasi", backend: "wasmgc" },
  { target: "host", backend: "linear" },
] as const)("(#3518) prepares no program for $target/$backend", (policy) => {
  const text = "export function run(){ const x=Object.create(null); return 7; }";
  expect(prepareIrProgramSources({ ...sourceInput({ "./entry.ts": text }), policy }).kind).toBe("unsupported");
});
