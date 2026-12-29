// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { specializeBoundFourCopies } from "../src/backend/wasmgc/program/bound-four-copies.js";
import {
  descriptorStoreKey,
  descriptorStoreKeyAt,
  literalKeyAt,
  literalKeyRows,
} from "../src/backend/wasmgc/program/literal-property-key.js";
import { moduleObjects } from "../src/backend/wasmgc/program/module-object-fields.js";
import { lowerReceiverFieldStorage } from "../src/backend/wasmgc/program/receiver-field-storage.js";
import { packModule } from "../src/wasm/physical/packed-code.js";
import { rowsOf, seek, siteAt } from "../src/wasm/physical/code-columns.js";
import { receiverHelperSites } from "../src/backend/wasmgc/program/receiver-helper-sites.js";
import { helperLayout } from "../src/backend/wasmgc/program/receiver-helper-lookup.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { planReceiverWrites, type ReceiverOwnSetter } from "../src/backend/wasmgc/program/receiver-writes.js";
import {
  ifEmpty,
  localTee as tee,
  localGet as get,
  localSet as set,
} from "../src/runtime/wasmgc/values/emit-idioms.js";
import { buildPop } from "../src/runtime/wasmgc/values/one-step-access-bodies.js";
import { buildDenseArrayAppend, denseArrayFieldIndex } from "../src/runtime/wasmgc/values/dense-array-bodies.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { buildNativeWtf16LiteralInitializer } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { rewriteChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule, withNewBodies } from "./helpers/neutral-programs.js";

const any = { kind: "anyref" } as const;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const slots: NativeReceiverSlots = {
  receiver: 0,
  state: 0,
  initialize: 0,
  createWithPrototype: 0,
  insert: 0,
  grow: 0,
  initializers: [],
  findOwn: 0,
  object: 4,
  propMap: 2,
  propEntry: 3,
  hashedString: 5,
  records: {
    ownElements: {},
    create: 0,
    fresh: 0,
    initFunctions: [0],
    prototypeKey: 0,
    set: 1,
    undefinedGlobal: 0,
    copyFour: 1,
  },
};
function fixture() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "func", params: [], results: [any] },
    { kind: "func", params: [any, any, any, any], results: [{ kind: "i32" }] },
    { kind: "array", name: "entries", mutable: true, element: { kind: "ref_null", typeIdx: slots.propEntry } },
  );
  for (const name of ["a", "b", "a", "", "b", "\ud800x", "a", "end", "length"])
    mod.globals.push({
      name: "ignored",
      type: any,
      mutable: false,
      init: buildNativeWtf16LiteralInitializer(
        {
          nativeStrDataTypeIdx: 6,
          hashedStrTypeIdx: slots.hashedString,
          anyStrTypeIdx: 7,
          nativeStrTypeIdx: 8,
          consStrTypeIdx: 9,
          utf8StrDataTypeIdx: 10,
          utf8StrTypeIdx: 11,
        },
        name,
      ),
    });
  const sentinel =
    mod.globals.push({ name: "seed", type: { kind: "ref", typeIdx: slots.propEntry }, mutable: false, init: [] }) - 1;
  for (const typeIdx of [0, 1, 0])
    mod.functions.push({ name: "ignored", typeIdx, locals: [], body: [], exported: false });
  return { mod, sentinel, tail: helperLayout(0), caller: mod.functions[2]! };
}
it("requires a dominating literal assignment even for a single write to a packed local", () => {
  function resolve(body: NeutralInstr[]) {
    const { mod, caller } = fixture();
    caller.body = body;
    const packed = packModule(mod, false, "neutral");
    const fn = packed.functions[2]!;
    const { code } = packed;
    for (const list of code.innerFirst(fn.list))
      for (let row = code.start(list); row < code.end(list); row++)
        if (code.is(row, "local.get", 2)) return literalKeyRows(packed, slots.hashedString)(fn)(row);
    throw new Error("Missing test read");
  }
  expect(resolve([global(3), set(2), get(0), ifEmpty([get(2), global(4), set(2)])])).toBe(3);
  expect(resolve([get(0), ifEmpty([global(3), set(2)]), get(2)])).toBeUndefined();
  expect(resolve([get(2), global(3), set(2)])).toBeUndefined();
  const before = [global(3), set(2), get(0)];
  expect(resolve([...before, ifEmpty([global(4), set(1)]), get(2)])).toBe(3);
  expect(resolve([...before, ifEmpty([global(4), set(2)]), get(2)])).toBeUndefined();
  const changed: NeutralInstr[] = [get(1), ifEmpty([global(4), tee(2), { op: "drop" }])];
  expect(resolve([...before, ifEmpty([], changed), get(2)])).toBeUndefined();
  const read = [get(2)];
  expect(resolve([...before, ifEmpty(read), global(4), set(2), get(1), ifEmpty(read)])).toBeUndefined();
  const blockType = { kind: "empty" } as const;
  expect(resolve([global(3), set(2), { op: "loop", blockType, body: read }])).toBeUndefined();
  expect(resolve([global(3), set(2), { op: "try_table", blockType, body: read, catches: [] }])).toBeUndefined();
  const arm = () => Array.from({ length: 46 }, () => ({ op: "nop" }) as const);
  // Four outer rows plus both arms fit exactly. One more instruction exhausts the search.
  expect(resolve([...before, ifEmpty(arm(), arm()), get(2)])).toBe(3);
  expect(resolve([...before, ifEmpty(arm(), [...arm(), { op: "nop" }]), get(2)])).toBeUndefined();
});
function stores(body: NeutralInstr[]) {
  const found: NeutralInstr[] = [];
  walkInstructionDag(body, (op) => {
    if (op.op === "record.set" && op.type === slots.propEntry) found.push(op);
  });
  return found;
}
it("keeps the actual destinations of interleaved copies through field lowering, including aliases and uncached keys", () => {
  const { mod, sentinel, tail, caller } = fixture();
  const ids = [0, 1, 2, 3, 4, 5, 6, 7];
  for (const id of [1, 2, 3, 4]) tail.reserve(id, false);
  caller.body = [...ids.flatMap((i) => [global(i), set(i + 1)]), get(0), ...ids.map((i) => get(i + 1)), call(1)];
  const lookup = tail.emit(mod, slots, 4, 0);
  const bound = specializeBoundFourCopies(mod, slots, lookup, new Map(), mod.globals.length + 1);
  const lowered = lowerReceiverFieldStorage(bound, slots.propMap, sentinel, tail.size());
  expect(lowered.types[slots.propMap]?.kind).toBe("struct");
  const writes = stores(lowered.functions.at(bound.functions.length - 1)!.body);
  const keys = () => writes.map((op) => descriptorStoreKey(lowered, op, slots));
  expect(keys()).toEqual(["b", "", "\ud800x", "end"]);
  const first = writes[0]!;
  expect(first).toEqual({ op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value });
  expect(descriptorStoreKey(lowered, { ...first }, slots)).toBeUndefined();
  expect(descriptorStoreKey(lowered, first, { ...slots, propEntry: 6 })).toBeUndefined();
  expect(descriptorStoreKey(lowered, first, { ...slots, hashedString: 6 })).toBeUndefined();
  if (first.op !== "record.set") throw Error("missing assignment");
  first.field = PROP_ENTRY_FIELD.flags;
  expect(keys()[0]).toBeUndefined();
  lowered.globals[3]!.mutable = true;
  lowered.globals[5] = lowered.globals[1]!;
  lowered.globals[7]!.init[2] = { op: "i32.const", value: 120 };
  expect(keys()).toEqual([undefined, undefined, undefined, undefined]);
});
it.each([false, true])(
  "proves only a unique specialized setter and leaves the shared refill unknown (collision %s)",
  (collision) => {
    const { mod, sentinel, tail, caller } = fixture();
    caller.body = [
      call(0),
      set(0),
      ...[0, 1, 0, 1].flatMap((k) => [get(0), global(k), get(1), get(0), call(1), { op: "drop" } as const]),
    ];
    const writes = planReceiverWrites(
      mod,
      slots,
      new Map([
        [0, 0],
        [1, 1],
      ]),
      (k) => tail.reserve(collision ? 0 : k, false),
    )!;
    const lookup = tail.emit(mod, slots, 4, 0);
    let setter: ReceiverOwnSetter | undefined;
    const bound = writes(mod, lookup, rewriteChildren, (s) => {
      setter = s;
    });
    expect(setter).toBeDefined();
    const lowered = lowerReceiverFieldStorage(bound, slots.propMap, sentinel, tail.size(), setter);
    const keys = lowered.functions.flatMap((fn) => stores(fn.body).map((op) => descriptorStoreKey(lowered, op, slots)));
    expect(keys).toEqual(collision ? [undefined, undefined] : [undefined, "a", "b"]);
  },
);

function scanner() {
  const { mod, caller } = fixture();
  const helper = mod.functions[1]!;
  const cell = { kind: "ref_null", typeIdx: slots.propEntry } as const;
  mod.types[0] = { kind: "func", params: [{ kind: "ref", typeIdx: slots.object }, any], results: [cell] };
  helper.locals = [
    { name: "", type: { kind: "ref_null", typeIdx: slots.object } },
    { name: "", type: cell },
    { name: "", type: { kind: "i32" } },
    { name: "", type: cell },
  ];
  const own = (parameter: number): NeutralInstr[] => [get(4), { op: "object.non_null" }, get(parameter), call(0)];
  const shared: NeutralInstr = { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value };
  const inc: NeutralInstr[] = [
    get(5),
    get(6),
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "integer.box" },
    shared,
  ];
  const flag: NeutralInstr[] = [get(7), global(4), shared];
  helper.body = [...own(1), tee(5), { op: "drop" }, ...own(2), set(7), get(6), ifEmpty(inc, flag), get(6)];
  const invoke = (arg: NeutralInstr): NeutralInstr[] => [get(0), arg, global(1), get(0), call(1), { op: "drop" }];
  caller.body = invoke(global(0));
  const read = () => {
    const plan = receiverHelperSites(
      withNewBodies(mod),
      { ...slots, cursor: { functions: [1], sameValue: 0, firstSlot: 0, initFunctions: [] } },
      new Map([[1, 0]]),
    ).get(1);
    return [inc, flag].map((ops) => plan?.storeKey?.(ops, ops.length - 1));
  };
  return { read, mod, helper, caller, invoke, own, inc };
}
it("binds scanner assignments to the actual operands in each arm, including unreserved literals", () => {
  const { read, helper, own, inc } = scanner();
  helper.body.unshift(get(6), ifEmpty([...own(1), set(5)]));
  expect(read()).toEqual([0, 1]);
  inc.splice(2, 2);
  expect(read()).toEqual([0, 1]);
  inc.splice(1, 2, call(0));
  expect(read()).toEqual([undefined, 1]);
});
it("requires every definition and every private invocation to prove the same key", () => {
  const { read, helper, own, caller, invoke, mod } = scanner();
  helper.body.unshift(get(6), ifEmpty([...own(2), set(5)]));
  expect(read()).toEqual([undefined, 1]);
  helper.body.splice(0, 2);
  helper.body.unshift(get(0), set(1));
  expect(read()).toEqual([undefined, 1]);
  helper.body.splice(0, 2);
  caller.body.push(...invoke(global(1)));
  expect(read()).toEqual([undefined, 1]);
  caller.body = [global(0), set(2), ...invoke(get(2))];
  expect(read()).toEqual([undefined, 1]);
  caller.body = invoke(global(0));
  mod.globals[0]!.mutable = true;
  expect(read()).toEqual([undefined, 1]);
  mod.globals[0]!.mutable = false;
  expect(read()).toEqual([0, 1]);
  caller.body.push({ op: "function.value", function: 1 }, { op: "drop" });
  expect(read()).toEqual([undefined, undefined]);
});

it("takes the latest dominating lookup when one scratch cell has held two different entries", () => {
  const { read, own, inc, mod } = scanner();
  const atStore = inc.length;
  const beforeStore = (...ops: NeutralInstr[]) => inc.splice(-atStore, 0, ...ops);
  beforeStore(...own(2), tee(5), { op: "object.is_null" }, { op: "br_if", depth: 0 });
  expect(read()).toEqual([1, 1]);
  // The conditionally replaced cell no longer has one known key.
  beforeStore(get(6), ifEmpty([...own(1), set(5)]));
  expect(read()).toEqual([undefined, 1]);
  beforeStore(...own(2), set(5));
  expect(read()).toEqual([1, 1]);
  beforeStore(get(7), set(5));
  expect(read()).toEqual([undefined, 1]);
  beforeStore(...own(2), set(5));
  mod.exports.push({ name: "escape", desc: { kind: "func", index: 1 } });
  expect(read()).toEqual([undefined, undefined]);
});

it("removes array length barriers only when every projected name is different", () => {
  const { mod, sentinel } = fixture();
  const dense = { arrayTypeIdx: 11, entryTypeIdx: slots.propEntry, elementsTypeIdx: 12, firstSlot: 6 };
  const arrays = { type: dense.arrayTypeIdx, lengthEntry: denseArrayFieldIndex(dense, "lengthEntry") };
  const guard = (key: number) =>
    moduleObjects(
      mod,
      {
        object: slots.object,
        propEntry: slots.propEntry,
        propMap: slots.propMap,
        hashedString: slots.hashedString,
        fields: [{ key, comparisons: new Map() }],
        arrays,
        vector: 0,
        length: 1,
        binder: 0,
        sentinel,
      },
      mod.types.length,
      true,
    );
  const disjoint = guard(0);
  const alias = guard(8);
  expect(disjoint.active && alias.active).toBe(true);
  for (const body of [buildPop(dense), buildDenseArrayAppend(dense)]) {
    let checked = 0;
    for (const row of rowsOf(body.body, seek(["record.set"]))) {
      const { ops, i, op } = siteAt(row);
      if (op.op !== "record.set" || op.type !== slots.propEntry || op.field !== PROP_ENTRY_FIELD.value) continue;
      ++checked;
      expect(descriptorStoreKeyAt(mod, ops, i, { ...slots, arrays })).toBe("length");
      expect(disjoint.barrier(ops, i)).toBeUndefined();
      expect(alias.barrier(ops, i)?.op).toBe("call");
      // Sharing the store alone never transfers the proof.
      const bad: NeutralInstr[] = [
        get(0),
        { op: "record.get", type: arrays.type, field: arrays.lengthEntry + 1 },
        get(1),
        { op: "integer.box" },
        op,
      ];
      expect(disjoint.barrier(bad, 4)?.op).toBe("call");
      bad[1] = { op: "record.get", type: arrays.type + 1, field: arrays.lengthEntry };
      expect(disjoint.barrier(bad, 4)?.op).toBe("call");
      bad[1] = { op: "record.get", type: arrays.type, field: arrays.lengthEntry };
      expect(disjoint.barrier(bad, 4)).toBeUndefined();
      expect(disjoint.barrier([get(7), get(1), { op: "integer.box" }, op], 3)?.op).toBe("call");
      bad[2] = call(0);
      expect(disjoint.barrier(bad, 4)?.op).toBe("call");
    }
    expect(checked).toBe(1);
  }
});

it("takes a saved literal key into a nested read only when the assignment dominates it", () => {
  function check(sequence: (read: NeutralInstr[]) => NeutralInstr[]) {
    const { caller } = fixture();
    const read = [get(0), get(2)];
    caller.body = sequence(read);
    return literalKeyAt(caller)(read, 1);
  }
  expect(check((read) => [global(3), set(2), get(0), ifEmpty([get(1), ifEmpty(read)])])).toEqual(global(3));
  expect(check((read) => [global(3), tee(2), ifEmpty(read)])).toEqual(global(3));
  expect(check((read) => [get(1), ifEmpty(read), global(3), set(2)])).toBeUndefined();
  expect(check((read) => [get(1), ifEmpty([global(3), set(2)]), get(1), ifEmpty(read)])).toBeUndefined();
  expect(check((read) => [get(1), ifEmpty(read), global(3), set(2), get(1), ifEmpty(read)])).toBeUndefined();
  expect(check((read) => [global(3), set(2), get(1), ifEmpty([global(5), tee(2), ifEmpty(read)])])).toBeUndefined();
});
