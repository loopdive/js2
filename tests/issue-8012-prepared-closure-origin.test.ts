// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import * as sites from "../src/backend/wasmgc/program/compact-record-sites.js";
import * as hints from "../src/ir/analysis/prototype-method-targets.js";
import * as projection from "../src/ir/program/function-value-projection.js";
import { ts } from "../src/ts-api.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

// Mixed reads, the wrapper and the grouped writes enable the compact record planner.
const source = `
  "use strict";
  ${ORDINARY_INSTANCES}
  var item;
  var Entry = function Entry(n) { this.label = "new"; this.amount = n; this.done = false; };
  function createEntry(n) { return new Entry(n); }
  function reset(o) { o.reset(8); }
  function read(o) { return o.amount; }
  Number.prototype.amount = 1; String.prototype.amount = 2; Boolean.prototype.amount = 3;
  if (read(1) !== 1 || read("a") !== 2 || read(true) !== 3) throw 1;
  function initialize(o) { o.a = 1; o.b = 2; o.c = 3; }
  item = createEntry(7);
  initialize(item);
  item.reset = Entry;
  reset(item);
  if (read(item) !== 8 || read(new String("probe")) !== 2) throw 1;
`;

function checkRegistration([mod, slots, records, getter, fused, , creator, children]: Parameters<
  typeof sites.specializeRecordAllocations
>) {
  const init = mod.functions.find((fn) => fn.name === "<module-init>")!;
  const ops = init.body;
  const i = ops.findIndex(
    (op) => op.op === "call" && records.initFunctions.includes(physicalFunctionIndex(mod, op.funcIdx)),
  );
  const call = ops[i],
    read = ops[i + 1],
    store = ops[i + 2];
  if (call?.op !== "call" || read?.op !== "local.get" || store?.op !== "global.set")
    throw new Error("Missing closure registration");
  const save = ops.findIndex((op) => op.op === "local.tee" && op.index === read.index);
  const allocation = ops[save - 1];
  if (allocation?.op !== "record.new" || !allocation.sourceClosure) throw new Error("Missing closure origin");
  const other = ops.find((op) => op.op === "global.set" && op.index !== store.index)!;
  // Replay only the planner on copies of the registration, leaving the compiled module intact.
  // A module without receiver layouts gives a record to any constructor, known or not (#8857). Only the others need the
  // origin, so replay the planner for one of those.
  function replay(at: number, remove: number, ...replacement: NeutralInstr[]) {
    const body = ops.slice();
    body.splice(at, remove, ...replacement);
    const functions = mod.functions.map((fn) => (fn === init ? { ...fn, body } : fn));
    return sites.specializeRecordAllocations(
      { ...mod, functions },
      { ...slots, recordsOnly: false },
      records,
      getter,
      fused,
      functions.slice(),
      creator,
      children,
    );
  }
  expect(replay(save - 1, 1, { op: "record.new", type: allocation.type }), "unknown origin").toBeUndefined();
  expect(replay(save, 1), "undefined local").toBeUndefined();
  expect(replay(i + 3, 0, read, { op: "local.set", index: read.index }), "ambiguous local").toBeUndefined();
  expect(
    replay(i, 1, { op: "function.value", function: call.funcIdx }),
    "reference without initialization",
  ).toBeUndefined();
  expect(replay(i + 3, 0, read, store), "second binding write").toBeUndefined();
  expect(
    replay(i + 3, 0, read, other)?.layouts.map((keys) => keys.length),
    "unrelated binding write",
  ).toEqual([3]);
}

it.each(["untagged", "method", "constructor"])(
  "tracks the stored closure through physical allocation (%s)",
  async (origin) => {
    // A direct new Entry supplies its own candidate. Exercise both independent ways the
    // backend can tag this allocation, and the control without a tag or a candidate.
    const constructorHint =
      origin === "untagged" ? vi.spyOn(projection, "sourceEntryCandidate").mockReturnValue(undefined) : undefined;
    const hint = vi.spyOn(hints, "prototypeMethodCandidate").mockImplementation((node) => {
      if (
        origin === "method" &&
        ((ts.isFunctionExpression(node) && node.name?.text === "Entry") ||
          (ts.isPropertyAccessExpression(node) && node.name.text === "reset"))
      )
        return "entry";
    });
    const spy = vi.spyOn(sites, "specializeRecordAllocations");
    try {
      expect(await runPrepared(source, runnerOptions())).toBe("returned");
      const plan = spy.mock.calls.at(-1);
      if (!plan) throw new Error("Missing compact record planning");
      expect(plan[0].functions.some((fn) => fn.name.startsWith("__guarded_method_"))).toBe(origin !== "untagged");
      const layouts = spy.mock.results.at(-1)?.value?.layouts.map((keys) => keys.length);
      // (#8585) `new` without a candidate is the shared function's, which constructs any callee. (#9025) Its calls name
      // the constructor.
      expect(layouts).toEqual([3]);
      if (origin !== "untagged") checkRegistration(plan);
    } finally {
      spy.mockRestore();
      hint.mockRestore();
      constructorHint?.mockRestore();
    }
  },
  60_000,
);
