// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { booleanTests } from "../src/backend/wasmgc/program/branch-truth.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

afterEach(() => vi.restoreAllMocks());

const source = `
var seen, saved, reads = 0, count = 0, out = [];
function check(x, y) {
  var z = x && x.flag;
  if (z) { seen = z; count++; }
  else saved = z;
  var a = y || x;
  if (a) out.push(a);
  return a;
}
var a = { flag: "yes" }, b = { flag: "" };
var c = { get flag() { reads++; return { v: 7 }; } };
var checkers = [check];
checkers[0](a, 0);
checkers[0](b, "hello");
checkers[0](-0, false);
checkers[0](c, true);
if (reads !== 1 || count !== 2 || out.length !== 3 || out[0] !== a || out[1] !== "hello" ||
    out[2] !== true || 1 / saved !== -Infinity || seen.v !== 7) throw 1;
`;

it.each(["linear", "wasmgc"] as const)(
  "returns the operand and skips its second truth test (%s)",
  async (backend) => {
    const emission = vi.spyOn(emitter, "emitBinary");
    const result = await compileAfterRpc(source, { ...runnerOptions(), ...laneOptions(backend) });
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    (instance.exports.__module_init as () => void)();

    const mod = structuredClone(lastEmitted(emission)!);
    const check = mod.functions.find((fn) => fn.name === "__is_truthy")!;
    check.body.unshift(...counter(mod, "truthChecks"));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (exports.__module_init as () => void)();
    // Four calls with four tests each. One && and two || evaluations short-circuit.
    expect((exports.truthChecks as WebAssembly.Global).value).toBe(13);
  },
  120000,
);

// Structural counterexamples the front end may simplify away.
const read: NeutralInstr = { op: "local.get", index: 0 };
const test: NeutralInstr = { op: "call", funcIdx: 1, truthProfile: { unitId: "first", value: 0 } };
const second: NeutralInstr = { op: "call", funcIdx: 1, truthProfile: { unitId: "second", value: 1 } };

function rules() {
  const mod = neutralModule();
  for (const name of ["box", "truth", "other"])
    mod.functions.push({ name, typeIdx: 0, exported: false, locals: [], body: [] });
  mod.funcOrdinalToPosition.push(1, 0);
  return booleanTests(mod, { box: 0, check: 1 });
}

function project(left: NeutralInstr[], right: NeutralInstr[], before: NeutralInstr[] = [read, test]) {
  const result = rules();
  const branch: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: { kind: "anyref" } },
    then: left,
    else: right,
  };
  const ops: NeutralInstr[] = [...before, branch, { op: "local.set", index: 2 }, { op: "local.get", index: 2 }];
  const original = structuredClone(ops);
  const changed = result.fuse(second, ops);
  expect([...before, branch]).toEqual(original.slice(0, -2));
  if (!changed) expect(ops).toEqual(original);
  else {
    expect(ops.slice(0, -1)).toEqual(original.slice(0, -3));
    const rewritten = ops.at(-1);
    if (rewritten?.op !== "if") throw new Error("Missing truth branch");
    const short = left[0] === read ? rewritten.then : rewritten.else;
    const long = left[0] === read ? rewritten.else : rewritten.then;
    expect(short?.at(-1)).toEqual({ op: "i32.const", value: left[0] === read ? 1 : 0 });
    expect(long?.at(-1)).toBe(second);
  }
  return changed;
}

it("keeps a shared value arm intact and gives each use its own store and profile", () => {
  const branch: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: { kind: "anyref" } },
    then: [read],
    else: [{ op: "local.get", index: 1 }],
  };
  const consumer = [read, test, branch];
  const original = structuredClone(consumer);
  const rule = rules();
  const variants = [2, 3].map((index) => {
    const ops: NeutralInstr[] = [...consumer, { op: "local.set", index }, { op: "local.get", index }];
    const site: NeutralInstr = { op: "call", funcIdx: 1, truthProfile: { unitId: "shared", value: index } };
    expect(rule.fuse(site, ops)).toBe(true);
    return ops.at(-1);
  });
  expect(consumer).toEqual(original);
  for (const [i, arm] of variants.entries()) {
    const index = i + 2;
    expect(arm).toMatchObject({
      then: [read, { op: "local.set", index }, { op: "i32.const", value: 1 }],
      else: [
        { op: "local.get", index: 1 },
        { op: "local.tee", index },
        { op: "call", funcIdx: 1, truthProfile: { unitId: "shared", value: index } },
      ],
    });
  }
});

it("only reuses the same local at the exact test, with no transfer past the store", () => {
  const other: NeutralInstr = { op: "local.get", index: 1 };
  expect(project([read], [other])).toBe(true);
  expect(project([read], [other], [read, { op: "call", funcIdx: STABLE_FUNC_BASE }])).toBe(true);
  expect(project([other], [read], [read, test, { op: "local.set", index: 3 }, { op: "local.get", index: 3 }])).toBe(
    true,
  );
  expect(project([other], [other])).toBe(false);
  // A literal comparison can emit a helper beyond the original module's table.
  expect(project([read], [other], [read, { op: "call", funcIdx: 3 }])).toBe(false);
  expect(project([other, { op: "local.set", index: 0 }, read], [other])).toBe(false);
  expect(project([read], [other], [read, { op: "call", funcIdx: 2 }])).toBe(false);
  expect(project([read], [other], [read, test, { op: "local.set", index: 3 }, { op: "local.get", index: 4 }])).toBe(
    false,
  );
  expect(project([read], [other, { op: "br", depth: 0 }])).toBe(false);
  expect(project([read], [other, { op: "block", blockType: { kind: "empty" }, body: [{ op: "br", depth: 1 }] }])).toBe(
    false,
  );
});

it.each(["linear", "wasmgc"] as const)(
  "preserves a getter mutation and leaves the destination alone on throw (%s)",
  async (backend) => {
    const body = `
    var count=0, x, selected="initial", token={}, out="";
    function take() {
      var z=selected;
      try {
        z = x && x.value;
        if (z) out += "truthy";
        else out += "falsy";
      } catch (e) { out += (e===token); }
      out += ":" + z + ":" + count + ":" + (x===null) + ";";
    }
    x={get value(){ count++; x=null; throw token; }};
    take();
    x={get value(){ count++; x=null; return ""; }};
    take();
  `;
    await agreesWithNode(body, false, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
  },
  120000,
);
