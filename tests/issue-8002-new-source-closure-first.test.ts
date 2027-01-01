// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8002 — `new` on the Prepared path in a program with source functions that holds exactly one built-in whose
// [[Construct]] throws (`BigInt` or `Symbol`): the callee's source-closure layout test comes before that built-in's
// identity test, so a source constructor costs one runtime call there, not a getter and a strict equality.
// IsConstructor keeps node's answers: a TypeError for the held built-in, an arrow function and a getter; a source and a
// bound constructor construct. In a program that holds neither built-in, `new`'s IsConstructor chain takes no layout
// test; a bound function's target and `Reflect.construct`'s target still take one, so that case's program uses neither.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { BFN_ID_FIELD_IDX } from "../src/runtime/wasmgc/values/closure-layouts.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { importCount, physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const program = (held: "BigInt" | "Symbol") => `var H = ${held};
function F(a) { this.a = a; }
F.prototype.k = 2;
var bound = F.bind(null, 5);
var arrow = () => 1;
var getter = Object.getOwnPropertyDescriptor({ get x() { return 1; } }, "x").get;
function make(C) { return new C(1); }
function te(C) { try { make(C); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var o = make(F), p = make(bound);
var out = [o.a, o.k, o instanceof F, p.a, p.k, p instanceof F, te(H), te(arrow), te(getter)].join("|");`;

it.each(["BigInt", "Symbol"] as const)(
  "IsConstructor agrees with node in a program holding only %s",
  async (held) => agreesWithNode(program(held), true, runnerOptions(), freshRealmOut),
  SLOW,
);

/** The emitted module of `source`, which must run in node and compile through the strict Prepared entry. */
async function emitted(source: string): Promise<WasmModule> {
  expect(() => runInNewContext(source, {})).not.toThrow();
  const emission = vi.spyOn(emitter, "emitBinary");
  const result = await compileAfterRpc(source, runnerOptions());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  return structuredClone(lastEmitted(emission)!);
}

function callersOf(mod: WasmModule, callee: string): string[] {
  const callers = new Set<string>();
  for (const { name, body } of mod.functions)
    walkInstructionDag(body, (instr) => {
      if (instr.op === "call" && mod.functions[physicalFunctionIndex(mod, instr.funcIdx)]?.name.endsWith(callee))
        callers.add(name);
    });
  return [...callers];
}

const instantiate = (mod: WasmModule) =>
  new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)))).exports;

const NEWS = 200;
const counted = `var H = BigInt;
function F(a) { this.a = a; }
function make(C) { return new C(1); }
var sum = 0;
for (var i = 0; i < ${NEWS}; i++) sum += make(F).a;
var bigint = "none";
try { make(H); } catch (e) { bigint = e instanceof TypeError ? "TE" : "other"; }
if (sum !== ${NEWS} || bigint !== "TE") throw 1;`;

it(
  "a source constructor takes the layout test and never the held built-in's identity test",
  async () => {
    const mod = await emitted(counted);
    // The layout test only needs to exclude metadata carriers. It never needs a builtin ordinal.
    const matchCallers = callersOf(mod, "builtins:match");
    expect(matchCallers.length).toBeGreaterThan(0);
    expect(matchCallers.filter((name) => name.endsWith("has-source-closure-layout"))).toEqual([]);
    const entries = (suffix: string) => {
      const fns = mod.functions.filter((fn) => fn.name?.endsWith(suffix));
      expect(fns.map((fn) => fn.name)).toHaveLength(1);
      fns[0]!.body.unshift(...counter(mod, suffix));
    };
    entries("has-source-closure-layout");
    entries("%BigInt%:getter");
    entries("builtins:match");
    expect(mod.functions.some((fn) => fn.name?.includes("%Symbol%"))).toBe(false);
    const exports = instantiate(mod);
    (exports.__module_init as () => void)();
    const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
    // Every `new` tests the layout once; only the callee that is not a source closure (`H`) reads BigInt to compare.
    expect(count("has-source-closure-layout")).toBe(NEWS + 1);
    expect(count("%BigInt%:getter")).toBeLessThanOrEqual(2);
    expect(count("builtins:match")).toBeLessThan(NEWS);
  },
  SLOW,
);

/** On a diagnostic module expose both ends of the table and manufacture impostors by
 * copying the first function's fields. Normal JavaScript cannot forge this layout. */
function exposeIndexedCandidates(mod: WasmModule) {
  const template = mod.functions.find((fn) => fn.name.endsWith("%BigInt%:getter"))!;
  function expose(name: string, body: Instr[]) {
    const pos = mod.functions.push({ ...template, name, body }) - 1;
    mod.exports.push({ name, desc: { kind: "func", index: importCount(mod, "func") + pos } });
  }
  const slots = mod.globals.flatMap(({ name, type }, i) =>
    /builtins:(function-prototype$|throw-type-error$|%)/.test(name) && type.kind === "ref_null"
      ? [{ index: i + importCount(mod, "global"), typeIdx: type.typeIdx }]
      : [],
  );
  expect(slots.length).toBeGreaterThan(64);
  const { index, typeIdx } = slots[0]!;
  const shape = mod.types[typeIdx]!;
  if (shape.kind !== "struct") throw new Error("expected a built-in function");
  for (const [name, id] of [
    ["clone", 0],
    ["negative", -1],
    ["pastEnd", slots.length],
  ] as const) {
    const fields = shape.fields.flatMap((_, fieldIdx): Instr[] =>
      fieldIdx === BFN_ID_FIELD_IDX
        ? [{ op: "i32.const", value: id }]
        : [
            { op: "global.get", index },
            { op: "struct.get", typeIdx, fieldIdx },
          ],
    );
    expose(name, [...fields, { op: "struct.new", typeIdx }]);
  }
  for (const [name, slot] of [
    ["first", slots[0]!],
    ["last", slots.at(-1)!],
  ] as const)
    expose(name, [{ op: "global.get", index: slot.index }]);
  return slots.length;
}

it.each([
  { indexed: false, source: counted },
  {
    indexed: true,
    source:
      counted +
      "\nglobalThis.exposed = [Object, Object.keys, Array, Array.from, Map, Set, WeakMap, Symbol, Number, Math.abs];",
  },
])(
  "rejects a matching builtin from another instance with an indexed catalog $indexed",
  async ({ indexed, source: program }) => {
    const mod = await emitted(program);
    expect(mod.globals.some((g) => g.name.endsWith("builtins:ordinals"))).toBe(indexed);
    for (const [name, suffix] of Object.entries({
      builtin: "%BigInt%:getter",
      match: "builtins:match",
      source: "has-source-closure-layout",
      bag: "builtins:bag",
    })) {
      const position = mod.functions.findIndex((fn) => fn.name.endsWith(suffix));
      expect(position, suffix).toBeGreaterThanOrEqual(0);
      mod.exports.push({ name, desc: { kind: "func", index: importCount(mod, "func") + position } });
    }
    const length = indexed ? exposeIndexedCandidates(mod) : 0;
    const local = instantiate(mod);
    const foreign = instantiate(mod);
    const own = (local.builtin as () => unknown)();
    const other = (foreign.builtin as () => unknown)();
    const source = local.source as (v: unknown) => number;
    const bag = local.bag as (v: unknown) => unknown;
    const match = local.match as (v: unknown) => number;
    expect(match(own)).toBeGreaterThan(0);
    expect(match(other)).toBe(0);
    if (indexed) {
      const read = (name: string) => match((local[name] as () => unknown)());
      expect(read("first")).toBe(1);
      expect(read("last")).toBe(length);
      for (const name of ["clone", "negative", "pastEnd"]) expect(read(name)).toBe(0);
    }
    expect(source(own)).toBe(0);
    expect(source(other)).toBe(0);
    expect(bag(own)).not.toBeNull();
    expect(() => bag(other)).toThrow(WebAssembly.Exception);
  },
  SLOW,
);

const neither = `function F(a) { this.a = a; }
function make(C) { return new C(1); }
var sum = 0;
for (var i = 0; i < 3; i++) sum += make(F).a;
var arrow = "none";
try { make(() => 1); } catch (e) { arrow = e instanceof TypeError ? "TE" : "other"; }
if (sum !== 3 || arrow !== "TE") throw 1;`;

it(
  "without BigInt, Symbol, bind or Reflect.construct a program gets no layout test",
  async () => {
    const mod = await emitted(neither);
    // The conversion of a function to a primitive value, which the sum asks for, takes one of its own.
    const readers = callersOf(mod, "has-source-closure-layout").flatMap((name) => {
      if (!name.startsWith("__shared_arm_")) return [name];
      const parents = callersOf(mod, name);
      expect(parents.length).toBeGreaterThan(0);
      return parents;
    });
    expect(readers.filter((name) => !name.startsWith("__to_primitive"))).toEqual([]);
    expect(() => (instantiate(mod).__module_init as () => void)()).not.toThrow();
  },
  SLOW,
);
