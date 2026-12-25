// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) Objects of constructors as wide records, in programs whose constructors the compact records do not know
// (`compact-records.ts`). TypeScript's own compiler is one: its nodes come from functions that are chosen at run time.
import { nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { absentOnParents } from "./compact-record-access.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { ordinaryAllocation } from "./record-allocation.js";
import { shadowsData } from "./record-shadowing.js";
import { exposeMap, leaveRecord, mapReaders } from "./record-table-reads.js";
import { wideAccess, type WideAccess } from "./wide-record-access.js";
import { allocateWideRecord, wideAppend, wideMaterializer, type WideLayout, wideTypes } from "./wide-record-layout.js";
import {
  shapeGlobalDefs,
  shapeGlobals,
  wideAppends,
  wideRoot,
  wideSlot,
  wideStep,
  wideTable,
} from "./wide-record-shapes.js";

/** `fused` is the Get that takes a mark instead of its receiver (`fused-property-read.ts`). */
export function wideRecords<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  reads: { readonly get: number; readonly fused: number },
): M {
  const source = slots.records;
  if (!source || mod.imports.length) return mod;
  const table = indexPhysicalTypes(mod.types).entries;
  const object = table[slots.object]?.definition;
  if (object?.kind !== "struct" || object.final) return mod;
  const creator = mod.functions[source.create]!;
  const ordinary = ordinaryAllocation(creator, mod, slots);
  const readers = mapReaders(mod, slots);
  if (!ordinary || !readers) return mod;

  const d: WideLayout = {
    ...slots,
    shape: table.length,
    shapes: table.length + 1,
    values: table.length + 2,
    record: table.length + 3,
    shapeField: object.fields.length,
    valuesField: object.fields.length + 1,
  };
  const types: TypeDef[] = [...mod.types, ...wideTypes(d, object)];
  const signature = (params: ValType[], ...results: ValType[]): number =>
    table.length - mod.types.length + types.push({ kind: "func", params, results }) - 1;
  const i32: ValType = { kind: "i32" };
  const [shape, record, key] = [d.shape, d.record, d.hashedString].map(nullableRef) as [ValType, ValType, ValType];
  const owner = nullableRef(d.object);
  const onParents = signature([owner, key, i32], i32);

  const functions = [...mod.functions];
  const added = functions.length;
  const [expand, tables, slot, step, root, append, absent, shadows, appends] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(
    (i) => added + i,
  ) as [number, number, number, number, number, number, number, number, number];
  const globals = shapeGlobals(mod.globals.length);
  functions.push(
    wideMaterializer(d, signature([record], nullableRef(d.propMap))),
    wideTable(d, signature([shape], nullableRef(d.shapes))),
    wideSlot(d, signature([shape, key, i32], i32), tables),
    wideStep(d, signature([shape, key], shape), globals),
    wideRoot(d, signature([owner], shape), globals),
    wideAppend(d, signature([record, shape, { kind: "anyref" }])),
    absentOnParents(d, onParents, undefined),
    shadowsData(d, onParents),
    wideAppends(d, signature([record, shape, key, i32], i32), absent, shadows),
  );

  type Fn = WasmFunction<NeutralInstr>;
  const rewrite = (index: number | undefined, change: (fn: Fn, type: FuncTypeDef) => Fn) => {
    const fn = index === undefined ? undefined : functions[index];
    const type = fn && table[fn.typeIdx]!.definition;
    if (type?.kind === "func") functions[index!] = change(fn!, type);
  };
  for (const index of readers)
    rewrite(index, (fn, { params }) => exposeMap(fn, params.length, d, expand, rewriteChildren));
  // The new functions read the tables of prototypes, which can be records too.
  functions[absent] = exposeMap(functions[absent]!, 3, d, expand, rewriteChildren);
  const calls = { slot, step, appends, append };
  const accesses: [number | undefined, WideAccess][] = [
    [reads.get, { kind: "get", get: reads.get, receiver: 2 }],
    [reads.fused, { kind: "get", get: reads.get, receiver: 0 }],
    [source.fieldRead, { kind: "probe" }],
    [source.set, { kind: "set", set: source.set }],
    [source.define, { kind: "define" }],
  ];
  for (const [index, access] of accesses)
    rewrite(index, (fn, { params }) => wideAccess(fn, params.length, d, calls, access));
  for (const index of [source.replace, source.copy, source.copyFour, ...slots.initializers])
    rewrite(index, (fn, type) => leaveRecord(fn, type, d));
  functions[source.create] = {
    ...creator,
    name: "__create_wide_record",
    body: [...ordinary.prefix, ...ordinary.choose(0, allocateWideRecord(d, 0, root))],
  };
  return { ...mod, types, functions, globals: [...mod.globals, ...shapeGlobalDefs(d)] };
}
