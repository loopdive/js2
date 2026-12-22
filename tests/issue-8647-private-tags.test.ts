// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8647) Subtypes must keep their identity when they move between addresses and tagged values.
import { it, expect } from "vitest";
import { BACKENDS, run, I32, INPUT, constant, nullable } from "./helpers/neutral-programs.js";
import type { NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { JS_TAG, JS_FLOAT64_ADDEND, BLOCK_HEADER } from "../src/shared/contracts/quickjs-layout.js";
import { buildBoxNumberType } from "../src/runtime/wasmgc/values/primitive-layouts.js";

const dynamic: ValType = { kind: "eqref" };
const local = (index: number): Op => ({ op: "local.get", index });
const set = (index: number): Op => ({ op: "local.set", index });
it.each(BACKENDS)("keeps subtype, identity, null and old-to-new edges through a widened reference in %s", (backend) => {
  const e = run(backend, (tx) => {
    function record(name: string, types: ValType[], superTypeIdx = -1) {
      return tx.reserveType(name, {
        kind: "struct",
        name,
        superTypeIdx,
        fields: types.map((type, i) => ({ name: "f" + i, type, mutable: true })),
      }).typeIndex;
    }
    const base = record("base", [I32]),
      left = record("left", [I32, I32], base),
      right = record("right", [I32, { kind: "i64" }], base);
    const holder = record("holder", [dynamic]);
    const number = tx.reserveType("number", buildBoxNumberType()).typeIndex;
    const global = tx.reserveGlobal("old", "old", nullable(holder), false);
    const initial = tx.reserveGlobal("initial", "initial", nullable(base), false);
    const boxed = tx.reserveGlobal("boxed", "boxed", dynamic, false);
    const fresh: Op[] = [INPUT, constant(42), { op: "record.new", type: left }];
    const old: Op = { op: "global.get", index: 0 };
    const get: Op = { op: "record.get", type: holder, field: 0 };
    const asLeft: Op = { op: "object.as", type: left };
    const read: Op = { op: "record.get", type: left, field: 0 };
    const bodies: Record<string, Op[]> = {
      identity: [...fresh, { op: "local.tee", index: 1 }, set(2), local(1), local(2), { op: "object.same" }],
      widened: [...fresh, set(1), local(1), set(2), local(2), asLeft, read],
      wrong: [...fresh, set(1), local(1), set(2), local(2), { op: "object.is", type: right }],
      empty: [local(1), set(2), local(2), { op: "object.is_null" }],
      save: [old, ...fresh, { op: "record.set", type: holder, field: 0 }, INPUT],
      load: [old, get, asLeft, read],
      saveNaN: [
        old,
        INPUT,
        { op: "i64.extend_i32_u" },
        { op: "i64.const", value: 32n },
        { op: "i64.shl" },
        { op: "i64.const", value: 5n },
        { op: "i64.or" },
        { op: "f64.reinterpret_i64" },
        { op: "record.new", type: number },
        { op: "record.set", type: holder, field: 0 },
        INPUT,
      ],
      isNumber: [old, get, { op: "object.is", type: number }],
      isLeft: [old, get, { op: "object.is", type: left }],
      touch: [...fresh, read],
      initial: [{ op: "global.get", index: 2 }, asLeft, read],
      same: [{ op: "global.get", index: 1 }, { op: "global.get", index: 2 }, { op: "object.same" }],
    };
    const fs = Object.entries(bodies).map(([name, body]) => ({
      name,
      body,
      r: tx.reserveFunction("fn:" + name, name, { params: [I32], results: [I32] }),
    }));
    tx.freezeReservations();
    tx.fillGlobal(global, [
      { op: "object.null", type: base },
      { op: "record.new", type: holder },
    ]);
    tx.fillGlobal(initial, [constant(417), constant(1), { op: "record.new", type: left }]);
    tx.fillGlobal(boxed, [{ op: "global.get", index: 1 }]);
    for (const { name, r, body } of fs) {
      tx.defineExport("export:" + name, name, r);
      tx.fillFunction(r, {
        locals: [
          { name: "wide", type: nullable(base) },
          { name: "tagged", type: dynamic },
        ],
        body,
      });
    }
  });
  expect(e.initial!(1)).toBe(417);
  expect(e.same!(1)).toBe(1);
  expect(e.identity!(113)).toBe(1);
  expect(e.widened!(113)).toBe(113);
  expect(e.wrong!(113)).toBe(0);
  expect(e.empty!(1)).toBe(1);
  expect(e.save!(73)).toBe(73);
  expect(e.isLeft!(0)).toBe(1);
  let privateTag = JS_TAG.FLOAT64 + 1;
  if (backend === "linear") {
    // run exposes the memory after lowering. The first static block holds the boxed reference.
    const view = new DataView((e.memory as unknown as WebAssembly.Memory).buffer);
    const field = 16 + BLOCK_HEADER.size;
    const payload = view.getUint32(field, true);
    privateTag = JS_TAG.FLOAT64 + view.getUint32(payload - BLOCK_HEADER.size + BLOCK_HEADER.blockIndex, true);
    expect(view.getUint32(field + 4, true)).toBe(privateTag);
  }
  for (let i = 0; i < 20; i++) expect(e.touch!(i)).toBe(i);
  expect(e.load!(0)).toBe(73);
  // Without canonicalization this NaN would forge the tag just read from memory.
  e.saveNaN!(Number(JS_FLOAT64_ADDEND >> 32n) + privateTag);
  expect(e.isNumber!(0)).toBe(1);
  expect(e.isLeft!(0)).toBe(0);
});

it("uses the external value encoding if a reference can cross the interface", () => {
  const e = run("linear", (tx) => {
    const rec = tx.reserveType("t", {
      kind: "struct",
      name: "t",
      superTypeIdx: -1,
      fields: [{ name: "x", type: I32, mutable: true }],
    }).typeIndex;
    const fn = tx.reserveFunction("read", "read", { params: [I32], results: [dynamic] });
    tx.freezeReservations();
    tx.defineExport("export", "read", fn);
    tx.fillFunction(fn, { locals: [], body: [INPUT, { op: "record.new", type: rec }] });
  });
  const out = e.read!(3) as bigint;
  expect(out >> 32n).toBe(-3n);
});
