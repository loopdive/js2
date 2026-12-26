// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { containsAny } from "../../../wasm/physical/body-contents.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rewriteChildren, walkChildren, walkInstructionDag, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, supertypeOf } from "../../../wasm/physical/type-layout.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { privateMethodTag } from "./guarded-prototype-methods.js";
import { projectClosedEqref } from "./closed-eqref.js";

function guard(ops: NeutralInstr[], i: number) {
  const test = ops[i];
  if (test?.op !== "object.is" || test.nullable) return;
  const first = ops[i - 1],
    miss = ops[i + 2],
    again = ops[i + 3],
    cast = ops[i + 4],
    read = ops[i + 5],
    tag = ops[i + 6],
    wrong = ops[i + 8];
  if (
    (first?.op === "local.get" || first?.op === "local.tee") &&
    ops[i + 1]?.op === "i32.eqz" &&
    miss?.op === "br_if" &&
    again?.op === "local.get" &&
    again.index === first.index &&
    cast?.op === "object.as" &&
    !cast.nullable &&
    cast.type === test.type &&
    read?.op === "record.get" &&
    read.type === test.type &&
    tag?.op === "i32.const" &&
    ops[i + 7]?.op === "i32.ne" &&
    wrong?.op === "br_if" &&
    wrong.depth === miss.depth
  )
    return { type: test.type, field: read.field, tag: tag.value, local: first.index };
}

// A successful tag check proves the immediately reloaded method has the
// carrier type. Omit its cast only when it cannot trap and the callee never
// reads the environment. The miss path still receives the actual closure.
function unusedEnvironment(
  mod: PhysicalModuleStorage<NeutralInstr>,
  entries: ReturnType<typeof indexPhysicalTypes>["entries"],
  ids: readonly number[],
) {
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
  return (ops: NeutralInstr[], start: number, carrier: number, local: number) => {
    const load = ops[start],
      cast = ops[start + 1];
    if (
      load?.op !== "local.get" ||
      load.index !== local ||
      cast?.op !== "object.as" ||
      cast.nullable ||
      !accepts(carrier, cast.type)
    )
      return;
    // Each instruction between the environment and call must push exactly
    // one argument without consuming or observing earlier stack entries.
    for (let j = start + 2; j < ops.length; j++) {
      const arg = ops[j]!;
      if (arg.op === "local.get" || arg.op === "global.get" || arg.op === "i32.const" || arg.op === "object.null")
        continue;
      if (arg.op !== "call") return;
      const index = physicalFunctionIndex(mod, arg.funcIdx);
      const fn = mod.functions[index]!;
      const sig = entries[fn.typeIdx]?.definition;
      if (sig?.kind !== "func" || sig.params.length !== j - start - 1) return;
      const self = sig.params[0];
      if (self?.kind !== "ref_null" || ids[self.typeIdx] !== ids[cast.type]) return;
      if (!reads.has(index)) {
        let used = false;
        walkInstructionDag(fn.body, (op) => {
          if (op.op === "local.get" && op.index === 0) used = true;
        });
        reads.set(index, used);
      }
      return reads.get(index) ? undefined : self.typeIdx;
    }
  };
}

/** Whether a body can make a method object with its tag or test for one. */
const tagsMethods = (body: NeutralInstr[]) => containsAny(body, "record.new", "object.is");

// A closed projection excludes incoming foreign references. Keep the tag for
// polymorphic readers and only collapse adjacent guards with the same miss.
export function projectMethodSubtypes<M extends PhysicalModuleStorage<NeutralInstr>>(input: M): M {
  const mod = projectClosedEqref(input);
  if (mod === input) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const pending = [
    ...mod.functions.map((f) => f.body).filter(tagsMethods),
    ...mod.globals.map((g) => g.init),
    ...mod.elements.map((e) => e.offset),
  ];
  const visited = new Set<NeutralInstr[]>();
  const children = new Map<number, Map<number, number>>();
  const allocated = new Map<number, Set<number>>();
  const unsafe = new Set<number>();
  const inspect = (child: NeutralInstr[]) => {
    if (!visited.has(child)) pending.push(child);
  };
  while (pending.length) {
    const ops = pending.pop()!;
    if (visited.has(ops)) continue;
    visited.add(ops);
    for (const [i, op] of ops.entries()) {
      walkChildren(op, inspect);
      if (op.op === "record.new") {
        const tag = privateMethodTag(op),
          value = ops[i - 1];
        if (
          !tag ||
          tag.type !== op.type ||
          value?.op !== "i32.const" ||
          value.value !== tag.tag ||
          tag.field !== lastField(op.type)
        )
          unsafe.add(op.type);
        else {
          const codes = allocated.get(tag.type) ?? new Set<number>();
          codes.add(tag.tag);
          allocated.set(tag.type, codes);
        }
      } else if (op.op === "object.is") {
        const match = guard(ops, i);
        if (!match || match.field !== lastField(match.type)) continue;
        const codes = children.get(match.type) ?? new Map<number, number>();
        codes.set(match.tag, -1);
        children.set(match.type, codes);
      }
    }
  }
  function lastField(index: number) {
    const d = entries[index]?.definition;
    if (d?.kind !== "sub" || !d.final || d.type.kind !== "struct" || d.superType === null) return;
    const field = d.type.fields.at(-1);
    if (field && !field.mutable && field.type.kind === "i32") return d.type.fields.length - 1;
  }
  if (!children.size) return mod;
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
  const types = [...mod.types],
    members: TypeDef[] = [];
  for (const aliases of classes.values()) {
    const sites = aliases.filter((index) => children.has(index));
    if (
      !sites.length ||
      aliases.some(
        (index) => unsafe.has(index) || entries[index]!.memberIndex !== undefined || lastField(index) === undefined,
      )
    )
      continue;
    const index = sites[0]!,
      def = entries[index]!.definition;
    if (def.kind !== "sub") continue;
    const codes = new Map<number, number>();
    for (const site of sites)
      for (const tag of children.get(site)!.keys()) {
        if (codes.has(tag) || !aliases.some((alias) => allocated.get(alias)?.has(tag))) continue;
        codes.set(tag, entries.length + members.length);
        members.push({ ...def, name: def.name + "_" + index + "_" + tag, superType: index });
      }
    if (!codes.size) continue;
    for (const alias of aliases) {
      const entry = entries[alias]!;
      if (entry.definition.kind !== "sub") return mod;
      types[entry.recordIndex] = { ...entry.definition, final: false };
      children.set(alias, codes);
    }
  }
  if (!members.length) return mod;
  // Rec-group member positions distinguish same-layout siblings. Existing
  // type equivalence must be preserved in both directions. No existing ABI
  // may refer to a changed private parent.
  types.push({ kind: "rec", types: members });
  const after = canonicalTypes(types, groups, next);
  const forward = new Map<number, number>(),
    reverse = new Map<number, number>();
  for (const [i, old] of before.entries()) {
    const id = after[i]!;
    if ((forward.has(old) && forward.get(old) !== id) || (reverse.has(id) && reverse.get(id) !== old)) return mod;
    if (old !== id && types[entries[i]!.recordIndex] === mod.types[entries[i]!.recordIndex]) return mod;
    forward.set(old, id);
    reverse.set(id, old);
  }
  const fresh = new Set(after.slice(before.length));
  if (fresh.size !== members.length || [...fresh].some((id) => reverse.has(id))) return mod;
  const unused = unusedEnvironment(mod, entries, after);
  const cache = new Map<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const prior = cache.get(ops);
    if (prior) return prior;
    const result: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === "record.new" || (op.op === "object.is" && !op.nullable)) {
        const checked = op.op === "object.is" ? guard(ops, i) : undefined;
        const match = op.op === "record.new" ? privateMethodTag(op) : checked;
        const child =
          match && match.field === lastField(match.type) ? children.get(match.type)?.get(match.tag) : undefined;
        if (child !== undefined && child >= 0) {
          result.push({ ...op, type: child });
          if (op.op === "object.is") {
            result.push(ops[i + 1]!, ops[i + 2]!);
            i += 8;
            if (checked) {
              const typeIdx = unused(ops, i + 1, checked.type, checked.local);
              if (typeIdx !== undefined) {
                result.push({ op: "object.null", type: typeIdx });
                i += 2;
              }
            }
          }
          continue;
        }
      }
      result.push(rewriteChildren(op, rewrite));
    }
    cache.set(ops, result);
    return result;
  }
  return {
    ...mod,
    types,
    functions: mod.functions.map((f) => (tagsMethods(f.body) ? withBody(f, rewrite(f.body)) : f)),
    globals: mod.globals.map((g) => ({ ...g, init: rewrite(g.init) })),
    elements: mod.elements.map((e) => ({ ...e, offset: rewrite(e.offset) })),
  };
}
