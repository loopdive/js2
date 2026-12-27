// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rewriteChildren, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, type PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { specializeReceiverOwnWrites, type ReceiverOwnSetter } from "./receiver-writes.js";
import { codeRows, LOCAL_WRITES, mayContain, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

/** All that names the type of a sequence. The guarded code of an owner stands in one list with such an access. */
const SEQUENCES = seek([
  "sequence.new",
  "sequence.new_default",
  "sequence.new_fixed",
  "sequence.get",
  "sequence.get_unsigned",
  "sequence.set",
  "sequence.get_lanes",
  "sequence.set_lanes",
  "sequence.copy",
  "sequence.fill",
  "sequence.scan",
  "sequence.matches",
]);

const INDEXED_AND_CALLS = seek(["call", "return_call", "function.value", "sequence.get", "sequence.set"]);

const empty = { kind: "empty" } as const;
const i32 = { kind: "i32" } as const;
const maxFields = 384;
const chunkBits = 5;
const chunkSize = 1 << chunkBits;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body });

/** Every arm returns from the private helper. An invalid index takes the
 * default trap, just as sequence.get or sequence.set would. */
function select(index: NeutralInstr[], arms: NeutralInstr[][]): NeutralInstr[] {
  let dispatch: NeutralInstr[] = [
    ...index,
    { op: "br_table", targets: arms.map((_, i) => i), defaultDepth: arms.length },
  ];
  for (const arm of arms) dispatch = [block(dispatch), ...arm];
  return [block(dispatch), { op: "unreachable" }];
}

/** Physical subtyping is ordered. Resolve inherited fields as well as direct extensions. */
export function objectSubclasses(types: readonly PhysicalTypeEntry[], object: number) {
  const subclasses = new Set<number>();
  for (const { typeIndex, definition } of types) {
    const parent =
      definition.kind === "sub" ? definition.superType : definition.kind === "struct" ? definition.superTypeIdx : null;
    if (parent === object || (typeof parent === "number" && subclasses.has(parent))) subclasses.add(typeIndex);
  }
  return subclasses;
}

export interface ReceiverFieldOwner {
  marker: number;
  object: number;
  stores: WeakMap<NeutralInstr, NeutralInstr[]>;
  guards?: WeakMap<NeutralInstr, { original: NeutralInstr[]; typed: NeutralInstr[] }>;
}

// Dynamic binders take an index argument. Trace it through private forwarding
// calls (including specialized setters) back to constant slots. An exported,
// reassigned or indirectly callable parameter cannot prove disjointness.
function privateIndices(
  mod: PhysicalModuleStorage<NeutralInstr>,
  view: number,
  check: (slot: number) => boolean,
  needed: (
    op: "sequence.get" | "sequence.set",
    index: NeutralInstr | undefined,
    value: NeutralInstr | undefined,
  ) => boolean,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const pending = new Map<string, [number, number]>();
  const callers = new Map<number, { caller: number; ops: NeutralInstr[]; at: number }[]>();
  const exposed = new Set<number>();
  const resolve = (id: number) => physicalFunctionIndex(mod, id);
  if (mod.imports.some((i) => i.desc.kind === "func")) return false;
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(resolve(desc.index));
  for (const elem of mod.elements) for (const id of elem.funcIndices) exposed.add(resolve(id));
  for (const id of mod.declaredFuncRefs) exposed.add(resolve(id));
  for (const g of mod.globals)
    for (const op of g.init) if (op.op === "function.value") exposed.add(resolve(op.function));
  function disjoint(fn: number, arg: NeutralInstr | undefined) {
    if (arg?.op === "i32.const") return check(arg.value >>> 0);
    if (arg?.op !== "local.get") return false;
    pending.set(fn + "/" + arg.index, [fn, arg.index]);
    return true;
  }
  let safe = true;
  for (const [caller, fn] of mod.functions.entries()) {
    for (const row of rowsOf(fn.body, INDEXED_AND_CALLS)) {
      const { ops, i, op } = siteAt(row);
      if (op.op === "function.value") exposed.add(resolve(op.function));
      if (op.op === "call" || op.op === "return_call") {
        const target = resolve(op.funcIdx);
        let sites = callers.get(target);
        if (!sites) callers.set(target, (sites = []));
        sites.push({ caller, ops, at: i });
      }
      if ((op.op === "sequence.get" || op.op === "sequence.set") && op.type === view) {
        const write = op.op === "sequence.set";
        const value = write ? ops[i - 1] : undefined;
        const width = value?.op === "object.non_null" ? 2 : 1;
        const index = ops[i - (write ? width + 1 : 1)];
        if (!needed(op.op, index, value)) continue;
        if ((write && !valuePush(ops[i - width])) || !disjoint(caller, index)) safe = false;
      }
    }
    if (!safe) return false;
  }
  // Map iteration includes newly discovered forwarding parameters.
  for (const [target, index] of pending.values()) {
    const fn = mod.functions[target]!;
    const sig = types[fn.typeIdx]?.definition;
    if (exposed.has(target) || fn.exported || sig?.kind !== "func" || sig.params[index]?.kind !== "i32") return false;
    if (rowsOf(fn.body, LOCAL_WRITES).some((row) => codeRows().operand[row] === index)) return false;
    for (const { caller, ops, at } of callers.get(target) ?? []) {
      const pos = at - sig.params.length + index;
      for (let j = pos + 1; j < at; j++) if (!valuePush(ops[j]) && ops[j]?.op !== "i32.const") return false;
      if (!disjoint(caller, ops[pos])) return false;
    }
  }
  return true;
}

const valuePush = (op: NeutralInstr | undefined) =>
  op?.op === "local.get" || op?.op === "global.get" || op?.op === "object.null";

function access(
  typeIdx: number,
  size: number,
  write: boolean,
  owners: ReadonlyMap<number, ReceiverFieldOwner>,
  nonNull: (slot: number) => boolean,
): NeutralInstr[] {
  const chunks: NeutralInstr[][] = [];
  for (let first = 0; first < size; first += chunkSize) {
    const arms = Array.from({ length: Math.min(size - first, chunkSize) }, (_, i): NeutralInstr[] =>
      owners.has(first + i)
        ? [{ op: "unreachable" }]
        : [
            get(0),
            ...(write ? [get(2), ...(nonNull(first + i) ? [{ op: "object.non_null" } as const] : [])] : []),
            { op: write ? "record.set" : "record.get", type: typeIdx, field: first + i },
            { op: "return" },
          ],
    );
    chunks.push(select([get(1), n(chunkSize - 1), { op: "i32.and" }], arms));
  }
  return select([get(1), n(chunkBits), { op: "i32.shr_u" }], chunks);
}

/** Change only the physical type reserved for the private receiver view.
 * Method receiver fields, private argument types and locals already refer to it.
 * The ordinary property table and module binding storage have other indices. */
export function lowerReceiverFieldStorage<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  view: number,
  sentinel: number,
  size: number,
  ownSetter?: ReceiverOwnSetter,
  nestedSlots = 0,
  candidate?: ReceiverFieldOwner,
  batch?: ReceiverFieldOwner,
): M {
  // The receiver layout can reserve 13 nested/store fields and up to four
  // further scanner proof markers, after the existing private fields.
  if (size < 1 || size > maxFields + Math.min(nestedSlots, 17)) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const type = types[view];
  const definition = type?.definition;
  const array = definition?.kind === "sub" && definition.superType === null ? definition.type : definition;
  if (
    !type ||
    array?.kind !== "array" ||
    type.memberIndex !== undefined ||
    !array.mutable ||
    array.element.kind !== "ref_null"
  )
    return mod;
  const element = array.element;
  const seed = mod.globals[sentinel];
  if (seed?.mutable !== false || seed.type.kind !== "ref" || seed.type.typeIdx !== element.typeIdx) return mod;

  const planned = ownSetter === undefined ? mod : specializeReceiverOwnWrites(mod, ownSetter, size);
  const owners = new Map<number, ReceiverFieldOwner>();
  for (const owner of [candidate, batch])
    if (owner && owner.object < view && owner.marker >= 0 && owner.marker < size) owners.set(owner.marker, owner);
  if (
    owners.size &&
    !privateIndices(
      planned,
      view,
      (slot) => !owners.has(slot),
      (_op, index) => index?.op !== "i32.const" || !owners.has(index.value),
    )
  ) {
    if (batch && candidate)
      return lowerReceiverFieldStorage(mod, view, sentinel, size, ownSetter, nestedSlots, candidate);
    owners.clear();
  }
  const nullableSlots = new Set<number>();
  const knownNonNull = (value: NeutralInstr | undefined) =>
    value?.op === "object.non_null" ||
    value?.op === "record.new" ||
    (value?.op === "global.get" && mod.globals[value.index]?.type.kind === "ref");
  const typed = privateIndices(
    planned,
    view,
    (slot) => {
      nullableSlots.add(slot);
      return true;
    },
    (op, _index, value) => op === "sequence.set" && !knownNonNull(value),
  );
  const nonNull = (slot: number) => typed && !nullableSlots.has(slot);
  const initial = (i: number): NeutralInstr => {
    const owner = owners.get(i);
    return owner ? { op: "object.null", type: owner.object } : seedValue;
  };
  const helperTypes: FuncTypeDef[] = [];
  const helpers: WasmFunction<NeutralInstr>[] = [];
  const indices = new Map<string, number>();
  const reference = { kind: "ref_null", typeIdx: view } as const;
  const seedValue: NeutralInstr = { op: "global.get", index: sentinel };
  const helper = (kind: "get" | "set" | "clear", signature: FuncTypeDef, emit: () => NeutralInstr[]): NeutralInstr => {
    let funcIdx = indices.get(kind);
    if (funcIdx === undefined) {
      const typeIdx = types.length + helperTypes.length;
      helperTypes.push(signature);
      funcIdx = planned.functions.length + helpers.length;
      helpers.push({ name: "__receiver_fields_" + kind, typeIdx, exported: false, locals: [], body: emit() });
      indices.set(kind, funcIdx);
    }
    return { op: "call", funcIdx };
  };
  const fieldAccess = (write: boolean) =>
    helper(
      write ? "set" : "get",
      { kind: "func", params: write ? [reference, i32, element] : [reference, i32], results: write ? [] : [element] },
      () => access(view, size, write, owners, nonNull),
    );
  const clear = () =>
    helper("clear", { kind: "func", params: [reference], results: [] }, () =>
      Array.from({ length: size }, (_, fieldIdx): NeutralInstr[] => [
        get(0),
        initial(fieldIdx),
        { op: "record.set", type: view, field: fieldIdx },
      ]).flat(),
    );

  const constValue = (op: NeutralInstr | undefined, value: number) => op?.op === "i32.const" && op.value === value;
  const isSeed = (op: NeutralInstr | undefined) => op?.op === "global.get" && op.index === sentinel;
  const fieldIndex = (op: NeutralInstr | undefined) =>
    op?.op === "i32.const" && op.value >= 0 && op.value < size ? op.value : undefined;
  // A non-constant value always keeps its original evaluation. The helper
  // takes exactly the same receiver, index and descriptor from the stack.
  let unsafeMarker = false;
  let unsupported = false;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(root: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(root, SEQUENCES)) return root;
    const pending = [root];
    while (pending.length) {
      const ops = pending.at(-1)!;
      if (memo.has(ops)) {
        pending.pop();
        continue;
      }
      const missing = new Set<NeutralInstr[]>();
      for (const op of ops)
        walkChildren(op, (child) => {
          if (!memo.has(child) && mayContain(child, SEQUENCES)) missing.add(child);
        });
      if (missing.size) {
        for (const child of missing) pending.push(child);
        continue;
      }
      const out: NeutralInstr[] = [];
      let changed = false;
      slots: for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        for (const candidate of owners.values()) {
          const guard = candidate.guards?.get(op);
          if (!guard?.original.every((input, offset) => ops[i + offset] === input)) continue;
          out.push(...guard.typed);
          i += guard.original.length - 1;
          changed = true;
          continue slots;
        }
        if ("type" in op && op.type === view) {
          if (op.op === "sequence.get") {
            const fieldIdx = fieldIndex(ops[i - 1]);
            if (fieldIdx === undefined) out.push(fieldAccess(false));
            else {
              out.pop();
              out.push({ op: "record.get", type: view, field: fieldIdx });
              if (owners.has(fieldIdx)) {
                const owner = owners.get(fieldIdx)!;
                const payload = ops[i + 1],
                  cast = ops[i + 2];
                if (
                  payload?.op === "record.get" &&
                  payload.type === element.typeIdx &&
                  payload.field === PROP_ENTRY_FIELD.value &&
                  cast?.op === "object.as" &&
                  cast.nullable &&
                  cast.type === owner.object
                )
                  i += 2;
                else unsafeMarker = true;
              }
            }
            changed = true;
            continue;
          }
          if (op.op === "sequence.set") {
            const value = ops[i - 1];
            const width = value?.op === "object.non_null" ? 2 : 1;
            const fieldIdx = fieldIndex(ops[i - width - 1]);
            if (fieldIdx === undefined || !valuePush(ops[i - width])) out.push(fieldAccess(true));
            else if (owners.has(fieldIdx)) {
              const owner = owners.get(fieldIdx)!;
              if (isSeed(value)) {
                out.splice(out.length - 2, 2, initial(fieldIdx), { op: "record.set", type: view, field: fieldIdx });
                changed = true;
                continue;
              }
              const store = owner.stores.get(op);
              if (!store || !store.every((o, k) => ops[i + 1 - store.length + k] === o)) unsafeMarker = true;
              else {
                out.length -= store.length - 1;
                out.push(
                  get(0),
                  get(1),
                  { op: "object.as", type: owner.object },
                  { op: "record.set", type: view, field: fieldIdx },
                );
              }
            } else {
              const assignment = ops.slice(i - width, i);
              out.splice(out.length - width - 1, width + 1, ...assignment, {
                op: "record.set",
                type: view,
                field: fieldIdx,
              });
            }
            changed = true;
            continue;
          }
          if (op.op === "sequence.new" && isSeed(ops[i - 2]) && constValue(ops[i - 1], size)) {
            out.length -= 2;
            out.push(...Array.from({ length: size }, (_, i) => initial(i)), { op: "record.new", type: view });
            changed = true;
            continue;
          }
          if (
            op.op === "sequence.fill" &&
            constValue(ops[i - 3], 0) &&
            isSeed(ops[i - 2]) &&
            constValue(ops[i - 1], size)
          ) {
            out.length -= 3;
            out.push(clear());
            changed = true;
            continue;
          }
          if (op.op.startsWith("sequence.")) unsupported = true;
        }
        if (op.op === "sequence.copy" && (op.from === view || op.to === view)) unsupported = true;
        const next = rewriteChildren(op, (child) => {
          const lowered = memo.get(child) ?? child;
          changed ||= lowered !== child;
          return lowered;
        });
        out.push(next);
      }
      memo.set(ops, changed ? out : ops);
      pending.pop();
    }
    return memo.get(root)!;
  }

  const globals = mod.globals.map((g) => {
    const init = rewrite(g.init);
    return init === g.init ? g : { ...g, init };
  });
  const functions = planned.functions.map((fn) => {
    const body = rewrite(fn.body);
    return body === fn.body ? fn : { ...fn, body };
  });
  if (unsupported) return mod;
  if (unsafeMarker)
    return lowerReceiverFieldStorage(mod, view, sentinel, size, ownSetter, nestedSlots, batch ? candidate : undefined);
  const structure: StructTypeDef = {
    kind: "struct",
    name: "$ReceiverFields",
    fields: Array.from({ length: size }, (_, i) => ({
      name: "field" + i,
      type: owners.has(i) ? { kind: "ref_null", typeIdx: owners.get(i)!.object } : nonNull(i) ? seed.type : element,
      mutable: true,
    })),
    superTypeIdx: -1,
    final: true,
  };
  const rewrittenTypes = [...mod.types];
  rewrittenTypes[type.recordIndex] = structure;
  return { ...mod, globals, functions: [...functions, ...helpers], types: [...rewrittenTypes, ...helperTypes] };
}
