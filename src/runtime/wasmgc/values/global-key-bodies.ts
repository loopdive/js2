// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8718) The own string keys of the global object. What the kernel knows of them is data: a table in a global, which
// its bodies walk. So no body of the kernel depends on the names a program declares or on whether it can look for
// other ones, and one compiled kernel serves every program.

import type { DeclaredGlobalKey, GlobalObjectKeys } from "../../../shared/contracts/provided-global-name.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import {
  argumentVectorEach,
  argumentVectorElement,
  type ArgumentVectorLayout,
  type ArgumentVectorTypes,
} from "./argument-vector-bodies.js";
import { buildArgumentVector } from "./builtin-caller-bodies.js";
import { isHeldObject } from "./emit-idioms.js";

/** What the kernel knows of a key of the global object without reading the storage. */
const PRESENT = 1;
const ENUMERABLE = 2;
/** The storage holds the property from the start. */
const STORED = 4;
/** Nothing is known of the key: no other flag is set. */
const UNDETERMINED = 8;
/** (#8551) The storage holds a built-in that some read or call takes without asking it. */
const HELD = 16;
/** (#9787) The binding outside the storage never changes. */
const FIXED = 32;
const STATE: Readonly<Record<DeclaredGlobalKey["state"], number>> = {
  stored: PRESENT | ENUMERABLE | STORED,
  fixed: PRESENT | ENUMERABLE | FIXED,
  declared: PRESENT | ENUMERABLE,
  undetermined: UNDETERMINED,
};
/** The positions per key: its name, then its state as a small integer. */
const ENTRY_LENGTH = 2;
/** The table is a vector of parts, since an engine limits the operands of one `sequence.new_fixed` (V8: 10,000). */
const KEYS_PER_PART = 4096;

/** The realm's global object, where the realm holds it. */
export interface GlobalObjectOperands {
  /** The global that holds the object. */
  readonly object: number;
  /** The global that holds the program's table ({@link globalKeyTable}). */
  readonly keys: number;
  /** {@link buildGlobalKeyStateDefinition}. */
  readonly keyState: FuncHandle;
  /** (#8551, #8679) Whether its storage holds a built-in no write may replace. */
  readonly holdsNames: boolean;
  /**
   * (#9603) How many properties the realm makes it with: a stored key with a lower creation number is one of them and
   * precedes the keys the program declares.
   */
  readonly seeded: number;
}
type TableOperands = ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };
type StateOperands = TableOperands & { readonly sameValue: FuncHandle };

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const when = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });
const has = (state: NeutralInstr[], flag: number): NeutralInstr[] => [...state, n(flag), { op: "i32.and" }];

/**
 * The table of the global object's keys that the storage may lack, a constant expression: the declared ones, then the
 * realm's. An entry without a name stands for every other key; where the realm's names are not given, nothing is known
 * of those. `held`: (#8551) the names of the built-ins the storage holds, where no write may replace one.
 */
export function globalKeyTable(
  layout: ArgumentVectorLayout,
  { declared, realm }: GlobalObjectKeys,
  held: readonly string[],
  text: (name: string) => NeutralInstr[],
): NeutralInstr[] {
  const entry = (name: NeutralInstr[], state: number): NeutralInstr[][] => [
    name,
    [n(state), { op: "integer.box" }, { op: "value.from_object" }],
  ];
  const entries = [
    ...declared.map(({ name, state }) => entry(text(name), STATE[state])),
    ...held.map((name) => entry(text(name), PRESENT | HELD)),
    ...(realm?.map((name) => entry(text(name), PRESENT)) ?? [entry([{ op: "value.null" }], UNDETERMINED)]),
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
  body: (name: NeutralInstr[], state: NeutralInstr[]) => readonly NeutralInstr[],
): NeutralInstr[] {
  if (!d.globalObject) return [];
  const table: NeutralInstr[] = [{ op: "global.get", index: d.globalObject.keys }];
  const name = argumentVectorElement(d, [get(part)], [get(position)]);
  const state: NeutralInstr[] = [
    ...argumentVectorElement(d, [get(part)], [get(position), n(1), { op: "i32.add" }]),
    { op: "value.to_object" },
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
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
  body: (name: NeutralInstr[]) => readonly NeutralInstr[],
): NeutralInstr[] => eachGlobalKey(d, locals, (name, state) => [...has(state, STORED), when([...body(name)])]);

/** `body` for each key whose state passes `test`, in creation order; `undetermined` where a key may be no property. */
const eachDeterminedGlobalKey =
  (test: (state: NeutralInstr[]) => readonly NeutralInstr[]) =>
  (
    d: TableOperands,
    locals: TableWalkLocals,
    undetermined: NeutralInstr[],
    body: (name: NeutralInstr[]) => readonly NeutralInstr[],
  ): NeutralInstr[] =>
    eachGlobalKey(d, locals, (name, state) => [
      ...has(state, UNDETERMINED),
      when(undetermined),
      ...test(state),
      when([...body(name)]),
    ]);
/** The enumerable keys: what the program declares. */
export const eachEnumerableGlobalKey = eachDeterminedGlobalKey((state) => has(state, ENUMERABLE));
/** (#9787) The declared keys whose bindings are not the property and may change without asking the object. */
export const eachDetachedKey = eachDeterminedGlobalKey((state) => [
  ...has(state, ENUMERABLE | STORED | FIXED),
  n(ENUMERABLE),
  { op: "i32.eq" },
]);
/** (#9011) The keys that are present and not enumerable: the realm's globals. */
export const eachRealmGlobalKey = eachDeterminedGlobalKey((state) => [
  ...has(state, PRESENT | ENUMERABLE),
  n(PRESENT),
  { op: "i32.eq" },
]);

/** `(key) -> state`: 0 for a key the global object has only if its storage holds it. */
export function buildGlobalKeyStateDefinition(d: StateOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const key = 0;
  return {
    locals: [...TABLE_WALK_LOCALS],
    body: [
      ...eachGlobalKey(d, tableWalkFrom(key + 1), (name, state) => [
        get(key),
        ...name,
        { op: "call", funcIdx: d.sameValue },
        ...name,
        { op: "object.is_null" },
        { op: "i32.or" },
        when([...state, { op: "return" }]),
      ]),
      n(0),
    ],
  };
}

/** Whether the global object may have the key in the local `key` although its storage lacks it. */
export const mayHaveUnstoredKey = ({ keyState }: GlobalObjectOperands, key: number): NeutralInstr[] => [
  get(key),
  { op: "call", funcIdx: keyState },
];

/** (#8551) Whether the key in the local `key` names a built-in that no write may replace (`HELD`). */
export const isHeldGlobalKey = (d: GlobalObjectOperands, key: number): NeutralInstr[] =>
  has(mayHaveUnstoredKey(d, key), HELD);

/**
 * (#8414) `then` where the object in local 0 is the global object and has the key in local 1 whatever its storage
 * says, with the key's state in the local `state`. No program changes the answer: a declaration's property is not
 * configurable, and a delete or define of a realm global's key the storage lacks aborts.
 */
export function wherePresentGlobalKey(d: TableOperands, state: number, then: NeutralInstr[]): NeutralInstr[] {
  if (!d.globalObject) return [];
  return [
    ...isHeldObject([get(0)], [{ op: "global.get", index: d.globalObject.object }]),
    when([
      ...mayHaveUnstoredKey(d.globalObject, 1),
      { op: "local.tee", index: state },
      ...has([], PRESENT),
      when(then),
    ]),
  ];
}
export const isEnumerableGlobalKey = (state: number): NeutralInstr[] => [
  ...has([get(state)], ENUMERABLE),
  n(0),
  { op: "i32.ne" },
];
