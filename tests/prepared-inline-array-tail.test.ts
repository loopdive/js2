// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { inlineArrayTail } from "../src/backend/wasmgc/program/inline-array-tail.js";
import { helperLayout } from "../src/backend/wasmgc/program/receiver-helper-lookup.js";
import type { NativeReceiverSlots } from "../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/ir/types.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const i32 = { kind: "i32" } as const;
const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
const ref = (typeIdx: number) => ({ kind: "ref", typeIdx }) as const;
const field = (type: ValType) => ({ name: "test", type, mutable: false });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const g = (index: number): PlainInstr => ({ op: "global.get", index });
const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const opI31: NeutralInstr = { op: "integer.box" };
const carrier = (value: number): NeutralInstr[] => [n(value), opI31];
const is = (mode: number): NeutralInstr[] => [get(0), n(mode), { op: "i32.eq" }];
const branch = (type: ValType, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type },
  then,
  else: otherwise,
});

it.each([false, true])(
  "returns a proved own small tail and evaluates the original call once on every miss (projected %s)",
  (projected) => {
    const [keyType, entry, map, object, receiver, tagged, indices, fallbackType, methodType, runType] = [
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ] as const;
    const [state, methodCount, fallbackCount, stackKey, lengthKey, itemKey, lastSmallKey, pool] = [
      0, 1, 2, 3, 4, 5, 6, 7,
    ] as const;
    const [finds, aliasItem] = [8, 9] as const;
    const mod = neutralModule();
    const base = [field(any), field(nullable(map)), field(i32), field(i32), field(i32), field(i32)];
    mod.types.push(
      { kind: "struct", fields: Array.from({ length: 5 }, () => field(i32)) },
      { kind: "struct", fields: [field(eq), field(any), field(i32), field(i32), field(any), field(any)] },
      { kind: "array", element: nullable(entry), mutable: true },
      { kind: "struct", fields: base, final: false, superTypeIdx: -1 },
      { kind: "struct", fields: [...base, field(nullable(map))], final: true, superTypeIdx: object },
      { kind: "struct", fields: [field(i32)] },
      { kind: "array", element: ref(keyType), mutable: false },
      { kind: "func", params: [any, any, nullable(map)], results: [any] },
      { kind: "func", params: [i32], results: [any] },
      { kind: "func", params: [i32], results: [i32] },
      { kind: "func", params: [nullable(object), any], results: [nullable(entry)] },
    );
    for (const [index, value] of [BUILTIN_REALM_INITIALIZED, 0, 0].entries())
      mod.globals.push({ name: "state" + index, type: i32, mutable: index !== 0, init: [n(value)] });
    for (const [index, hint] of [0, 0, 1, 1].entries())
      mod.globals.push({
        name: "key" + index,
        type: ref(keyType),
        mutable: false,
        init: [n(index), n(0), n(0), n(0), n(hint), make(keyType)],
      });
    mod.globals.push({
      name: "indices",
      type: ref(indices),
      mutable: false,
      init: [
        ...Array.from({ length: 16 }, (_, i) => g(i === 15 ? lastSmallKey : itemKey)),
        { op: "sequence.new_fixed", type: indices, length: 16 },
      ],
    });
    mod.globals.push({ name: "finds", type: i32, mutable: true, init: [n(0)] });
    mod.globals.push({
      name: "sameIndexDifferentCarrier",
      type: ref(keyType),
      mutable: false,
      init: [n(2), n(0), n(0), n(0), n(1), make(keyType)],
    });
    const inc = (index: number): NeutralInstr[] => [g(index), n(1), { op: "i32.add" }, { op: "global.set", index }];
    const descriptor = (key: number, value: NeutralInstr[], bits: NeutralInstr[]): NeutralInstr[] => [
      g(key),
      ...value,
      ...bits,
      n(0),
      nil,
      nil,
      make(entry),
    ];
    const table = (elements: number): NeutralInstr => ({ op: "sequence.new_fixed", type: map, length: elements });
    const noEntry: NeutralInstr = { op: "object.null", type: entry };
    const noMap: NeutralInstr = { op: "object.null", type: map };
    const slots = {
      state,
      object,
      propEntry: entry,
      propMap: map,
      hashedString: keyType,
      findOwn: 2,
    } as NativeReceiverSlots;
    const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
      name,
      typeIdx,
      body,
      locals: [],
      exported: false,
    });
    const arrayEntry = (index: number): NeutralInstr[] => [
      get(0),
      { op: "record.get", type: object, field: 1 },
      n(index),
      { op: "sequence.get", type: map },
    ];
    mod.functions.push(
      fn("fallback", fallbackType, [...inc(fallbackCount), ...carrier(99)]),
      fn("methodLookup", methodType, [...inc(methodCount), ...is(1), branch(i32, [n(8)], [n(4)]), make(tagged)]),
      {
        ...fn("findOwn", 10, [
          ...inc(finds),
          get(1),
          { op: "object.as", type: keyType },
          { op: "record.get", type: keyType, field: 0 },
          n(2),
          { op: "i32.eq" },
          branch(
            nullable(entry),
            [
              ...arrayEntry(1),
              { op: "local.tee", index: 2 },
              { op: "object.is_null" },
              branch(nullable(entry), arrayEntry(2), [get(2)]),
            ],
            arrayEntry(0),
          ),
        ]),
        locals: [{ name: "candidate", type: nullable(entry) }],
      },
    );
    const caches = helperLayout(1);
    const ownSlot = caches.reserve(stackKey, false);
    const nativeLookup = caches.emit(mod, slots, receiver, 6);
    const layout = { receiverType: receiver, receiverField: 6, ownSlot: caches.ownSlot, refillOwn: nativeLookup.known };
    const plan = { targetType: tagged, targetField: 0, tag: 4, key: stackKey, slot: ownSlot };
    const at = {
      receiver: 1,
      method: 2,
      view: 3,
      object: 4,
      map: 5,
      entry: 6,
      value: 7,
      mask: 8,
      index: 9,
      key: 10,
      descriptorFlags: 11,
      proof: 16,
    };
    const missingView =
      mod.globals.push({ name: "missingView", type: ref(map), mutable: false, init: [noEntry, noEntry, table(2)] }) - 1;
    const tail = inlineArrayTail(
      slots,
      layout,
      plan,
      { arrayType: indices, global: pool },
      lengthKey,
      { op: "call", funcIdx: 0 },
      at,
      projected ? missingView : undefined,
    );
    let receiverTests = 0;
    walkInstructionDag(tail, (op) => {
      if (op.op === "object.is" && op.type === receiver) receiverTests++;
    });
    expect(receiverTests).toBe(projected ? 0 : 1);
    const ownerTable = 12,
      savedView = 13,
      savedReceiver = 14,
      answer = 15;
    const sentinel = descriptor(stackKey, [nil], [n(flags.tombstone)]);
    const attempt = (): NeutralInstr[] => [
      get(savedReceiver),
      get(0),
      { op: "call", funcIdx: 1 },
      ...is(13),
      branch(nullable(map), [noMap], [...is(23), branch(nullable(map), [g(missingView)], [get(savedView)])]),
      ...tail,
      { op: "object.as", type: -20 },
      { op: "integer.unbox" },
      set(answer),
    ];
    // Each test constructs the current descriptor table and its bound view.
    const length: NeutralInstr[] = [
      ...is(7),
      branch(i32, [n(16)], [...is(8), branch(i32, [n(17)], [...is(9), branch(i32, [n(0)], [n(1)])])]),
      opI31,
    ];
    const last = descriptor(
      itemKey,
      [...is(6), branch(any, [nil], carrier(5))],
      [...is(4), branch(i32, [n(flags.accessor)], [...is(11), branch(i32, [n(flags.tombstone)], [n(0)])])],
    );
    const alias = descriptor(
      aliasItem,
      [...is(21), branch(any, [nil], carrier(7))],
      [...is(19), branch(i32, [n(flags.accessor)], [...is(20), branch(i32, [n(flags.tombstone)], [n(0)])])],
    );
    const arr: NeutralInstr[] = [
      nil,
      ...descriptor(lengthKey, [...is(10), branch(any, [n(4), make(tagged)], length)], [n(0)]),
      ...is(5),
      ...is(18),
      { op: "i32.or" },
      branch(
        nullable(entry),
        [noEntry],
        [
          ...is(7),
          branch(nullable(entry), descriptor(lastSmallKey, carrier(5), [n(0)]), [
            get(0),
            n(17),
            { op: "i32.ge_u" },
            branch(nullable(entry), alias, last),
          ]),
        ],
      ),
      ...is(18),
      branch(nullable(entry), alias, [noEntry]),
      noEntry,
      table(4),
      n(0),
      n(0),
      ...is(12),
      branch(i32, [n(0)], [...is(22), branch(i32, [n(flags.arrayExotic | flags.sealed)], [n(flags.arrayExotic)])]),
      n(0),
      make(object),
    ];
    const runIndex = mod.functions.length;
    mod.functions.push({
      ...fn("run", runType, [
        ...[methodCount, fallbackCount, finds].flatMap((counter): NeutralInstr[] => [
          n(0),
          { op: "global.set", index: counter },
        ]),
        ...descriptor(stackKey, arr, [...is(3), branch(i32, [n(flags.accessor)], [n(0)])]),
        set(at.entry),
        // Slot zero can hold an inherited Get. Slot one is from an own lookup.
        get(at.entry),
        ...is(2),
        branch(
          nullable(entry),
          [noEntry],
          [...is(14), ...is(15), { op: "i32.or" }, branch(nullable(entry), sentinel, [get(at.entry)])],
        ),
        table(2),
        set(savedView),
        nil,
        ...is(2),
        ...is(15),
        { op: "i32.or" },
        branch(nullable(map), [noEntry, table(1)], [get(at.entry), table(1)]),
        { op: "local.tee", index: ownerTable },
        n(0),
        n(0),
        n(0),
        n(0),
        get(savedView),
        make(receiver),
        set(savedReceiver),
        ...attempt(),
        ...is(16),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            get(ownerTable),
            n(0),
            noEntry,
            { op: "sequence.set", type: map },
            get(savedView),
            n(ownSlot),
            ...sentinel,
            { op: "sequence.set", type: map },
          ],
        },
        get(0),
        n(14),
        { op: "i32.ge_u" },
        get(0),
        n(17),
        { op: "i32.lt_u" },
        { op: "i32.and" },
        { op: "if", blockType: { kind: "empty" }, then: attempt() },
        get(answer),
        get(at.proof),
        { op: "object.is_null" },
        branch(
          i32,
          [n(0)],
          [get(at.proof), get(savedReceiver), { op: "object.same" }, branch(i32, [n(100_000)], [n(900_000)])],
        ),
        { op: "i32.add" },
        g(methodCount),
        n(1000),
        { op: "i32.mul" },
        { op: "i32.add" },
        g(fallbackCount),
        n(100),
        { op: "i32.mul" },
        { op: "i32.add" },
        g(finds),
        n(10000),
        { op: "i32.mul" },
        { op: "i32.add" },
      ]),
      exported: true,
      locals: [
        any,
        any,
        nullable(map),
        nullable(object),
        nullable(map),
        nullable(entry),
        any,
        i32,
        i32,
        nullable(keyType),
        i32,
        nullable(map),
        nullable(map),
        nullable(receiver),
        i32,
        nullable(object),
      ].map((type, i) => ({ name: "local" + i, type })),
    });
    mod.exports.push({ name: "run", desc: { kind: "func", index: runIndex } });
    const instance = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod) as BufferSource));
    const run = instance.exports.run as (mode: number) => number;
    for (let mode = 0; mode <= 13; mode++) {
      const expected = mode === 0 || mode === 7 ? 101005 : mode === 5 ? 11199 : 1199;
      expect(run(mode), "variant " + mode).toBe(expected);
    }
    expect(run(14), "warm positive slot").toBe(112005);
    expect(run(15), "warm negative slot").toBe(12299);
    expect(run(16), "clears the previous receiver proof when the slot is retired").toBe(12199);
    expect(run(17), "equal but distinct index key").toBe(111007);
    expect(run(18), "displaced index with a null hint").toBe(111007);
    expect(run(19), "recovered accessor").toBe(11199);
    expect(run(20), "recovered tombstone").toBe(11199);
    expect(run(21), "recovered null value").toBe(11199);
    expect(run(22), "sealed array with a distinct key").toBe(111007);
    expect(run(23), "unresolved view sentinel goes through original fallback once").toBe(1199);
  },
);
