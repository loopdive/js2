// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { LoweredInstr, MethodTag, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes, supertypeOf } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { projectClosedEqref } from "./closed-eqref.js";

type Entries = ReturnType<typeof indexPhysicalTypes>["entries"];

const ARGUMENTS = new Set<string>(["local.get", "global.get", "i32.const", "object.null"]);

/** What the type test in `row` and the test of the tag behind it ask for, where a miss of either ends in the same way. */
function guardAt(
  code: PackedCode,
  row: number,
  start: number,
  end: number,
): (MethodTag & { local: number }) | undefined {
  if (row === start || row + 8 >= end || code.name(row) !== "object.is" || code.isMarked(row, "nullable"))
    return undefined;
  const type = code.word(row, 0);
  const [first, miss] = [row - 1, row + 2];
  if (!code.is(first, "local.get") && !code.is(first, "local.tee")) return undefined;
  const local = code.word(first, 0);
  return code.is(row + 1, "i32.eqz") &&
    code.is(miss, "br_if") &&
    code.is(row + 3, "local.get", local) &&
    code.is(row + 4, "object.as", type) &&
    !code.isMarked(row + 4, "nullable") &&
    code.is(row + 5, "record.get", type) &&
    code.is(row + 6, "i32.const") &&
    code.is(row + 7, "i32.ne") &&
    code.is(row + 8, "br_if", code.word(miss, 0))
    ? { type, field: code.word(row + 5, 1), tag: code.word(row + 6, 0), local }
    : undefined;
}

/** The {@link MethodTag} of an allocation. One of another type is of no use: a pass has changed the allocation since. */
const tagOf = (op: LoweredInstr | undefined): MethodTag | undefined =>
  op?.op === "record.new" && op.methodTag?.type === op.type ? op.methodTag : undefined;

/** The field of a type of method objects that holds the tag. */
function tagField(entries: Entries, type: number): number | undefined {
  const d = entries[type]?.definition;
  if (d?.kind !== "sub" || !d.final || d.type.kind !== "struct" || d.superType === null) return undefined;
  const field = d.type.fields.at(-1);
  return field && !field.mutable && field.type.kind === "i32" ? d.type.fields.length - 1 : undefined;
}

/**
 * A successful tag check proves the immediately reloaded method has the carrier type. Omit its cast only when it cannot
 * trap and the callee never reads the environment. The miss path still receives the actual closure.
 */
function unusedEnvironment(mod: PackedStorage, entries: Entries, ids: readonly number[]) {
  const { code } = mod;
  const reads = new Map<number, boolean>();
  function accepts(carrier: number, target: number): boolean {
    while (carrier >= 0 && ids[carrier] !== undefined) {
      if (ids[carrier] === ids[target]) return true;
      const parent = supertypeOf(entries[carrier]?.definition);
      if (parent == null || parent >= carrier) break;
      carrier = parent;
    }
    return false;
  }
  /** The type of the environment that the rows from `start` on load and cast for a call that does not read it. */
  return (start: number, end: number, { type: carrier, local }: { type: number; local: number }) => {
    if (start + 1 >= end || !code.is(start, "local.get", local) || !code.is(start + 1, "object.as")) return;
    const cast = code.word(start + 1, 0);
    if (code.isMarked(start + 1, "nullable") || !accepts(carrier, cast)) return;
    // Each instruction between the environment and call must push exactly
    // one argument without consuming or observing earlier stack entries.
    let call = start + 2;
    while (call < end && ARGUMENTS.has(code.name(call))) call++;
    const callee = call < end ? code.callee(call) : undefined;
    if (callee === undefined) return;
    const index = physicalFunctionIndex(mod, callee);
    const fn = mod.functions[index]!;
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.params.length !== call - start - 1) return;
    const self = sig.params[0];
    if (self?.kind !== "ref_null" || ids[self.typeIdx] !== ids[cast]) return;
    let isRead = reads.get(index);
    if (isRead === undefined) reads.set(index, (isRead = code.some(fn.list, (row) => code.is(row, "local.get", 0))));
    return isRead ? undefined : self.typeIdx;
  };
}

/** The method objects of a module and the tests for one. */
interface Methods {
  /** By type, the tags that guards ask for, in the order of the guards. */
  readonly guarded: ReadonlyMap<number, ReadonlySet<number>>;
  /** By type, the tags of the objects that the module makes. */
  readonly allocated: ReadonlyMap<number, ReadonlySet<number>>;
  /** Types with an allocation that does not say which method it is for. */
  readonly unsafe: ReadonlySet<number>;
}

function collectMethods({ code, functions, globals }: PackedStorage, entries: Entries): Methods {
  const guarded = new Map<number, Set<number>>();
  const allocated = new Map<number, Set<number>>();
  const unsafe = new Set<number>();
  const allocates = (type: number, made: MethodTag | undefined, tag: number | undefined) => {
    if (!made || made.tag !== tag || made.field !== tagField(entries, type)) unsafe.add(type);
    else allocated.set(type, (allocated.get(type) ?? new Set()).add(made.tag));
  };
  for (const { init } of globals)
    for (const [at, op] of init.entries()) {
      const before = init[at - 1];
      if (op.op === "record.new") allocates(op.type, tagOf(op), before?.op === "i32.const" ? before.value : undefined);
    }
  const concerns = code.holding((row) => code.is(row, "record.new") || code.is(row, "object.is"));
  const visited = new Set<number>();
  // The order in which guards are found is the order of the new types.
  const pending = functions.map(({ list }) => list);
  while (pending.length) {
    const list = pending.pop()!;
    if (visited.has(list) || !concerns(list)) continue;
    visited.add(list);
    const [start, end] = [code.start(list), code.end(list)];
    for (let row = start; row < end; row++) {
      for (const inner of code.nestedIn(row)) if (!visited.has(inner)) pending.push(inner);
      if (code.is(row, "record.new")) {
        const hasTag = row > start && code.is(row - 1, "i32.const");
        allocates(code.word(row, 0), tagOf(code.part(row)), hasTag ? code.word(row - 1, 0) : undefined);
        continue;
      }
      const guard = guardAt(code, row, start, end);
      if (!guard || guard.field !== tagField(entries, guard.type)) continue;
      guarded.set(guard.type, (guarded.get(guard.type) ?? new Set()).add(guard.tag));
    }
  }
  return { guarded, allocated, unsafe };
}

/**
 * The types of `mod` with a subtype for each method that a guard asks for, and the canonical numbers of them all.
 * Nothing where one of them would be the same type as another.
 */
function withSubtypes(mod: PackedStorage, entries: Entries, { guarded, allocated, unsafe }: Methods) {
  // Several source closure types can canonicalize to the same parent. A
  // guard on any such spelling accepts every producer in that class.
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next);
  const classes = new Map<number, number[]>();
  for (const [index, id] of before.entries()) {
    const aliases = classes.get(id) ?? [];
    aliases.push(index);
    classes.set(id, aliases);
  }
  const subtypes = new Map<number, ReadonlyMap<number, number>>();
  const types = [...mod.types],
    members: TypeDef[] = [];
  for (const aliases of classes.values()) {
    const sites = aliases.filter((index) => guarded.has(index));
    if (
      !sites.length ||
      aliases.some(
        (index) =>
          unsafe.has(index) || entries[index]!.memberIndex !== undefined || tagField(entries, index) === undefined,
      )
    )
      continue;
    const index = sites[0]!,
      def = entries[index]!.definition;
    if (def.kind !== "sub") continue;
    const codes = new Map<number, number>();
    for (const site of sites)
      for (const tag of guarded.get(site)!) {
        if (codes.has(tag) || !aliases.some((alias) => allocated.get(alias)?.has(tag))) continue;
        codes.set(tag, entries.length + members.length);
        members.push({ ...def, name: def.name + "_" + index + "_" + tag, superType: index });
      }
    if (!codes.size) continue;
    for (const alias of aliases) {
      const entry = entries[alias]!;
      if (entry.definition.kind !== "sub") return undefined;
      types[entry.recordIndex] = { ...entry.definition, final: false };
      subtypes.set(alias, codes);
    }
  }
  if (!members.length) return undefined;
  // Rec-group member positions distinguish same-layout siblings. Existing
  // type equivalence must be preserved in both directions. No existing ABI
  // may refer to a changed private parent.
  types.push({ kind: "rec", types: members });
  const after = canonicalTypes(types, groups, next);
  const forward = new Map<number, number>(),
    reverse = new Map<number, number>();
  for (const [i, old] of before.entries()) {
    const id = after[i]!;
    if ((forward.has(old) && forward.get(old) !== id) || (reverse.has(id) && reverse.get(id) !== old)) return undefined;
    if (old !== id && types[entries[i]!.recordIndex] === mod.types[entries[i]!.recordIndex]) return undefined;
    forward.set(old, id);
    reverse.set(id, old);
  }
  const fresh = new Set(after.slice(before.length));
  if (fresh.size !== members.length || [...fresh].some((id) => reverse.has(id))) return undefined;
  return { types, ids: after, subtypes };
}

/**
 * Lets each guard in `list` test for the subtype. Answers what is left of the list without the tests of tags and without
 * the load of an environment that no one reads, if it has any.
 */
function subtypeGuards(
  code: PackedCode,
  list: number,
  subtypeOf: (tag: MethodTag | undefined) => number | undefined,
  unused: ReturnType<typeof unusedEnvironment>,
): CodeEntry[] | undefined {
  const [start, end] = [code.start(list), code.end(list)];
  const out: CodeEntry[] = [];
  for (let row = start; row < end; row++) {
    out.push(row);
    const guard = guardAt(code, row, start, end);
    const subtype = subtypeOf(guard ?? tagOf(code.part(row)));
    if (subtype === undefined) continue;
    code.setWord(row, 0, subtype);
    if (!guard) continue;
    out.push(row + 1, row + 2);
    row += 8;
    const type = unused(row + 1, end, guard);
    if (type === undefined) continue;
    out.push({ op: "object.null", type });
    row += 2;
  }
  return out.length < end - start ? out : undefined;
}

/**
 * Gives each method that a guard asks for a type of its own, so that one test of the type answers for the tag as well.
 *
 * A closed projection excludes incoming foreign references. Keep the tag for polymorphic readers and only collapse
 * adjacent guards with the same miss. It changes the code it gets.
 */
export function projectMethodSubtypes<M extends PhysicalModuleStorage<NeutralInstr>>(input: Packed<M>): Packed<M> {
  const mod = projectClosedEqref(input);
  if (mod === input) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const methods = collectMethods(mod, entries);
  const next = methods.guarded.size ? withSubtypes(mod, entries, methods) : undefined;
  if (!next) return mod;
  const { code } = mod;
  const subtypeOf = (tag: MethodTag | undefined) => {
    if (!tag || tag.field !== tagField(entries, tag.type)) return undefined;
    return next.subtypes.get(tag.type)?.get(tag.tag);
  };
  const unused = unusedEnvironment(mod, entries, next.ids);
  // `unused` asks for the code before, so no list changes until all are known.
  const shorter = Array.from({ length: code.lists }, (_, list) => subtypeGuards(code, list, subtypeOf, unused));
  for (const [list, rows] of shorter.entries()) if (rows) code.rewrite(list, rows);
  const withSubtype = (op: NeutralInstr): NeutralInstr => {
    const type = subtypeOf(tagOf(op));
    return type === undefined ? op : ({ ...op, type } as NeutralInstr);
  };
  const globals = mod.globals.map((global) => ({ ...global, init: global.init.map(withSubtype) }));
  return { ...mod, types: next.types, globals };
}
