// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Reads such as `this.options.locations`, where a record of the program holds the object `options`: the record also
 * keeps the property entries that such reads found, so that the next read only loads. A store of the object forgets
 * them. An entry stays the property's own as long as its object lives: a deletion or an accessor only changes its flags.
 */
import {
  localGet as get,
  localTee as tee,
  nullableRef,
  objectNull,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { isPropertySlot } from "../../../shared/contracts/property-slots.js";
import { callOperands, type CallOperands } from "./call-operands.js";
import { type Holder, keptFieldReader, keptFieldSetter } from "./kept-field-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Module = PhysicalModuleStorage<NeutralInstr>;

/** `record.get`, a store and a load of the object, its key, the site's number, and the call that reads. */
interface Site {
  readonly type: number;
  readonly field: number;
  readonly key: number;
  readonly target: number;
  readonly end: number;
}
type SiteAt = (ops: readonly NeutralInstr[], at: number) => Site | undefined;

const MIN_READS = 8;
const MAX_KEYS = 16;

export function keepFieldEntries<M extends Module>(mod: M, s: NativeReceiverSlots, readers: ReadonlySet<number>): M {
  const calls = callOperands(mod);
  const siteAt = readsOfFields(mod, s, calls, readers);
  const holders = holdersOf(mod, calls, siteAt);
  if (holders.length === 0) return mod;
  const { added, signatures, reader, setter } = keptFieldFunctions(mod, s, calls);
  const functions = mod.functions.map((fn) =>
    withKeptEntries(fn, calls.types[fn.typeIdx]!.definition, { holders, siteAt, reader, setter, empty: s.propEntry }),
  );
  return { ...mod, functions: [...functions, ...added], types: [...widened(mod.types, holders), ...signatures] };
}

/** The reads of a spelled property from the object that a record's field holds. */
const readsOfFields =
  (mod: Module, s: NativeReceiverSlots, { target }: CallOperands, readers: ReadonlySet<number>): SiteAt =>
  (ops, at) => {
    const [read, save, load, key, ...rest] = ops.slice(at, at + 7);
    if (read?.op !== "record.get" || save?.op !== "local.set" || load?.op !== "local.get") return undefined;
    if (load.index !== save.index || key?.op !== "global.get") return undefined;
    const isTyped = rest[0]?.op === "object.as";
    const [number, call] = isTyped ? rest.slice(1) : rest;
    const reader = target(call);
    if (number?.op !== "i32.const" || reader === undefined || !readers.has(reader)) return undefined;
    if (!literalPropertyKey(mod.globals[key.index], s.hashedString)) return undefined;
    return { type: read.type, field: read.field, key: key.index, target: reader, end: at + (isTyped ? 6 : 5) };
  };

/** The functions that the sites call instead, each made for its first site. */
function keptFieldFunctions(mod: Module, s: NativeReceiverSlots, { types, signature }: CallOperands) {
  const signatures: TypeDef[] = [];
  const added: WasmFunction<NeutralInstr>[] = [];
  const made = new Map<string, number>();
  const once = (id: string, make: () => ReturnType<typeof keptFieldReader>): number => {
    const prior = made.get(id);
    if (prior !== undefined) return prior;
    const { signature: type, locals, ...rest } = make();
    const named = locals.map((each, index) => ({ name: `kept${index}`, type: each }));
    const index = mod.functions.length + added.length;
    added.push({ ...rest, exported: false, typeIdx: types.length + signatures.length, locals: named });
    signatures.push(type);
    made.set(id, index);
    return index;
  };
  return {
    added,
    signatures,
    reader: (holder: Holder, { type, field, key, target }: Site): number =>
      once(`${type}/${field}/${key}/${target}`, () =>
        keptFieldReader(s, holder, key, { target, signature: signature(target)! }),
      ),
    setter: (holder: Holder): number =>
      once(`${holder.type}/${holder.field}`, () => {
        const { fields } = types[holder.type]!.definition as StructTypeDef;
        return keptFieldSetter(s, holder, fields[holder.field]!.type);
      }),
  };
}

interface KeptEntries extends Pick<ReturnType<typeof keptFieldFunctions>, "reader" | "setter"> {
  readonly holders: readonly Holder[];
  readonly siteAt: SiteAt;
  /** The type of an entry, which a new record does not have yet. */
  readonly empty: number;
}

function withKeptEntries(
  fn: WasmFunction<NeutralInstr>,
  signature: CallOperands["types"][number]["definition"],
  { holders, siteAt, reader, setter, empty }: KeptEntries,
): WasmFunction<NeutralInstr> {
  if (signature.kind !== "func") return fn;
  const holderAt = ({ type, field }: { type: number; field: number }) =>
    holders.find((one) => one.type === type && one.field === field);
  const locals = [...fn.locals];
  const owners = new Map<number, number>();
  /** The local for the record of a read. */
  const ownerOf = (type: number): number => {
    if (!owners.has(type))
      owners.set(type, signature.params.length + locals.push({ name: `holder${type}`, type: nullableRef(type) }) - 1);
    return owners.get(type)!;
  };
  const seen = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
    const prior = seen.get(ops);
    if (prior) return prior;
    const out: NeutralInstr[] = [];
    seen.set(ops, out);
    for (let at = 0; at < ops.length; at++) {
      const op = ops[at]!;
      const site = op.op === "record.get" ? siteAt(ops, at) : undefined;
      const holder = site ? holderAt(site) : op.op === "record.set" ? holderAt(op) : undefined;
      if (site && holder?.entries.has(site.key)) {
        const owner = ownerOf(site.type);
        const call: NeutralInstr = { op: "call", funcIdx: reader(holder, site) };
        out.push(tee(owner), op, ops[at + 1]!, get(owner), ops[site.end - 1]!, call);
        at = site.end;
      } else if (!site && holder) out.push({ op: "call", funcIdx: setter(holder) });
      else {
        const kept = op.op === "record.new" ? holders.filter(({ type }) => type === op.type) : [];
        for (const { entries } of kept) for (const _ of entries) out.push(objectNull(empty));
        out.push(rewriteChildren(op, rewrite));
      }
    }
    return out;
  };
  const body = rewrite(fn.body);
  return { ...fn, body, locals };
}

interface FieldReads extends Pick<Holder, "type" | "field"> {
  /** How often the program reads each key. */
  readonly keys: Map<number, number>;
}

function fieldReads(mod: Module, siteAt: SiteAt): Iterable<FieldReads> {
  const all = new Map<string, FieldReads>();
  const seen = new Set<NeutralInstr[]>();
  const visit = (ops: NeutralInstr[]): NeutralInstr[] => {
    if (seen.has(ops)) return ops;
    seen.add(ops);
    ops.forEach((op, at) => {
      rewriteChildren(op, visit);
      const site = op.op === "record.get" ? siteAt(ops, at) : undefined;
      if (!site) return;
      const { type, field, key } = site;
      const id = `${type}/${field}`;
      const { keys } = all.get(id) ?? all.set(id, { type, field, keys: new Map() }).get(id)!;
      keys.set(key, (keys.get(key) ?? 0) + 1);
    });
    return ops;
  };
  for (const { body } of mod.functions) visit(body);
  return all.values();
}

/**
 * The fields worth it: a property of a class of the program, read often, of a type without subtypes whose supertypes do
 * not have the field. Later passes still make structs of the runtime's own, with the fields that those have now.
 */
function holdersOf(mod: Module, { types: entries }: CallOperands, siteAt: SiteAt): Holder[] {
  const parentOf = (index: number) => {
    const { definition } = entries[index]!;
    const parent = definition.kind === "struct" ? definition.superTypeIdx : undefined;
    return parent !== undefined && parent >= 0 ? parent : undefined;
  };
  const parents = new Set(entries.map(({ typeIndex }) => parentOf(typeIndex)));
  const isOwnField = (type: number, field: number) => {
    const parent = parentOf(type);
    const definition = parent === undefined ? undefined : entries[parent]!.definition;
    return definition === undefined || (definition.kind === "struct" && field >= definition.fields.length);
  };
  const next = new Map<number, number>();
  const holders: Holder[] = [];
  for (const { type, field, keys } of fieldReads(mod, siteAt)) {
    const { definition } = entries[type]!;
    const total = [...keys.values()].reduce((sum, count) => sum + count, 0);
    if (total < MIN_READS || definition.kind !== "struct" || parents.has(type)) continue;
    if (!isPropertySlot(definition.fields[field]!.name) || !isOwnField(type, field)) continue;
    const start = next.get(type) ?? definition.fields.length;
    const chosen = [...keys].sort((one, other) => other[1] - one[1]).slice(0, MAX_KEYS);
    holders.push({ type, field, entries: new Map(chosen.map(([key], index) => [key, start + index])) });
    next.set(type, start + chosen.length);
  }
  return holders;
}

/**
 * The types, where each holder has a field for each entry. The field does not name the type of the entries: a
 * reference to a later type puts all types between the two in one group, and equal types of one group are different
 * types.
 */
function widened(types: readonly TypeDef[], holders: readonly Holder[]): TypeDef[] {
  let index = 0;
  const widen = <T extends TypeDef>(type: T): T => {
    const at = index++;
    const more = holders.filter((one) => one.type === at).flatMap(({ entries }) => [...entries]);
    if (more.length === 0 || type.kind !== "struct") return type;
    const fields = more.map(([key]) => ({ name: `[[Entry]]${key}`, type: { kind: "anyref" } as const, mutable: true }));
    return { ...type, fields: [...type.fields, ...fields] };
  };
  return types.map((type) => (type.kind === "rec" ? { ...type, types: type.types.map(widen) } : widen(type)));
}
