// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { SMALL_INTEGER, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";

import type { FuncTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

export interface NativeNumberSlots {
  readonly methodIdentity?: {
    readonly strictEq: number;
    readonly getters: ReadonlySet<number>;
  };
  readonly isNumber: number;
  readonly boxNumber?: number;
  readonly unboxNumber: number;
  readonly boxedNumber: number;
  readonly primitiveTests: readonly number[];
}

// Only the standalone presentation can establish these native identities.
// Keep them independent of whether the program selected any object access.
const slotsByTypes = new WeakMap<readonly TypeDef[], NativeNumberSlots>();

export function registerNumberSlots(types: readonly TypeDef[], slots: NativeNumberSlots): void {
  slotsByTypes.set(types, slots);
}

export function copyNumberSlots(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = slotsByTypes.get(original);
  if (slots) registerNumberSlots(copy, slots);
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const bit = (value: number): PlainInstr => ({ op: "i32.const", value });

/** Classify the immutable carrier without running coercion. The payload is
 * meaningful only on a hit. It preserves NaN, infinities and the sign of zero. */
function projectionBody(box: number): NeutralInstr[] {
  return [
    get(0),
    { op: "object.is", type: SMALL_INTEGER },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        bit(1),
        get(0),
        { op: "object.as", type: SMALL_INTEGER },
        { op: "integer.unbox" },
        { op: "f64.convert_i32_s" },
        { op: "return" },
      ],
    },
    get(0),
    { op: "object.is", type: box },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        bit(1),
        get(0),
        { op: "object.as", type: box },
        { op: "record.get", type: box, field: 0 },
        { op: "return" },
      ],
    },
    bit(0),
    { op: "f64.const", value: 0 },
  ];
}

export function numericProjection<M extends PhysicalModuleStorage<NeutralInstr>>(original: M, closed: M) {
  const slots = slotsByTypes.get(original.types);
  if (!slots || closed.imports.length) return;
  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index: number) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const unary = (index: number, result: "i32" | "f64") => {
    const type = signature(index);
    return (
      type?.params.length === 1 &&
      type.params[0]?.kind === "anyref" &&
      type.results.length === 1 &&
      type.results[0]?.kind === result
    );
  };
  const box = entries[slots.boxedNumber]?.definition;
  const primitive = new Set([slots.isNumber, ...slots.primitiveTests]);
  if (
    box?.kind !== "struct" ||
    box.fields.length !== 1 ||
    box.fields[0]?.type.kind !== "f64" ||
    box.fields[0].mutable ||
    !unary(slots.unboxNumber, "f64") ||
    ![...primitive].every((index) => unary(index, "i32"))
  )
    return;

  const call = directCallMatcher(closed);
  const boxer = slots.boxNumber === undefined ? undefined : signature(slots.boxNumber);
  const canBox =
    boxer?.params.length === 1 &&
    boxer.params[0]?.kind === "f64" &&
    boxer.results.length === 1 &&
    boxer.results[0]?.kind === "anyref";
  const target = closed.functions.length;
  let needed = false;
  return {
    signature,
    isBox: (op?: NeutralInstr) => canBox && slots.boxNumber !== undefined && call(op, slots.boxNumber),
    isNumber: (op?: NeutralInstr) => call(op, slots.isNumber),
    isUnbox: (op?: NeutralInstr) => call(op, slots.unboxNumber),
    isPrimitiveTest: (op: NeutralInstr) =>
      op.op === "object.is_null" || (op.op === "call" && primitive.has(physicalFunctionIndex(closed, op.funcIdx))),
    test: (): PlainInstr => ({ op: "call", funcIdx: slots.isNumber }),
    project: (): NeutralInstr => {
      needed = true;
      return { op: "call", funcIdx: target };
    },
    finish(functions: WasmFunction<NeutralInstr>[]): M {
      if (!needed) return { ...closed, functions };
      const type: FuncTypeDef = {
        kind: "func",
        params: [{ kind: "anyref" }],
        results: [{ kind: "i32" }, { kind: "f64" }],
      };
      functions.push({
        name: "__project_number",
        typeIdx: entries.length,
        exported: false,
        locals: [],
        body: projectionBody(slots.boxedNumber),
      });
      return { ...closed, functions, types: [...closed.types, type] };
    },
  };
}

export type NumericProjection = NonNullable<ReturnType<typeof numericProjection>>;
