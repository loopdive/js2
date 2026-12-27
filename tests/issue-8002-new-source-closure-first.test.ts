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
import type { WasmModule } from "../src/ir/types.js";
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
    const entries = (suffix: string) => {
      const fns = mod.functions.filter((fn) => fn.name?.endsWith(suffix));
      expect(fns.map((fn) => fn.name)).toHaveLength(1);
      fns[0]!.body.unshift(...counter(mod, suffix));
    };
    entries("has-source-closure-layout");
    entries("%BigInt%:getter");
    expect(mod.functions.some((fn) => fn.name?.includes("%Symbol%"))).toBe(false);
    const exports = instantiate(mod);
    (exports.__module_init as () => void)();
    const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
    // Every `new` tests the layout once; only the callee that is not a source closure (`H`) reads BigInt to compare.
    expect(count("has-source-closure-layout")).toBe(NEWS + 1);
    expect(count("%BigInt%:getter")).toBeLessThanOrEqual(2);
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
    expect(mod.functions.some((fn) => fn.name?.endsWith("has-source-closure-layout"))).toBe(false);
    expect(() => (instantiate(mod).__module_init as () => void)()).not.toThrow();
  },
  SLOW,
);
