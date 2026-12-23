// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8718) The own string keys of the global object. The program's names are data: a table in a global, which the
// kernel's bodies walk. So no body of the kernel depends on the names a program declares, and one compiled kernel
// serves every program.

import type { DeclaredGlobalKey } from "../../../shared/contracts/provided-global-name.js";
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import {
  argumentVectorEach,
  argumentVectorElement,
  type ArgumentVectorLayout,
  type ArgumentVectorTypes,
} from "./argument-vector-bodies.js";
import { buildArgumentVector } from "./builtin-caller-bodies.js";
import { asEq } from "./prototype-receiver-bodies.js";

/** What the kernel knows of a key of the global object without reading the storage. */
const PRESENT = 1;
const ENUMERABLE = 2;
/** The storage holds the property from the start. */
const STORED = 4;
/** Nothing is known of the key: no other flag is set. */
const UNDETERMINED = 8;
const STATE: Readonly<Record<DeclaredGlobalKey["state"], number>> = {
  stored: PRESENT | ENUMERABLE | STORED,
  declared: PRESENT | ENUMERABLE,
  undetermined: UNDETERMINED,
};
/** The positions per key: its name, then its state as an `i31ref`. */
const ENTRY_LENGTH = 2;
/** The table is a vector of parts, since an engine limits the operands of one `array.new_fixed` (V8: 10,000). */
const KEYS_PER_PART = 4096;
const I31 = -20;

/** The realm's global object, where the realm holds it. */
export interface GlobalObjectOperands {
  /** The global that holds the object. */
  readonly object: number;
  /** The global that holds the program's table ({@link declaredKeyTable}). */
  readonly declaredKeys: number;
  /** {@link buildGlobalKeyStateDefinition}. */
  readonly keyState: FuncHandle;
}
type TableOperands = ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };
type StateOperands = TableOperands & { readonly sameValue: FuncHandle };

const get = (index: number): Instr => ({ op: "local.get", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const when = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });
const has = (state: Instr[], flag: number): Instr[] => [...state, n(flag), { op: "i32.and" }];

/** The table of `keys`, a constant expression. */
export function declaredKeyTable(
  layout: ArgumentVectorLayout,
  keys: readonly DeclaredGlobalKey[],
  text: (name: string) => Instr[],
): Instr[] {
  const part = (from: number): Instr[] =>
    buildArgumentVector(
      layout,
      keys
        .slice(from, from + KEYS_PER_PART)
        .flatMap(({ name, state }) => [text(name), [n(STATE[state]), { op: "ref.i31" }, { op: "extern.convert_any" }]]),
    );
  const parts = Array.from({ length: Math.ceil(keys.length / KEYS_PER_PART) }, (_, index) =>
    part(index * KEYS_PER_PART),
  );
  return buildArgumentVector(layout, parts);
}

/** The locals a walk over the table writes: the number of the part, the part, and the position in it. */
export interface TableWalkLocals {
  readonly number: number;
  readonly part: number;
  readonly position: number;
}
export const TABLE_WALK_LOCALS: readonly LocalDef[] = [
  { name: "number", type: { kind: "i32" } },
  { name: "part", type: { kind: "externref" } },
  { name: "position", type: { kind: "i32" } },
];
/** {@link TABLE_WALK_LOCALS} where the first of them is the local `first`. */
export const tableWalkFrom = (first: number): TableWalkLocals => ({
  number: first,
  part: first + 1,
  position: first + 2,
});

/** `body` for each entry of the table, which gets its name and its state. */
function eachDeclaredKey(
  d: TableOperands,
  { number, part, position }: TableWalkLocals,
  body: (name: Instr[], state: Instr[]) => readonly Instr[],
): Instr[] {
  if (!d.globalObject) return [];
  const table: Instr[] = [{ op: "global.get", index: d.globalObject.declaredKeys }];
  const name = argumentVectorElement(d, [get(part)], [get(position)]);
  const state: Instr[] = [
    ...argumentVectorElement(d, [get(part)], [get(position), n(1), { op: "i32.add" }]),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: I31 },
    { op: "i31.get_s" },
  ];
  return argumentVectorEach(d, table, number, 1, [
    ...argumentVectorElement(d, table, [get(number)]),
    { op: "local.set", index: part },
    ...argumentVectorEach(d, [get(part)], position, ENTRY_LENGTH, body(name, state)),
  ]);
}

/** `body` for each key a binding of the program is stored under. */
export const eachStoredGlobalKey = (
  d: TableOperands,
  locals: TableWalkLocals,
  body: (name: Instr[]) => readonly Instr[],
): Instr[] => eachDeclaredKey(d, locals, (name, state) => [...has(state, STORED), when([...body(name)])]);

/** `body` for each key the program declares, in creation order; `undetermined` where it may be no property. */
export const eachEnumerableGlobalKey = (
  d: TableOperands,
  locals: TableWalkLocals,
  undetermined: Instr[],
  body: (name: Instr[]) => readonly Instr[],
): Instr[] =>
  eachDeclaredKey(d, locals, (name, state) => [...has(state, UNDETERMINED), when(undetermined), ...body(name)]);

/**
 * `(key) -> state`: 0 for a key the global object has only if its storage holds it. `realm`: the realm's globals that
 * the storage lacks; undefined where no code of the program can look for a key the storage lacks, so the kernel needs
 * no answer.
 */
export function buildGlobalKeyStateDefinition(
  d: StateOperands,
  realm: readonly Instr[][] | undefined,
): { locals: LocalDef[]; body: Instr[] } {
  if (!realm) return { locals: [], body: [n(UNDETERMINED)] };
  const key = 0;
  const isKey = (name: Instr[], state: Instr[]): Instr[] => [
    get(key),
    ...name,
    { op: "call", funcIdx: d.sameValue },
    when([...state, { op: "return" }]),
  ];
  return {
    locals: [...TABLE_WALK_LOCALS],
    body: [
      ...eachDeclaredKey(d, tableWalkFrom(key + 1), isKey),
      ...realm.flatMap((name) => isKey(name, [n(PRESENT)])),
      n(0),
    ],
  };
}

/** Whether the global object may have the key in the local `key` although its storage lacks it. */
export const mayHaveUnstoredKey = ({ keyState }: GlobalObjectOperands, key: number): Instr[] => [
  get(key),
  { op: "call", funcIdx: keyState },
];

/**
 * (#8414) `then` where the object in local 0 is the global object and has the key in local 1 whatever its storage
 * says, with the key's state in the local `state`. No program changes the answer: a declaration's property is not
 * configurable, and a delete or define of a realm global's key the storage lacks aborts.
 */
export function wherePresentGlobalKey(d: TableOperands, state: number, then: Instr[]): Instr[] {
  if (!d.globalObject) return [];
  return [
    ...asEq(get(0)),
    ...asEq({ op: "global.get", index: d.globalObject.object }),
    { op: "ref.eq" },
    when([
      ...mayHaveUnstoredKey(d.globalObject, 1),
      { op: "local.tee", index: state },
      ...has([], PRESENT),
      when(then),
    ]),
  ];
}
export const isEnumerableGlobalKey = (state: number): Instr[] => [
  ...has([get(state)], ENUMERABLE),
  n(0),
  { op: "i32.ne" },
];
