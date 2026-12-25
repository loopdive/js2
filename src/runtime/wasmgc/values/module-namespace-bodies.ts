// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8162) The exported bindings of a module namespace object (§10.4.6). Such an object is stored as an ordinary one
 * whose exports are accessor entries: a getter that reads the binding, and throws while it is uninitialized, no setter,
 * not configurable. An ordinary object with those entries already answers [[Get]], [[Set]], [[Delete]] and
 * [[HasProperty]] as a namespace object does. What differs is [[GetOwnProperty]], which describes an export as a
 * writable data property, and [[DefineOwnProperty]], which compares with that description: the entry's `moduleBinding`
 * mark selects both here.
 */
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { PROP_ENTRY_FIELD as field } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const n = (value: number): NeutralInstr => ({ op: "i32.const", value });
const when = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });

/** The attributes [[GetOwnProperty]] reports for an export (§10.4.6.5 step 4). */
const EXPORT_ATTRIBUTES = flags.writable | flags.enumerable;

/** `then` where the entry in the local `entry`, known to be nonnull, is an exported binding. */
export function whereModuleBinding(entryTypeIdx: TypeHandle, entry: number, then: NeutralInstr[]): NeutralInstr[] {
  return [
    get(entry),
    { op: "record.get", type: entryTypeIdx, field: field.flags },
    n(flags.moduleBinding),
    { op: "i32.and" },
    when(then),
  ];
}

/** `then` where the object and the key of the first two parameters name an exported binding, its entry in `entry`. */
const whereOwnModuleBinding = (
  d: { readonly entryTypeIdx: TypeHandle; readonly findOwn: FuncHandle },
  entry: number,
  then: NeutralInstr[],
): NeutralInstr[] => [
  get(0),
  get(1),
  { op: "call", funcIdx: d.findOwn },
  { op: "local.tee", index: entry },
  { op: "object.is_null" },
  { op: "i32.eqz" },
  when(whereModuleBinding(d.entryTypeIdx, entry, then)),
];

/** `js.object.bind-export(object, key, getter)`: the entry of one export on a namespace object being made. */
export function bindExportDefinition(d: {
  readonly entryTypeIdx: TypeHandle;
  readonly findOwn: FuncHandle;
  readonly defineAccessor: FuncHandle;
}): SourceObjectDefinition {
  const entry = 3;
  const word = flags.enumerable | flags.enumerableSpecified | flags.configurableSpecified | flags.getterSpecified;
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    body: [
      get(0),
      get(1),
      get(2),
      { op: "value.null" },
      { op: "f64.const", value: word },
      { op: "call", funcIdx: d.defineAccessor },
      get(0),
      get(1),
      { op: "call", funcIdx: d.findOwn },
      { op: "local.tee", index: entry },
      get(entry),
      { op: "record.get", type: d.entryTypeIdx, field: field.flags },
      n(flags.moduleBinding),
      { op: "i32.or" },
      { op: "record.set", type: d.entryTypeIdx, field: field.flags },
    ],
  };
}

/** `js.object.is-export(object, key)`: whether the own property `key` is an exported binding. */
export function isExportDefinition(entryTypeIdx: TypeHandle, findOwn: FuncHandle): SourceObjectDefinition {
  const entry = 2;
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: entryTypeIdx } }],
    body: [...whereOwnModuleBinding({ entryTypeIdx, findOwn }, entry, [n(1), { op: "return" }]), n(0)],
  };
}

/** [[GetOwnProperty]] of an export: present, its attributes, its value (`read` leaves it) and no accessor half. */
export const moduleBindingDescriptor = (read: NeutralInstr[], absent: () => NeutralInstr[]): NeutralInstr[] => [
  n(1),
  n(EXPORT_ATTRIBUTES),
  ...read,
  ...absent(),
  ...absent(),
  { op: "return" },
];

/** The locals of a define of an export; `current` holds the binding's value. */
interface ModuleBindingDefineLocals {
  readonly word: number;
  readonly entry: number;
  readonly bits: number;
  readonly current: number;
}

/**
 * Where a define's key names an exported binding: `adjust` on the descriptor word's bits, in the i32 `bits`. `read`
 * leaves the binding's value: §10.4.6.6 step 2 describes the export first, which throws while it is uninitialized,
 * whatever the descriptor asks.
 */
function adjustModuleBindingWord(
  d: { readonly entryTypeIdx: TypeHandle; readonly findOwn: FuncHandle },
  local: ModuleBindingDefineLocals,
  read: NeutralInstr[],
  adjust: NeutralInstr[],
): NeutralInstr[] {
  return whereOwnModuleBinding(d, local.entry, [
    ...read,
    { op: "local.set", index: local.current },
    get(local.word),
    { op: "i32.trunc_f64_s" },
    { op: "local.set", index: local.bits },
    ...adjust,
    get(local.bits),
    { op: "f64.convert_i32_u" },
    { op: "local.set", index: local.word },
  ]);
}

/**
 * §10.4.6.6 step 7: an accessor descriptor is refused, whatever its halves. The stored entry is an accessor, whose
 * ordinary define would admit the halves it has; it refuses `configurable: true`, which this adds.
 */
export const refuseModuleBindingAccessor = (
  d: { readonly entryTypeIdx: TypeHandle; readonly findOwn: FuncHandle },
  local: ModuleBindingDefineLocals,
  read: NeutralInstr[],
): NeutralInstr[] =>
  adjustModuleBindingWord(d, local, read, [
    get(local.bits),
    n(flags.configurable | flags.configurableSpecified),
    { op: "i32.or" },
    { op: "local.set", index: local.bits },
  ]);

/**
 * §10.4.6.6 [[DefineOwnProperty]] of an export with a data or generic descriptor, before the ordinary define: a
 * `writable: true` and a value that is the binding's own ask for no change, so their bits leave the word in the f64
 * local `word`. The ordinary define refuses whatever else the descriptor asks of a non-configurable accessor.
 */
export function relaxModuleBindingDefine(
  d: { readonly entryTypeIdx: TypeHandle; readonly findOwn: FuncHandle; readonly sameValue: FuncHandle },
  local: ModuleBindingDefineLocals & { readonly value: number },
  read: NeutralInstr[],
): NeutralInstr[] {
  const has = (bits: number): NeutralInstr[] => [
    get(local.bits),
    n(bits),
    { op: "i32.and" },
    n(bits),
    { op: "i32.eq" },
  ];
  const clear = (bits: number): NeutralInstr[] => [
    get(local.bits),
    n(~bits),
    { op: "i32.and" },
    { op: "local.set", index: local.bits },
  ];
  return adjustModuleBindingWord(d, local, read, [
    ...has(flags.writable | flags.writableSpecified),
    when(clear(flags.writable | flags.writableSpecified)),
    ...has(flags.hasValue),
    when([
      get(local.current),
      get(local.value),
      { op: "call", funcIdx: d.sameValue },
      when([...clear(flags.hasValue), { op: "value.null" }, { op: "local.set", index: local.value }]),
    ]),
  ]);
}

/** The scratch locals of the two, the first at `entry`. */
export const moduleBindingDefineLocals = (entryTypeIdx: TypeHandle): LocalDef[] => [
  { name: "entry", type: { kind: "ref_null", typeIdx: entryTypeIdx } },
  { name: "bits", type: { kind: "i32" } },
  { name: "getter", type: { kind: "externref" } },
  { name: "current", type: { kind: "externref" } },
];
