// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as n, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, GlobalDef, StructTypeDef } from "../../../wasm/model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  type Packed,
  type PackedCode,
  type PackedFunction,
  type PackedStorage,
  packFunction,
} from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween, sameCode } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes, type PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { isLoad, privateIndices, valueRows, viewUses } from "./private-view-indices.js";
import { specializeReceiverOwnWrites, type ReceiverOwnSetter } from "./receiver-writes.js";

/** All that names the type of a sequence of references. */
const SEQUENCES: ReadonlySet<string> = new Set([
  "sequence.new",
  "sequence.new_default",
  "sequence.new_fixed",
  "sequence.get",
  "sequence.get_unsigned",
  "sequence.set",
  "sequence.copy",
  "sequence.fill",
]);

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

/** Code that tests the cell of an owner, and the same test for a field with the owner itself in it. */
export interface OwnerGuard {
  readonly original: NeutralInstr[];
  readonly typed: NeutralInstr[];
}

export interface ReceiverFieldOwner {
  readonly marker: number;
  readonly object: number;
  /** Code that puts the owner into its cell. It is the same in every function, and only reads the first two parameters. */
  readonly stores: NeutralInstr[][];
  readonly guards: OwnerGuard[];
}

/** `original` for a function, where a load of a local comes first. It says which guard of `owner` this is. */
export function ownerGuard(owner: ReceiverFieldOwner, original: NeutralInstr[], typed: NeutralInstr[]): NeutralInstr[] {
  const [first, ...rest] = original;
  if (first?.op !== "local.get") throw new Error("The guard of an owner has to begin with a local");
  const marked: NeutralInstr = { ...first, ownerGuard: { marker: owner.marker, at: owner.guards.length } };
  const guard = { original: [marked, ...rest], typed };
  owner.guards.push(guard);
  return guard.original;
}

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

type Field = Extract<ValType, { typeIdx: number }>;

/** The functions that reach a cell by a number that is only known at run time, or all cells. Each is made when asked for. */
function fieldHelpers(
  { code, functions, types }: PackedStorage,
  view: number,
  element: Field,
  initial: readonly NeutralInstr[],
  owners: ReadonlyMap<number, ReceiverFieldOwner>,
  nonNull: (slot: number) => boolean,
) {
  const helperTypes: FuncTypeDef[] = [];
  const helpers: PackedFunction[] = [];
  const known = new Map<string, NeutralInstr>();
  const typeCount = indexPhysicalTypes(types).entries.length;
  const reference = { kind: "ref_null", typeIdx: view } as const;
  const helper = (kind: string, params: ValType[], results: ValType[], body: () => NeutralInstr[]): NeutralInstr => {
    let call = known.get(kind);
    if (!call) {
      const typeIdx = typeCount + helperTypes.length;
      helperTypes.push({ kind: "func", params, results });
      call = { op: "call", funcIdx: functions.length + helpers.length };
      const fn = { name: "__receiver_fields_" + kind, typeIdx, exported: false, locals: [], body: body() };
      helpers.push(packFunction(code, fn));
      known.set(kind, call);
    }
    return call;
  };
  const { length } = initial;
  return {
    helperTypes,
    helpers,
    get: () => helper("get", [reference, i32], [element], () => access(view, length, false, owners, nonNull)),
    set: () => helper("set", [reference, i32, element], [], () => access(view, length, true, owners, nonNull)),
    clear: () =>
      helper("clear", [reference], [], () =>
        initial.flatMap((value, field) => [get(0), value, { op: "record.set", type: view, field }]),
      ),
  };
}

/** Code with a typed form for a field that belongs to an owner, by the first of its rows. */
function ownerGuards(code: PackedCode, owners: ReadonlyMap<number, ReceiverFieldOwner>) {
  return (row: number, end: number) => {
    const instr = code.part(row);
    const mark = instr?.op === "local.get" ? instr.ownerGuard : undefined;
    const guard = mark && owners.get(mark.marker)?.guards[mark.at];
    if (!guard || row + guard.original.length > end) return;
    return sameCode(code, row, code.start(code.pack(guard.original)), guard.original.length) ? guard : undefined;
  };
}

/** Change only the physical type reserved for the private receiver view.
 * Method receiver fields, private argument types and locals already refer to it.
 * The ordinary property table and module binding storage have other indices. */
export function lowerReceiverFieldStorage<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  view: number,
  sentinel: number,
  size: number,
  ownSetter?: ReceiverOwnSetter,
  nestedSlots = 0,
  candidate?: ReceiverFieldOwner,
  batch?: ReceiverFieldOwner,
): Packed<M> {
  // The receiver layout can reserve 13 nested/store fields and up to four
  // further scanner proof markers, after the existing private fields.
  if (size < 1 || size > maxFields + Math.min(nestedSlots, 17)) return mod;
  const type = indexPhysicalTypes(mod.types).entries[view];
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
  const { code } = mod;
  const globals = mod.globals as GlobalDef<NeutralInstr>[];
  const element = array.element;
  const seed = globals[sentinel];
  if (seed?.mutable !== false || seed.type.kind !== "ref" || seed.type.typeIdx !== element.typeIdx) return mod;

  const planned = ownSetter === undefined ? mod : specializeReceiverOwnWrites(mod, ownSetter, size);
  const uses = viewUses(planned, view);
  const owners = new Map<number, ReceiverFieldOwner>();
  for (const owner of [candidate, batch])
    if (owner && owner.object < view && owner.marker >= 0 && owner.marker < size) owners.set(owner.marker, owner);
  const isOwned = (row: number | undefined) =>
    row !== undefined && code.is(row, "i32.const") && owners.has(code.word(row, 0));
  const isDisjoint = () =>
    uses !== undefined &&
    privateIndices(
      uses,
      (slot) => !owners.has(slot),
      ({ index }) => !isOwned(index),
    );
  if (owners.size && !isDisjoint()) {
    if (batch && candidate)
      return lowerReceiverFieldStorage(mod, view, sentinel, size, ownSetter, nestedSlots, candidate);
    owners.clear();
  }
  const nullableSlots = new Set<number>();
  const knownNonNull = (row: number) =>
    code.is(row, "object.non_null") ||
    code.is(row, "record.new") ||
    (code.is(row, "global.get") && globals[code.word(row, 0)]?.type.kind === "ref");
  const typed =
    uses !== undefined &&
    privateIndices(
      uses,
      (slot) => {
        nullableSlots.add(slot);
        return true;
      },
      ({ isLoaded, value }) => isLoaded !== undefined && (value === undefined || !knownNonNull(value)),
    );
  const nonNull = (slot: number) => typed && !nullableSlots.has(slot);
  const initial = Array.from({ length: size }, (_, slot): NeutralInstr => {
    const owner = owners.get(slot);
    return owner ? { op: "object.null", type: owner.object } : { op: "global.get", index: sentinel };
  });
  const helpers = fieldHelpers(planned, view, element, initial, owners, nonNull);
  const storage = { code, view, sentinel, element, initial, owners, helpers };
  const { rewrite, failures } = viewRewriter(storage);
  const lowered = globals.map((g) => {
    if (!g.init.some((op) => "type" in op && op.type === view)) return g;
    const list = code.pack(g.init);
    const next = rewrite(list);
    return next === list ? g : { ...g, init: code.unpack(next, new Map()) as LoweredInstr[] as NeutralInstr[] };
  });
  const functions = planned.functions.map((fn) => {
    const list = rewrite(fn.list);
    return list === fn.list ? fn : { ...fn, list };
  });
  if (failures.unsupported) return mod;
  if (failures.unsafeMarker)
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
  const types = [...mod.types];
  types[type.recordIndex] = structure;
  return {
    ...mod,
    globals: lowered,
    functions: [...functions, ...helpers.helpers],
    types: [...types, ...helpers.helperTypes],
  };
}

interface FieldStorage {
  readonly code: PackedCode;
  readonly view: number;
  readonly sentinel: number;
  readonly element: Field;
  readonly initial: readonly NeutralInstr[];
  readonly owners: ReadonlyMap<number, ReceiverFieldOwner>;
  readonly helpers: ReturnType<typeof fieldHelpers>;
}

/** An access of the view in `row` of a list, and what its list consists of up to there. */
interface Access {
  readonly row: number;
  readonly start: number;
  readonly end: number;
  readonly out: CodeEntry[];
}

/** Puts accesses of the fields in the place of those of the sequence. `failures`: what rules out the result. */
function viewRewriter({ code, view, sentinel, element, initial, owners, helpers }: FieldStorage) {
  const size = initial.length;
  const failures = { unsupported: false, unsafeMarker: false };
  const guardAt = ownerGuards(code, owners);
  const isConst = (row: number, value: number) => code.is(row, "i32.const", value);
  const isSeed = (row: number) => code.is(row, "global.get", sentinel);
  const field = (op: "record.get" | "record.set", at: number): NeutralInstr => ({ op, type: view, field: at });
  const namesView = (row: number) => {
    const op = code.name(row);
    if (!SEQUENCES.has(op)) return false;
    return code.word(row, 0) === view || (op === "sequence.copy" && code.word(row, 1) === view);
  };
  /** The cell whose constant number is in `row`. */
  const slotIn = (row: number, start: number): number | undefined => {
    const slot = row >= start && code.is(row, "i32.const") ? code.word(row, 0) : -1;
    return slot >= 0 && slot < size ? slot : undefined;
  };
  /** Answers how many rows it replaces: the field of an owner has the object itself, not a cell with it. */
  const read = ({ row, start, end, out }: Access): number => {
    const slot = slotIn(row - 1, start);
    if (slot === undefined) {
      out.push(helpers.get());
      return 1;
    }
    out.splice(-1, 1, field("record.get", slot));
    const owner = owners.get(slot);
    if (!owner) return 1;
    const isPayload =
      row + 2 < end &&
      code.is(row + 1, "record.get", element.typeIdx) &&
      code.word(row + 1, 1) === PROP_ENTRY_FIELD.value &&
      code.is(row + 2, "object.as", owner.object) &&
      code.isMarked(row + 2, "nullable");
    if (!isPayload) failures.unsafeMarker = true;
    return 3;
  };
  const write = ({ row, start, out }: Access): void => {
    const width = valueRows(code, row, start);
    const slot = slotIn(row - width - 1, start);
    // A value that is not a load always keeps its original evaluation. The helper
    // takes exactly the same receiver, index and descriptor from the stack.
    if (slot === undefined || !isLoad(code, row - width)) {
      out.push(helpers.set());
      return;
    }
    const owner = owners.get(slot);
    if (!owner) {
      out.splice(-width - 1, width + 1, ...rowsBetween(row - width, row), field("record.set", slot));
      return;
    }
    if (isSeed(row - 1)) {
      out.splice(-2, 2, initial[slot]!, field("record.set", slot));
      return;
    }
    const store = owner.stores.find((ops) => {
      const first = row + 1 - ops.length;
      return first >= start && sameCode(code, first, code.start(code.pack(ops)), ops.length);
    });
    if (!store) {
      failures.unsafeMarker = true;
      return;
    }
    const typed: NeutralInstr[] = [get(0), get(1), { op: "object.as", type: owner.object }, field("record.set", slot)];
    out.splice(1 - store.length, store.length - 1, ...typed);
  };
  /** Writes what an access becomes, and answers how many rows it replaces. */
  const lower = (access: Access): number => {
    const { row, start, out } = access;
    const op = code.name(row);
    if (op === "sequence.get") return read(access);
    if (op === "sequence.set") write(access);
    else if (op === "sequence.new" && row - 2 >= start && isSeed(row - 2) && isConst(row - 1, size))
      out.splice(-2, 2, ...initial, { op: "record.new", type: view });
    else if (
      op === "sequence.fill" &&
      row - 3 >= start &&
      isConst(row - 3, 0) &&
      isSeed(row - 2) &&
      isConst(row - 1, size)
    )
      out.splice(-3, 3, helpers.clear());
    else failures.unsupported = true;
    return 1;
  };
  const rewrite = listRewriter(code, namesView, (list, child) => {
    const [start, end] = [code.start(list), code.end(list)];
    const out: CodeEntry[] = [];
    for (let row = start; row < end; ) {
      const guard = guardAt(row, end);
      if (guard) {
        out.push(...guard.typed);
        row += guard.original.length;
      } else if (namesView(row)) row += lower({ row, start, end, out });
      else out.push(code.withNested(row++, child));
    }
    return out;
  });
  return { rewrite, failures };
}
