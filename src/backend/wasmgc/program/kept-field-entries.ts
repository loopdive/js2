// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Reads such as `this.options.locations`, where a record of the program holds the object `options`: the record also
 * keeps the property entries that such reads found, so that the next read only loads. A store of the object forgets
 * them. An entry stays the property's own as long as its object lives: a deletion or an accessor only changes its flags.
 */
import {
  globalGet,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { checkedMap } from "./literal-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Module = PhysicalModuleStorage<NeutralInstr>;
const anyref: ValType = { kind: "anyref" };
const i32: ValType = { kind: "i32" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** `record.get`, a store and a load of the object, its key, the site's number, and the call that reads. */
interface Site {
  readonly type: number;
  readonly field: number;
  readonly key: number;
  readonly target: number;
  readonly end: number;
}

const MIN_READS = 8;
const MAX_KEYS = 16;

interface Holder {
  readonly type: number;
  readonly field: number;
  /** The field that keeps the entry of a key. */
  readonly entries: ReadonlyMap<number, number>;
}

export function keepFieldEntries<M extends Module>(mod: M, s: NativeReceiverSlots, readers: ReadonlySet<number>): M {
  const physical = (index: number) => physicalFunctionIndex(mod, index);
  const siteAt = (ops: readonly NeutralInstr[], at: number): Site | undefined => {
    const [read, save, load, key, ...rest] = ops.slice(at, at + 7);
    if (read?.op !== "record.get" || save?.op !== "local.set" || load?.op !== "local.get") return undefined;
    if (load.index !== save.index || key?.op !== "global.get") return undefined;
    const isTyped = rest[0]?.op === "object.as";
    const [number, call] = isTyped ? rest.slice(1) : rest;
    if (number?.op !== "i32.const" || call?.op !== "call" || !readers.has(physical(call.funcIdx))) return undefined;
    if (!literalPropertyKey(mod.globals[key.index], s.hashedString)) return undefined;
    const end = at + (isTyped ? 6 : 5);
    return { type: read.type, field: read.field, key: key.index, target: physical(call.funcIdx), end };
  };

  const holders = holdersOf(mod, s, siteAt);
  if (holders.length === 0) return mod;
  const holderAt = (type: number, field: number) => holders.find((one) => one.type === type && one.field === field);

  const entryTypes = indexPhysicalTypes(mod.types).entries;
  const structOf = (type: number) => entryTypes[type]!.definition as StructTypeDef;
  const signatures: TypeDef[] = [];
  const helpers: WasmFunction<NeutralInstr>[] = [];
  const add = (name: string, params: ValType[], results: ValType[], locals: ValType[], body: NeutralInstr[]) => {
    signatures.push({ kind: "func", params, results });
    const typeIdx = entryTypes.length + signatures.length - 1;
    const named = locals.map((type, index) => ({ name: `kept${index}`, type }));
    return mod.functions.length + helpers.push({ name, exported: false, typeIdx, locals: named, body }) - 1;
  };
  const memo = <K>(make: (key: K) => number) => {
    const made = new Map<string, number>();
    return (id: string, key: K) => made.get(id) ?? (made.set(id, make(key)), made.get(id)!);
  };

  const reader = memo(({ holder, site }: { holder: Holder; site: Site }) => {
    const { type, field, entries } = holder;
    const slot = entries.get(site.key)!;
    const isTest = resultOf(mod, entryTypes, site.target).kind === "i32";
    const [ENTRY, VALUE, MAP] = [2, 3, 4];
    const truth: NeutralInstr[] = isTest
      ? [
          tee(VALUE),
          { op: "object.is", type: s.fieldTest!.boolean },
          ifEmpty([
            get(VALUE),
            { op: "object.as", type: s.fieldTest!.boolean },
            recordGet(s.fieldTest!.boolean, 0),
            { op: "return" },
          ]),
          get(VALUE),
          { op: "call", funcIdx: s.fieldTest!.truth },
        ]
      : [];
    const bind: NeutralInstr[] = [
      get(ENTRY),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      miss,
      get(0),
      recordGet(type, field),
      set(VALUE),
      ...checkedMap(s, VALUE, MAP),
      get(0),
      get(VALUE),
      { op: "object.as", type: s.object },
      globalGet(site.key),
      { op: "call", funcIdx: s.findOwn },
      { op: "record.set", type, field: slot },
    ];
    return add(
      isTest ? "__test_kept_field" : "__read_kept_field",
      [nullableRef(type), i32],
      [isTest ? i32 : anyref],
      [nullableRef(s.propEntry), anyref, nullableRef(s.propMap)],
      [
        block([
          get(0),
          recordGet(type, slot),
          tee(VALUE),
          { op: "object.is_null" },
          miss,
          get(VALUE),
          { op: "object.as", type: s.propEntry },
          set(ENTRY),
          ...maskOwnDataEntryFlags(s.propEntry, ENTRY),
          miss,
          get(ENTRY),
          recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
          ...truth,
          { op: "return" },
        ]),
        block(bind),
        get(0),
        recordGet(type, field),
        globalGet(site.key),
        ...(paramOf(mod, entryTypes, site.target) ? [{ op: "object.as", type: s.hashedString } as NeutralInstr] : []),
        get(1),
        { op: "call", funcIdx: site.target },
      ],
    );
  });

  const setter = memo(({ type, field, entries }: Holder) =>
    add(
      "__set_kept_field",
      [nullableRef(type), structOf(type).fields[field]!.type],
      [],
      [],
      [
        get(0),
        get(1),
        { op: "record.set", type, field },
        ...[...entries.values()].flatMap((slot): NeutralInstr[] => [
          get(0),
          objectNull(s.propEntry),
          { op: "record.set", type, field: slot },
        ]),
      ],
    ),
  );

  const functions = mod.functions.map((fn) => {
    const signature = entryTypes[fn.typeIdx]!.definition;
    if (signature.kind !== "func") return fn;
    const locals = [...fn.locals];
    const owners = new Map<number, number>();
    const ownerOf = (type: number): number => {
      let local = owners.get(type);
      if (local === undefined) {
        local = signature.params.length + locals.push({ name: `holder${type}`, type: nullableRef(type) }) - 1;
        owners.set(type, local);
      }
      return local;
    };
    const seen = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const prior = seen.get(ops);
      if (prior) return prior;
      const out: NeutralInstr[] = [];
      seen.set(ops, out);
      for (let at = 0; at < ops.length; at++) {
        const op = ops[at]!;
        if (op.op === "record.get") {
          const site = siteAt(ops, at);
          const holder = site && holderAt(site.type, site.field);
          if (site && holder?.entries.has(site.key)) {
            const owner = ownerOf(site.type);
            const target = reader(`${site.type}/${site.field}/${site.key}/${site.target}`, { holder, site });
            out.push(tee(owner), op, ops[at + 1]!, get(owner), ops[site.end - 1]!, { op: "call", funcIdx: target });
            at = site.end;
            continue;
          }
        }
        if (op.op === "record.set") {
          const holder = holderAt(op.type, op.field);
          if (holder) {
            out.push({ op: "call", funcIdx: setter(`${op.type}/${op.field}`, holder) });
            continue;
          }
        }
        if (op.op === "record.new")
          for (const { type, entries } of holders)
            if (type === op.type) for (const _ of entries) out.push(objectNull(s.propEntry));
        out.push(rewriteChildren(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return { ...fn, body, locals };
  });
  const types = widened(mod.types, holders);
  return { ...mod, functions: [...functions, ...helpers], types: [...types, ...signatures] };
}

const signatureOf = (mod: Module, types: ReturnType<typeof indexPhysicalTypes>["entries"], index: number) => {
  const imported = mod.imports.filter(({ desc }) => desc.kind === "func").length;
  const definition = types[mod.functions[index - imported]!.typeIdx]!.definition;
  if (definition.kind !== "func") throw new Error("kept-field-entries: a reader without a signature");
  return definition;
};
const resultOf = (mod: Module, types: ReturnType<typeof indexPhysicalTypes>["entries"], index: number) =>
  signatureOf(mod, types, index).results[0]!;
/** Whether the reader takes a hashed string as the key. */
const paramOf = (mod: Module, types: ReturnType<typeof indexPhysicalTypes>["entries"], index: number) =>
  signatureOf(mod, types, index).params[1]!.kind !== "anyref";

/** The fields worth it: read often, of a type without subtypes whose supertypes do not have the field. */
function holdersOf(
  mod: Module,
  s: NativeReceiverSlots,
  siteAt: (ops: readonly NeutralInstr[], at: number) => Site | undefined,
): Holder[] {
  const counts = new Map<string, { type: number; field: number; keys: Map<number, number> }>();
  for (const fn of mod.functions) {
    const seen = new Set<NeutralInstr[]>();
    const visit = (ops: NeutralInstr[]): NeutralInstr[] => {
      if (seen.has(ops)) return ops;
      seen.add(ops);
      ops.forEach((op, at) => {
        rewriteChildren(op, visit);
        const site = op.op === "record.get" ? siteAt(ops, at) : undefined;
        if (!site) return;
        const id = `${site.type}/${site.field}`;
        const group = counts.get(id) ?? { type: site.type, field: site.field, keys: new Map<number, number>() };
        counts.set(id, group);
        group.keys.set(site.key, (group.keys.get(site.key) ?? 0) + 1);
      });
      return ops;
    };
    visit(fn.body);
  }
  const { entries } = indexPhysicalTypes(mod.types);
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
  for (const { type, field, keys } of counts.values()) {
    const { definition } = entries[type]!;
    const total = [...keys.values()].reduce((sum, count) => sum + count, 0);
    if (total < MIN_READS || definition.kind !== "struct" || parents.has(type)) continue;
    if (!isOwnField(type, field)) continue;
    const start = next.get(type) ?? definition.fields.length;
    const chosen = [...keys].sort((one, other) => other[1] - one[1]).slice(0, MAX_KEYS);
    holders.push({ type, field, entries: new Map(chosen.map(([key], index) => [key, start + index])) });
    next.set(type, start + chosen.length);
  }
  return holders;
}

/**
 * The types, where each holder has a field for each entry. It does not name the type of the entries: a reference to a
 * later type puts all types between the two in one group, and equal types of one group are different types.
 */
function widened(types: readonly TypeDef[], holders: readonly Holder[]): TypeDef[] {
  let index = 0;
  const widen = <T extends TypeDef>(type: T): T => {
    const at = index++;
    const more = holders.filter((one) => one.type === at).flatMap(({ entries }) => [...entries]);
    if (more.length === 0 || type.kind !== "struct") return type;
    const fields = more.map(([key]) => ({ name: `[[Entry]]${key}`, type: anyref, mutable: true }));
    return { ...type, fields: [...type.fields, ...fields] };
  };
  return types.map((type) => (type.kind === "rec" ? { ...type, types: type.types.map(widen) } : widen(type)));
}
