// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8718) The own string keys of the global object. What the kernel knows of them is data: a table in a global, which
// its bodies walk. So no body of the kernel depends on the names a program declares or on whether it can look for
// other ones, and one compiled kernel serves every program.

import type { DeclaredGlobalKey, GlobalObjectKeys } from "../../../shared/contracts/provided-global-name.js";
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
/** (#8551) A name of a later edition or a host, which the realm lacks: no other flag is set. */
const UNMODELLED = 16;
/** (#8551) The storage holds a built-in the bare name reads without asking it. */
const HELD = 32;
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
  /** The global that holds the program's table ({@link globalKeyTable}). */
  readonly keys: number;
  /** {@link buildGlobalKeyStateDefinition}. */
  readonly keyState: FuncHandle;
  /** (#8551) Whether its storage holds the built-ins by name (`GlobalObjectKeys.unmodelled`). */
  readonly holdsNames: boolean;
}
type TableOperands = ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };
type StateOperands = TableOperands & { readonly sameValue: FuncHandle };

const get = (index: number): Instr => ({ op: "local.get", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const when = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });
const has = (state: Instr[], flag: number): Instr[] => [...state, n(flag), { op: "i32.and" }];

/**
 * The table of the global object's keys that the storage may lack, a constant expression: the declared ones, then the
 * realm's. An entry without a name stands for every other key; where the realm's names are not given, nothing is known
 * of those. `held`: (#8551) the names of the built-ins the storage holds, where no write may replace one.
 */
export function globalKeyTable(
  layout: ArgumentVectorLayout,
  { declared, realm, unmodelled = [] }: GlobalObjectKeys,
  held: readonly string[],
  text: (name: string) => Instr[],
): Instr[] {
  const entry = (name: Instr[], state: number): Instr[][] => [
    name,
    [n(state), { op: "ref.i31" }, { op: "extern.convert_any" }],
  ];
  const entries = [
    ...declared.map(({ name, state }) => entry(text(name), STATE[state])),
    ...held.map((name) => entry(text(name), PRESENT | HELD)),
    ...unmodelled.map((name) => entry(text(name), UNMODELLED)),
    ...(realm?.map((name) => entry(text(name), PRESENT)) ?? [entry([{ op: "ref.null.extern" }], UNDETERMINED)]),
  ];
  const parts = Array.from({ length: Math.ceil(entries.length / KEYS_PER_PART) }, (_, index) =>
    buildArgumentVector(layout, entries.slice(index * KEYS_PER_PART, (index + 1) * KEYS_PER_PART).flat()),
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
function eachGlobalKey(
  d: TableOperands,
  { number, part, position }: TableWalkLocals,
  body: (name: Instr[], state: Instr[]) => readonly Instr[],
): Instr[] {
  if (!d.globalObject) return [];
  const table: Instr[] = [{ op: "global.get", index: d.globalObject.keys }];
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
): Instr[] => eachGlobalKey(d, locals, (name, state) => [...has(state, STORED), when([...body(name)])]);

/** `body` for each enumerable key, in creation order; `undetermined` where a key may be no property. */
export const eachEnumerableGlobalKey = (
  d: TableOperands,
  locals: TableWalkLocals,
  undetermined: Instr[],
  body: (name: Instr[]) => readonly Instr[],
): Instr[] =>
  eachGlobalKey(d, locals, (name, state) => [
    ...has(state, UNDETERMINED),
    when(undetermined),
    ...has(state, ENUMERABLE),
    when([...body(name)]),
  ]);

/** `(key) -> state`: 0 for a key the global object has only if its storage holds it. */
export function buildGlobalKeyStateDefinition(d: StateOperands): { locals: LocalDef[]; body: Instr[] } {
  const key = 0;
  return {
    locals: [...TABLE_WALK_LOCALS],
    body: [
      ...eachGlobalKey(d, tableWalkFrom(key + 1), (name, state) => [
        get(key),
        ...name,
        { op: "call", funcIdx: d.sameValue },
        ...name,
        { op: "ref.is_null" },
        { op: "i32.or" },
        when([...state, { op: "return" }]),
      ]),
      n(0),
    ],
  };
}

/** Whether the global object may have the key in the local `key` although its storage lacks it. */
export const mayHaveUnstoredKey = ({ keyState }: GlobalObjectOperands, key: number): Instr[] => [
  get(key),
  { op: "call", funcIdx: keyState },
];

/** (#8551) Whether the key in the local `key` names a built-in the global object holds for a read by a computed name. */
export const isHeldGlobalKey = (d: GlobalObjectOperands, key: number): Instr[] => has(mayHaveUnstoredKey(d, key), HELD);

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
