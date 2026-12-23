// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8718) The keys a program's Script gives the global object beyond those the object stores. The kernel keeps them in
 * a table the program fills when it starts, so no name of a program is in a body of the kernel. The table is an object
 * without a prototype whose own keys they are, in creation order. An enumerable one is declared: the global object has
 * the property, whatever its storage says. Any other exists only once a write creates it.
 */
import type { GlobalScriptKeys } from "../../../shared/contracts/provided-global-name.js";
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import type { BuiltinFunctionBodyOperands, BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { dataPropertyWord } from "./realm-family-bodies.js";

/** The kernel's globals for them. */
export interface GlobalScriptKeyTable {
  readonly object: number;
  readonly table: number;
  /** Where the kernel can enumerate the global object. */
  readonly enumeration?: {
    /** The global object while all its keys are known, else null. */
    readonly object: number;
    /** The realm's own keys of it that it does not store: not enumerable. */
    readonly hidden: readonly string[];
  };
}

export interface GlobalScriptKeyOperands {
  readonly objectTypeIdx: number;
  readonly entryTypeIdx: number;
  readonly findOrdinary: FuncHandle;
  readonly sameValue: FuncHandle;
  readonly text: (value: string) => Instr[];
  readonly scriptKeys?: GlobalScriptKeyTable;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const global = (index: number): Instr => ({ op: "global.get", index });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const when = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });

export const allocateGlobalScriptKeys = (d: Pick<BuiltinFunctionBodyOperands, "createNull" | "scriptKeys">): Instr[] =>
  d.scriptKeys ? [call(d.createNull), { op: "global.set", index: d.scriptKeys.table }] : [];

/** `declared` or `created` where the table has the key in the local `key` as such; each runs two blocks deep. */
function whereListed(
  d: GlobalScriptKeyOperands,
  table: number,
  key: number,
  { declared = [], created = [] }: { readonly declared?: Instr[]; readonly created?: Instr[] },
): Instr[] {
  const entry = [global(table), ...asOrdinaryObject(d.objectTypeIdx), get(key), call(d.findOrdinary)];
  return [
    ...entry,
    { op: "ref.is_null" },
    { op: "i32.eqz" },
    when([
      ...structuredClone(entry),
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.flags },
      { op: "i32.const", value: flags.enumerable },
      { op: "i32.and" },
      { op: "if", blockType: { kind: "empty" }, then: declared, else: created },
    ]),
  ];
}

/**
 * (#8414) `declared` or `hidden` where the object in local 0 is the enumerated global object and the key in local 1 is
 * one it has whatever its storage says: a declaration's (enumerable) or a realm global's (not enumerable). No program
 * changes either answer: a declaration's property is not configurable, and a delete or define of a key the storage
 * lacks aborts.
 */
export function unstoredGlobalKey(d: GlobalScriptKeyOperands, declared: Instr[], hidden: Instr[]): Instr[] {
  if (!d.scriptKeys?.enumeration) return [];
  const { table, enumeration } = d.scriptKeys;
  return [
    get(0),
    global(enumeration.object),
    call(d.sameValue),
    when([
      ...whereListed(d, table, 1, { declared }),
      ...enumeration.hidden.flatMap((name) => [
        get(1),
        ...d.text(name),
        call(d.sameValue),
        when(structuredClone(hidden)),
      ]),
    ]),
  ];
}

/**
 * (#7372 slice 3) Branch out of the `depth`-th enclosing block where the object in local `storage` is the global
 * object and the key in local `key` is one only a write of an undeclared name creates: no realm property of that name
 * exists on the object or its chain. `declared` runs for a declared key.
 */
export function createdKeyMiss(
  d: GlobalScriptKeyOperands,
  storage: number,
  key: number,
  depth: number,
  declared: Instr[] = [],
): Instr[] {
  if (!d.scriptKeys) return [];
  const { object, table } = d.scriptKeys;
  return [
    get(storage),
    global(object),
    call(d.sameValue),
    when(whereListed(d, table, key, { declared, created: [{ op: "br", depth: depth + 3 }] })),
  ];
}

/**
 * `() -> ()`: what the program's start does before its first statement. It defines the keys whose bindings the global
 * object stores, lists the others in the table, and says whether every key of the global object is now known. A key
 * that a library's Script brought stays as it is, unless this Script declares what was only created.
 */
export function buildGlobalScriptKeysFill(
  d: GlobalScriptKeyOperands & Pick<BuiltinFunctionBodyOperands, "initializer" | "undefinedGlobal" | "defineDataBody">,
  globalObject: number,
  { stored, created, declared }: GlobalScriptKeys,
): BuiltinFunctionDefinition {
  const define = (target: number, name: string, word: number): Instr[] => [
    global(target),
    ...d.text(name),
    global(d.undefinedGlobal),
    { op: "extern.convert_any" },
    { op: "f64.const", value: word },
    call(d.defineDataBody),
    { op: "drop" },
  ];
  const defineAbsent = (target: number, name: string, word: number): Instr[] => [
    global(target),
    ...asOrdinaryObject(d.objectTypeIdx),
    ...d.text(name),
    call(d.findOrdinary),
    { op: "ref.is_null" },
    when(define(target, name, word)),
  ];
  const declaredWord = dataPropertyWord({ writable: true, enumerable: true, configurable: false });
  const createdWord = dataPropertyWord({ writable: true, configurable: true });
  const { table, enumeration } = d.scriptKeys ?? {};
  return {
    locals: [],
    body: [
      call(d.initializer),
      ...stored.flatMap((name) => defineAbsent(globalObject, name, declaredWord)),
      ...(table === undefined
        ? []
        : [
            ...(declared ?? []).flatMap((name) => define(table, name, declaredWord)),
            ...created.flatMap((name) => defineAbsent(table, name, createdWord)),
          ]),
      ...(enumeration
        ? [
            declared ? global(globalObject) : ({ op: "ref.null.extern" } as const),
            { op: "global.set", index: enumeration.object } as const,
          ]
        : []),
    ],
  };
}
