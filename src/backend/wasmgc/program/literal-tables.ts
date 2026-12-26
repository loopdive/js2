// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet, localSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { freshOrdinaryDataEntry } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { knownPropertyTable, type KnownEntry } from "../../../runtime/wasmgc/values/known-property-table.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  filledStorageFields,
  NATIVE_OBJECT_INITIAL_CAPACITY as capacity,
} from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { literalName } from "./literal-property-key.js";

export interface LiteralTableSlots {
  readonly literal: number;
  readonly define: number;
  readonly createWithPrototype: number;
  readonly object: number;
  readonly fields: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
}

const plain = flags.writable | flags.enumerable | flags.configurable;
type Module = PhysicalModuleStorage<NeutralInstr>;

/** Only loads from elsewhere may precede the next definition. The object cannot yet have escaped. */
function prefix(
  mod: Module,
  d: LiteralTableSlots,
  ops: NeutralInstr[],
  start: number,
  match: ReturnType<typeof directCallMatcher>,
) {
  const owner = ops[start];
  if (owner?.op !== "local.tee") return;
  const entries: { text: string; key: NeutralInstr; value: NeutralInstr[] }[] = [];
  let end = start;
  // Stop before the ordinary insertion that would grow the table.
  while ((entries.length + 1) * 10 < capacity * 7) {
    const receiver = ops[end];
    if (end !== start && (receiver?.op !== "local.get" || receiver.index !== owner.index)) break;
    const key = ops[end + 1],
      value = ops[end + 2];
    if (
      key?.op !== "global.get" ||
      (value?.op !== "global.get" && (value?.op !== "local.get" || value.index === owner.index))
    )
      break;
    const word = end + (ops[end + 3]?.op === "record.get" ? 4 : 3);
    const attr = ops[word];
    if (attr?.op !== "f64.const" || attr.value !== FULL_DATA_DESCRIPTOR || !match(ops[word + 1], d.define)) break;
    const text = literalName(mod.globals[key.index], d);
    if (text === undefined || entries.some((entry) => entry.text === text)) break;
    entries.push({ text, key, value: ops.slice(end + 2, word) });
    end = word + 2;
  }
  if (entries.length >= 2) return { end, owner: owner.index, entries };
}

/** Evaluate values in source order, then assemble entries in bucket order with their original sequence numbers. */
function populate(d: LiteralTableSlots, group: NonNullable<ReturnType<typeof prefix>>, first: number): NeutralInstr[] {
  const { entries, owner } = group;
  const types = { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap };
  const table = knownPropertyTable(
    types,
    capacity,
    entries.map(
      ({ text, key }, seq): KnownEntry => [
        text,
        freshOrdinaryDataEntry(
          d.propEntry,
          [key, { op: "object.as", type: COMPARABLE_OBJECT }],
          [localGet(first + seq)],
          plain,
          seq,
        ),
      ],
    ),
  );
  return [
    ...entries.flatMap(({ value }, seq) => [...value, localSet(first + seq)]),
    ...filledStorageFields(table, entries.length, d.fields, 0),
    { op: "record.new", type: d.object },
    localSet(owner),
  ];
}

/** After layout selection, keep the exact realm prototype lookup and specialize only ordinary literal allocation. */
export function populateLiteralTables<M extends Module>(mod: M, d: LiteralTableSlots, program: ReadonlySet<number>): M {
  const match = directCallMatcher(mod);
  const maker = mod.functions[d.literal]?.body;
  if (
    !maker ||
    maker.length !== 3 ||
    maker[0]?.op !== "call" ||
    maker[1]?.op !== "object.as" ||
    maker[1].nullable ||
    maker[1].type !== d.object ||
    !match(maker[2], d.createWithPrototype)
  )
    return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = mod.functions.map((fn, index) => {
    if (!program.has(index)) return fn;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    let candidate = false;
    walkInstructionDag(fn.body, (op) => {
      if (match(op, d.literal)) candidate = true;
    });
    if (!candidate) return fn;
    const first = sig.params.length + fn.locals.length;
    let temps = 0;
    const rewrite = projectionRewriter((ops, child) => {
      const result: NeutralInstr[] = [];
      for (let i = 0; i < ops.length; ) {
        const op = ops[i++]!;
        const group = match(op, d.literal) && prefix(mod, d, ops, i, match);
        if (!group) {
          result.push(rewriteChildren(op, child));
          continue;
        }
        result.push(...maker.slice(0, 2), ...populate(d, group, first));
        temps = Math.max(temps, group.entries.length);
        i = group.end;
      }
      return result;
    });
    const body = rewrite(fn.body);
    if (!temps) return fn;
    const locals = Array.from({ length: temps }, (_, i) => ({
      name: "literalValue" + i,
      type: { kind: "anyref" as const },
    }));
    return { ...fn, body, locals: [...fn.locals, ...locals] };
  });
  return { ...mod, functions };
}
