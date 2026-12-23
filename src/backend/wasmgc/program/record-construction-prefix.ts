// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  FRESH_RECORD_OPERANDS,
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { STABLE_FUNC_BASE } from "../../../wasm/physical/function-handles.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { receiverViewType } from "./receiver-layout-bodies.js";
import type { RecordLayout } from "./compact-record-storage.js";

const local = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;

type Member = { readonly kind: "value" | "view"; readonly ops: NeutralInstr[] };

/** Recover only pure definitions in the exact entry prefix. Keep the old
 * invocation and initialization on every miss, including the original setters. */
export function freshConstructorPrefix(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: RecordLayout,
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  bridge: NeutralInstr[],
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  boxNumber: number | undefined,
) {
  const count = sig.params.length;
  const inputs = [bridge.slice(10, 12), ...bridge.slice(12, -2).map((op) => [op])];
  if (inputs.length !== count || d.receiver === undefined) return;
  const normalizer = mod.functions[d.receiver]?.body;
  if (normalizer?.length !== 1 || !local(normalizer[0], 0)) return;
  const target = (op?: NeutralInstr) =>
    op?.op === "call" && (op.funcIdx < mod.functions.length || op.funcIdx >= STABLE_FUNC_BASE)
      ? physicalFunctionIndex(mod, op.funcIdx)
      : undefined;
  const [argument, receiver, save] = fn.body;
  if (
    argument?.op !== "local.get" ||
    sig.params[argument.index]?.kind !== "anyref" ||
    inputs[argument.index]?.length !== 1 ||
    !local(inputs[argument.index]?.[0], 0) ||
    target(receiver) !== d.receiver ||
    save?.op !== "local.set" ||
    fn.locals[save.index - count]?.type.kind !== "anyref"
  )
    return;
  const defs = new Map<number, Member>([[save.index, { kind: "value", ops: [get(0)] }]]);
  const read = (op?: NeutralInstr): Member | undefined => {
    if (op?.op === "local.get") {
      const arg = inputs[op.index];
      return arg ? { kind: "value", ops: arg } : defs.get(op.index);
    }
    if (op?.op === "global.get" && mod.globals[op.index]?.mutable === false) return { kind: "value", ops: [op] };
  };
  const entry = fn.body;
  for (let i = 3; i < entry.length; ) {
    const initializer = i + FRESH_RECORD_OPERANDS + 2;
    const init = target(entry[initializer]);
    const mode: FreshRecordInitializer | undefined =
      init === d.records!.fresh
        ? DISTINCT_RECORD_INITIALIZER
        : init !== undefined && d.initializers.includes(init)
          ? SHARED_RECORD_INITIALIZER
          : undefined;
    if (mode) {
      const valueSlots = FRESH_RECORD_VALUES[mode];
      const operands = entry.slice(i, initializer);
      const owner = read(operands[0])?.ops;
      const arm = entry[initializer + 1];
      if (
        owner?.length !== 1 ||
        !local(owner[0], 0) ||
        operands.at(-1)?.op !== "i32.const" ||
        arm?.op !== "if" ||
        arm.blockType.kind !== "empty" ||
        arm.then.length !== 0 ||
        !arm.else ||
        !operands.slice(0, -1).every((op) => op.op === "local.get")
      )
        return;
      const keys: number[] = [];
      const values: NeutralInstr[][] = [];
      for (const [pos, index] of valueSlots.entries()) {
        const key = read(operands[pos + 1])?.ops;
        const literal = key?.[0];
        const value = read(operands[index]);
        if (
          key?.length !== 1 ||
          literal?.op !== "global.get" ||
          !literalPropertyKey(mod.globals[literal.index], d.hashedString) ||
          value?.kind !== "value" ||
          value.ops.some((op) => local(op, 0))
        )
          return;
        keys.push(literal.index);
        values.push(value.ops);
      }
      if (new Set(keys).size !== keys.length) return;
      const suffix = entry.slice(initializer + 2);
      if (!suffix.length) return;
      const used = new Set<number>();
      walkInstructionDag(suffix, (op) => {
        if (op.op === "local.get") used.add(op.index);
      });
      let missing = false;
      walkInstructionDag(arm.else, (op) => {
        if (
          (op.op === "local.set" || op.op === "local.tee") &&
          op.index >= count &&
          used.has(op.index) &&
          !defs.has(op.index)
        )
          missing = true;
      });
      if (missing) return;
      const live = [...defs.entries()].flatMap(([index, value]) => (used.has(index) ? [{ index, ...value }] : []));
      return { mode, keys, values, start: initializer + 2, suffix, live, inputs };
    }
    const source = entry[i];
    let def = read(source);
    let next = i + 1;
    if (source?.op === "i32.const" && entry[next]?.op === "integer.box") {
      def = { kind: "value", ops: [source, entry[next]!] };
      next++;
    } else if (
      source?.op === "f64.const" &&
      boxNumber !== undefined &&
      target(entry[next]) === boxNumber &&
      Number.isInteger(source.value) &&
      !Object.is(source.value, -0) &&
      source.value >= -0x40000000 &&
      source.value < 0x40000000
    ) {
      def = { kind: "value", ops: [{ op: "i32.const", value: source.value }, { op: "integer.box" }] };
      next++;
    } else if (source?.op === "local.get" && entry[next]?.op === "object.is") {
      const test = entry[next];
      const choose = entry[next + 1];
      if (!test || test.op !== "object.is" || !def || choose?.op !== "if" || choose.blockType.kind !== "val") return;
      const viewType = choose.blockType.type;
      const [replay, cast, field] = choose.then;
      const readField = field?.op === "record.get" && types[field.type]?.definition;
      const fallback = choose.else?.[0];
      if (
        viewType.kind !== "ref_null" ||
        viewType.typeIdx !== receiverViewType(d) ||
        choose.then.length !== 3 ||
        !local(replay, source.index) ||
        cast?.op !== "object.as" ||
        cast.nullable ||
        cast.type !== test.type ||
        field?.op !== "record.get" ||
        field.type !== test.type ||
        readField === false ||
        readField?.kind !== "struct" ||
        readField.fields[field.field]?.mutable !== false ||
        choose.else?.length !== 1 ||
        fallback?.op !== "global.get" ||
        !read(fallback)
      )
        return;
      def = { kind: "view", ops: [...def.ops, test, { ...choose, then: [...def.ops, cast, field] }] };
      next += 2;
    }
    const write = entry[next];
    if (!def || write?.op !== "local.set" || write.index < count || defs.has(write.index)) return;
    defs.set(write.index, def);
    i = next + 1;
  }
}
