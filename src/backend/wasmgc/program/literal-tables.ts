// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet, localSet, i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  freshOrdinaryDataEntry,
  guardOrdinaryObject,
} from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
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
import { privateCallEnd } from "./operand-start.js";

export interface LiteralTableSlots {
  readonly literal?: number;
  readonly define?: number;
  readonly element?: number;
  readonly boxNumber?: number;
  readonly undefinedValue?: number;
  readonly stringWrapper?: number;
  readonly createWithPrototype: number;
  readonly object: number;
  readonly fields: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
}

const plain = flags.writable | flags.enumerable | flags.configurable;
type Module = PhysicalModuleStorage<NeutralInstr>;
type Match = ReturnType<typeof directCallMatcher>;

function descriptorIndex(
  ops: NeutralInstr[],
  valueAt: number,
  owner: number,
  fields: boolean,
  d: LiteralTableSlots,
  match: Match,
) {
  const value = ops[valueAt],
    next = ops[valueAt + 1];
  const load = value?.op === "global.get" || (value?.op === "local.get" && value.index !== owner);
  if (!load && !(fields && d.undefinedValue !== undefined && match(value, d.undefinedValue))) return;
  // A field may save the value for reuse by a later initializer. Only
  // a fresh literal can move a cell read before the first definition.
  const extra = fields
    ? next?.op === "local.tee" && next.index !== owner
    : next?.op === "record.get" || (d.boxNumber !== undefined && match(next, d.boxNumber));
  return valueAt + (extra ? 2 : 1);
}

/** Complete data definitions with distinct stable names. A field run can only
 * include inert loads: an initializer that observes the receiver must see
 * all preceding definitions. A literal additionally owns its allocation. */
function prefix(
  mod: Module,
  d: LiteralTableSlots,
  ops: NeutralInstr[],
  start: number,
  match: Match,
  callEnd?: ReturnType<typeof privateCallEnd>,
) {
  const fields = !callEnd;
  const define = fields ? d.element : d.define;
  const owner = ops[start];
  if (define === undefined || (owner?.op !== "local.tee" && !(fields && owner?.op === "local.get"))) return;
  const entries: { text: string; key: NeutralInstr; value: NeutralInstr[] }[] = [];
  let end = start,
    size: number = capacity;
  // Bound emitted table size. For an empty receiver we can go directly
  // to the capacity after the equivalent sequence of ordinary grows.
  while (entries.length < 32) {
    const receiver = ops[end];
    if (end !== start && (receiver?.op !== "local.get" || receiver.index !== owner.index)) break;
    const key = ops[end + 1];
    if (key?.op !== "global.get") break;
    let word = descriptorIndex(ops, end + 2, owner.index, fields, d, match);
    if (word === undefined || ops[word]?.op !== "f64.const") word = callEnd?.(ops, end + 2, owner.index);
    if (word === undefined) break;
    const attr = ops[word];
    if (attr?.op !== "f64.const" || attr.value !== FULL_DATA_DESCRIPTOR || !match(ops[word + 1], define)) break;
    const text = literalName(mod.globals[key.index], d);
    if (text === undefined || entries.some((entry) => entry.text === text)) break;
    if ((entries.length + 1) * 10 >= size * 7) {
      if (!fields) break;
      size *= 2;
    }
    entries.push({ text, key, value: ops.slice(end + 2, word) });
    end = word + 2;
  }
  if (entries.length >= (fields ? 4 : 1)) return { end, owner: owner.index, entries, size };
}

type Group = NonNullable<ReturnType<typeof prefix>>;

/** Evaluate values in source order, then assemble entries in bucket order with their original sequence numbers. */
function populate(
  d: LiteralTableSlots,
  { entries, owner, size }: Group,
  first: number,
  target?: number,
): NeutralInstr[] {
  const types = { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap };
  const table = knownPropertyTable(
    types,
    size,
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
  const values = entries.flatMap(({ value }, seq) => [...value, localSet(first + seq)]);
  if (target !== undefined) {
    const put = (field: number, value: NeutralInstr[]): NeutralInstr[] => [
      localGet(target),
      ...value,
      { op: "record.set", type: d.object, field },
    ];
    return [
      ...values,
      ...put(OBJECT_FIELD.props, table),
      ...put(OBJECT_FIELD.nextSeq, [i32Const(entries.length)]),
      ...put(OBJECT_FIELD.count, [i32Const(entries.length)]),
    ];
  }
  return [
    ...values,
    ...filledStorageFields(table, entries.length, d.fields, 0),
    { op: "record.new", type: d.object },
    localSet(owner),
  ];
}

/** Check before the first definition. Keep the receiver, prototype and
 * private elements. A miss runs the original instructions exactly once. */
function initializeFields(d: LiteralTableSlots, group: Group, first: number, original: NeutralInstr[]): NeutralInstr[] {
  const { owner } = group;
  const target = first;
  const field = (field: number): NeutralInstr[] => [localGet(target), { op: "record.get", type: d.object, field }];
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const guard: NeutralInstr[] = [
    localGet(owner),
    { op: "object.is", type: d.object },
    { op: "i32.eqz" },
    miss,
    localGet(owner),
    { op: "object.as", type: d.object },
    localSet(target),
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, target, miss, 0),
    ...field(OBJECT_FIELD.count),
    miss,
    ...field(OBJECT_FIELD.tombstones),
    miss,
    ...field(OBJECT_FIELD.nextSeq),
    miss,
    ...field(OBJECT_FIELD.props),
    { op: "object.is_null" },
    miss,
    ...field(OBJECT_FIELD.props),
    { op: "sequence.length" },
    i32Const(capacity),
    { op: "i32.ne" },
    miss,
  ];
  const blockType = { kind: "empty" } as const;
  return [
    ...(original[0]?.op === "local.tee" ? [localSet(owner)] : []),
    {
      op: "block",
      blockType,
      body: [
        { op: "block", blockType, body: [...guard, ...populate(d, group, first + 1, target), { op: "br", depth: 1 }] },
        localGet(owner),
        ...original.slice(1),
      ],
    },
  ];
}

/** Specialize literal allocation and field definitions after layout selection. */
export function populateLiteralTables<M extends Module>(mod: M, d: LiteralTableSlots, program: ReadonlySet<number>): M {
  const match = directCallMatcher(mod);
  const maker = d.literal === undefined ? undefined : mod.functions[d.literal]?.body;
  const literal =
    maker?.length === 3 &&
    maker[0]?.op === "call" &&
    maker[1]?.op === "object.as" &&
    !maker[1].nullable &&
    maker[1].type === d.object &&
    match(maker[2], d.createWithPrototype)
      ? d.literal
      : undefined;
  if (literal === undefined && d.element === undefined) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = mod.functions.map((fn, index) => {
    if (!program.has(index)) return fn;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    let hasLiteral = false,
      fields = false;
    walkInstructionDag(fn.body, (op) => {
      if (literal !== undefined && match(op, literal)) hasLiteral = true;
      if (d.element !== undefined && match(op, d.element)) fields = true;
    });
    if (!hasLiteral && !fields) return fn;
    const first = sig.params.length + fn.locals.length;
    let temps = 0;
    const callEnd = privateCallEnd(mod, types, fn.body);
    const rewrite = projectionRewriter((ops, child) => {
      const result: NeutralInstr[] = [];
      for (let i = 0; i < ops.length; ) {
        const op = ops[i++]!;
        const allocate = literal !== undefined && match(op, literal) && maker;
        const group = allocate ? prefix(mod, d, ops, i, match, callEnd) : fields && prefix(mod, d, ops, i - 1, match);
        if (!group) {
          result.push(rewriteChildren(op, child));
          continue;
        }
        if (allocate) result.push(...allocate.slice(0, 2), ...populate(d, group, first + (fields ? 1 : 0)));
        else {
          result.push(...initializeFields(d, group, first, ops.slice(i - 1, group.end)));
        }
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
    return {
      ...fn,
      body,
      locals: [
        ...fn.locals,
        ...(fields ? [{ name: "fieldTarget", type: { kind: "ref_null" as const, typeIdx: d.object } }] : []),
        ...locals,
      ],
    };
  });
  return { ...mod, functions };
}
