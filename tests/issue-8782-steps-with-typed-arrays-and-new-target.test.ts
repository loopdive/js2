// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8782 — a TypedArray or `new.target` anywhere in a program does not switch off the last steps of the backend: the
// property steps behind `fusePropertyReads`, and `liftInvocationContext`. Both give up quietly for a user when they do
// not recognize a runtime function, so these tests look at the steps' results, not only at the program's answer.
import { runInNewContext } from "node:vm";
import { beforeEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const applied = vi.hoisted(() => ({ reads: 0, context: 0 }));
vi.mock("../src/backend/wasmgc/program/fused-property-read.js", async (original) => {
  const actual = await original<typeof import("../src/backend/wasmgc/program/fused-property-read.js")>();
  const fusePropertyReads: typeof actual.fusePropertyReads = (...args) => {
    const result = actual.fusePropertyReads(...args);
    if (result.functions.some(({ name }) => name === "__get_with_property_read_base")) applied.reads++;
    return result;
  };
  return { ...actual, fusePropertyReads };
});
vi.mock("../src/backend/wasmgc/program/invocation-context.js", async (original) => {
  const actual = await original<typeof import("../src/backend/wasmgc/program/invocation-context.js")>();
  const liftInvocationContext: typeof actual.liftInvocationContext = (mod) => {
    const result = actual.liftInvocationContext(mod);
    if (result !== mod) applied.context++;
    return result;
  };
  return { ...actual, liftInvocationContext };
});
beforeEach(() => Object.assign(applied, { reads: 0, context: 0 }));

const SLOW = 300_000;
/** The program answers as in Node, compiled as for a user, and both steps changed its two compiles (the second asserts a wrong answer). */
const agreesWithSteps = async (source: string, node = freshRealmOut) => {
  await agreesWithNode(source, true, runnerOptions(), node);
  expect(applied).toEqual({ reads: 2, context: 2 });
};

// Reads whose base may be undefined, and calls through a value.
const READS = `function read(p, k) { return p[k]; }
function name(p) { return p.name; }
var o = { name: "o", n: 2, twice: function () { return this.n * 2; } }; var list = [o, { name: "q", n: 3, twice: o.twice }];
var out = ""; for (var i = 0; i < 4; i++) out += read(list[i % 2], "n") + name(list[i % 2]) + list[i % 2].twice();
try { name(undefined); } catch (e) { out += e instanceof TypeError; }`;

it.each([
  ["neither", ""],
  ["a TypedArray", "var bytes = new Uint8Array(2); bytes[1] = 7;"],
  ["new.target", "function T() { this.t = new.target === T; } var made = new T();"],
  ["both", "var bytes = new Uint8Array(2); function T() { this.t = new.target === T; } var made = new T();"],
])("a program with %s has both steps", (_name, first) => agreesWithSteps(first + "\n" + READS), SLOW);

it(
  "an element key of a TypedArray is answered from its elements, never from storage or a parent",
  () =>
    agreesWithSteps(`${READS}
Uint8Array.prototype["5"] = "parent"; Uint8Array.prototype["-0"] = "parent"; Uint8Array.prototype["1.5"] = "parent";
Uint8Array.prototype.tag = "inherited";
var t = new Uint8Array([4, 6]); t.own = "own"; var key = ["0", "1", "5", "-0", "1.5", "own", "tag", "length", "none"];
for (var i = 0; i < key.length; i++) out += "|" + String(read(t, key[i]));
var direct = String(t[0]) + t[5] + t["-0"] + t.own + t.tag + t.length + name({ name: t[1] });
out += "|" + direct;`),
  SLOW,
);

// The Test262 host's private entry (`dynamic-buffer.ts`), which node does not have.
const detach = (buffer: ArrayBuffer) => void structuredClone(buffer, { transfer: [buffer] });
it(
  "an element of a detached buffer reads undefined",
  () =>
    agreesWithSteps(
      `${READS}
var b = new ArrayBuffer(4); var t = new Uint8Array(b); t[3] = 9; out += "|" + read(t, "3") + t[3];
__js2wasm_detach_array_buffer(b); out += "|" + read(t, "3") + t[3] + t.length;`,
      (body) => String(runInNewContext(`${body}\n;out;`, { __js2wasm_detach_array_buffer: detach })),
    ),
  SLOW,
);

it(
  "a TypedArray as prototype still stops at the named abort, before any read",
  async () => {
    await abortsAtRunTime(
      `${READS}\nvar child = Object.create(new Uint8Array([4])); read(child, "0");`,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "new.target and calls after a throw between new and the callee answer as in Node",
  () =>
    agreesWithSteps(`${READS}
function T() { return typeof new.target; } function F(f) { if (new.target === undefined) return "called"; f(); }
function boom() { throw new RangeError("x"); }
var make = [T, F]; try { new make[1](boom); } catch (e) { out += e instanceof RangeError; }
out += make[0]() + make[1](boom); try { new make[1](null); } catch (e) { out += e instanceof TypeError; }
out += make[1]() + (typeof new make[0]());`),
  SLOW,
);
