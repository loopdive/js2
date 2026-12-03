// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { absoluteFuncIndex } from "../../../emit/resolve-layout.js";
import type { Instr, TypeDef, ValType, WasmModule } from "../../../ir/types.js";
import { indexPhysicalTypes, planPhysicalTypeSection } from "../../../wasm/physical/type-layout.js";

const ANY: ValType = { kind: "anyref" };
const scalar = (t: ValType) => ["i32", "i64", "f32", "f64"].includes(t.kind);

/**
 * Intern physical rec groups structurally. A reference within the group is relative to its start;
 * a reference to an earlier group uses that member's canonical identity. Field names, scalar brands
 * and other producer metadata have no bearing on the Wasm type. Use the same interner for both models.
 */
function canonicalTypes(types: TypeDef[], groups: Map<string, number[]>, next: { id: number }): number[] {
  const table = indexPhysicalTypes(types);
  const ids: number[] = [];
  for (const { start, end } of planPhysicalTypeSection(table).groups) {
    const ref = (index: number) => (index >= start ? `r${index - start}` : ids[index]);
    const value = (type: ValType) =>
      type.kind === "ref" || type.kind === "ref_null" ? [type.kind, ref(type.typeIdx)] : type.kind;
    const members = table.entries.slice(start, end + 1).map(({ definition: d }) => {
      const t = d.kind === "sub" ? d.type : d;
      const parent = d.kind === "sub" ? d.superType : d.kind === "struct" ? d.superTypeIdx : null;
      const final = d.kind === "sub" ? d.final : d.kind === "struct" && d.superTypeIdx !== undefined ? !!d.final : true;
      const shape =
        t.kind === "func"
          ? [t.params.map(value), t.results.map(value)]
          : t.kind === "struct"
            ? t.fields.map((f) => [value(f.type), f.mutable])
            : [value(t.element), t.mutable];
      return [final, parent == null || parent < 0 ? null : ref(parent), t.kind, shape];
    });
    const key = JSON.stringify(members);
    let canonical = groups.get(key);
    if (!canonical) groups.set(key, (canonical = members.map(() => next.id++)));
    ids.push(...canonical);
  }
  return ids;
}

/** Project a closed Prepared Standalone module's extern carrier onto the GC hierarchy at emission.
 * The embedding only handles numbers or memory. An internal, unexported exception tag cannot be
 * supplied to Exception.getArg outside the module. Imported/exported tags and reference boundaries
 * keep the original model. Preserve producer-owned instructions and sharing between nested bodies.
 */
export function internalGcCarriers(mod: WasmModule): WasmModule {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return mod;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  const addressTaken = new Set<number>();
  const addr = (index: number) => addressTaken.add(mod.functions[absoluteFuncIndex(mod, index)]!.typeIdx);
  for (const { desc } of mod.exports) {
    switch (desc.kind) {
      case "memory":
        break;
      case "global":
        if (!scalar(mod.globals[desc.index]!.type)) return mod;
        break;
      case "func": {
        const index = mod.functions[absoluteFuncIndex(mod, desc.index)]!.typeIdx;
        const d = flat[index]!.definition,
          t = d.kind === "sub" ? d.type : d;
        if (t.kind !== "func" || !t.params.every(scalar) || !t.results.every(scalar)) return mod;
        publicTypes.add(index);
        break;
      }
      default:
        return mod;
    }
  }

  let eligible = true,
    conversions = 0;
  const value = (t: ValType): ValType => {
    if (t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)) eligible = false; // Preserve non-null extern signatures.
    return t.kind === "externref" ? ANY : t;
  };
  const definition = (t: TypeDef): TypeDef => {
    switch (t.kind) {
      case "func":
        return { ...t, params: t.params.map(value), results: t.results.map(value) };
      case "array":
        return { ...t, element: value(t.element) };
      case "struct":
        return { ...t, fields: t.fields.map((f) => ({ ...f, type: value(f.type) })) };
      case "sub":
        return { ...t, type: definition(t.type) as typeof t.type };
      case "rec":
        return { ...t, types: t.types.map(definition) };
    }
  };
  const types = mod.types.map(definition);
  if (!eligible) return mod;
  const memo = new WeakMap<Instr[], Instr[]>();
  function body(ops: Instr[]): Instr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: Instr[] = [];
    memo.set(ops, out);
    for (let op of ops) {
      if (op.op === "extern.convert_any" || op.op === "any.convert_extern") {
        conversions++;
        continue;
      }
      if ("blockType" in op && op.blockType.kind === "val")
        op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
      switch (op.op) {
        case "block":
        case "loop":
        case "try_table":
          op = { ...op, body: body(op.body) };
          break;
        case "if":
          op = { ...op, then: body(op.then), ...(op.else && { else: body(op.else) }) };
          break;
        case "try":
          op = {
            ...op,
            body: body(op.body),
            catches: op.catches.map((c) => ({ ...c, body: body(c.body) })),
            ...(op.catchAll && { catchAll: body(op.catchAll) }),
          };
          break;
        case "ref.func":
          addr(op.funcIdx);
          break;
        case "ref.null.extern":
          // eqref is a subtype of anyref and has the same null value; the model has a
          // dedicated ref.null.eq instruction with both binary and text encodings.
          op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          break;
        case "ref.null":
          if (op.typeIdx === -17) op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          else if (op.typeIdx === -14) op = { ...op, typeIdx: -15 };
          break;
        case "ref.cast":
        case "ref.cast_null":
        case "ref.test":
          // Signed Wasm abstract heap codes: extern -> any, noextern -> none.
          if (op.typeIdx === -17 || op.typeIdx === -14) op = { ...op, typeIdx: op.typeIdx - 1 };
          break;
      }
      out.push(op);
    }
    return out;
  }

  const functions = mod.functions.map((f) => ({
    ...f,
    locals: f.locals.map((l) => ({ ...l, type: value(l.type) })),
    body: body(f.body),
  }));
  const globals = mod.globals.map((g) => ({ ...g, type: value(g.type), init: body(g.init) }));
  const elements = mod.elements.map((e) => {
    e.funcIndices.forEach(addr);
    return { ...e, offset: body(e.offset) };
  });
  if (!eligible || !conversions) return mod;

  // If two types become interchangeable, a cast or indirect call could start succeeding.
  // Distinct direct-only function signatures can coalesce: no reference of either can reach such a test.
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next),
    after = canonicalTypes(types, groups, next);
  if ([...publicTypes].some((i) => before[i] !== after[i])) return mod;
  for (const i of addressTaken) {
    const d = flat[i]!.definition;
    if (d.kind === "sub" && d.superType !== null) addressTaken.add(d.superType);
  }
  const observable = new Set<number>();
  const original = new Map<number, number>();
  const collisions = new Set<number>();
  for (const [i, id] of after.entries()) {
    const d = flat[i]!.definition;
    if ((d.kind === "sub" ? d.type : d).kind !== "func" || addressTaken.has(i)) observable.add(id);
    if (original.has(id) && original.get(id) !== before[i]) collisions.add(id);
    original.set(id, before[i]!);
  }
  if ([...collisions].some((id) => observable.has(id))) return mod;
  return { ...mod, types, functions, globals, elements };
}
