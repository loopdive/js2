// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8547) The own members of the built-ins that the realm catalog's rows leave out, by owner. A key of a catalog row
 * counts in every program: a read of that name may then reach a built-in (`isRealmCatalogKey`). These count only where
 * a program lists a built-in's own keys and so holds its complete row (`completeRow`). No function here has an
 * algorithm: its call aborts, "call through a value of a built-in the realm cannot call".
 */
import type { RealmMethod } from "../../shared/contracts/realm-method.js";
import {
  accessor,
  accessorFunction,
  callable,
  data,
  legacyProperty,
  realmMethodId,
  reference,
  symbolKeyed,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";
import { ITERATOR_OBJECT_KINDS, iteratorPrototypeId } from "./iterator-objects.js";
import type { WellKnownSymbolName } from "./well-known-symbols.js";

interface UnlistedMembers {
  readonly properties: readonly NativeRealmProperty[];
  readonly rows: readonly NativeRealmIntrinsic[];
}
const heldAlone = (row: NativeRealmIntrinsic): NativeRealmIntrinsic => ({ ...row, heldWith: row.id });

const method =
  (owner: string) =>
  ([name, length, requires]: RealmMethod): UnlistedMembers => {
    const id = realmMethodId(owner, name);
    return {
      properties: [reference(name, id)],
      rows: [heldAlone(callable(id, name, length, `${owner}.${name}`, requires))],
    };
  };
const symbolMethod =
  (owner: string, writable = true) =>
  (symbol: WellKnownSymbolName, length: number, requires: readonly string[]): UnlistedMembers => {
    const id = `%${owner}[@@${symbol}]%`;
    return {
      properties: [symbolKeyed(reference("", id, writable), `Symbol.${symbol}`)],
      rows: [heldAlone(callable(id, `[Symbol.${symbol}]`, length, `${owner} [ @@${symbol} ]`, requires))],
    };
  };
const getter =
  (owner: string) =>
  (name: string): UnlistedMembers => {
    const id = `%get ${owner}.${name}%`;
    return {
      properties: [accessor(name, id)],
      rows: [heldAlone(accessorFunction("get", id, name, `${owner}.${name}`, ["RequireInternalSlot"]))],
    };
  };
/** The global function `name`, which `Number` holds too (§21.1.2.12-13). */
const globalFunction = (name: string, length: number): UnlistedMembers => ({
  properties: [reference(name, `%${name}%`)],
  rows: [heldAlone(callable(`%${name}%`, name, length, name, ["ToString"]))],
});

const UNSCOPABLES_ID = "%Array.prototype[@@unscopables]%";
/** §23.1.3.41: an object without a prototype, `true` under each method that no `with` scope shows. */
const unscopables: UnlistedMembers = {
  properties: [symbolKeyed(reference("", UNSCOPABLES_ID, false), "Symbol.unscopables")],
  rows: [
    heldAlone({
      id: UNSCOPABLES_ID,
      aliases: [UNSCOPABLES_ID],
      prototype: null,
      extensible: true,
      immutablePrototype: false,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: [
        ...["at", "copyWithin", "entries", "fill", "find", "findIndex", "findLast", "findLastIndex", "flat"],
        ...["flatMap", "includes", "keys", "toReversed", "toSorted", "toSpliced", "values"],
      ].map((name) => data(name, { kind: "boolean", value: true }, true, true, true)),
    }),
  ],
};

const dataView = method("DataView.prototype");
const buffer = { method: method("ArrayBuffer.prototype"), getter: getter("ArrayBuffer.prototype") };
const regexpSymbol = symbolMethod("RegExp.prototype");
const compile = method("RegExp.prototype")(["compile", 2, ["RegExpInitialize"]]);
const MEMBERS: Readonly<Record<string, readonly UnlistedMembers[]>> = {
  "%Array%": [method("Array")(["fromAsync", 1, ["GetIterator", "Await"]])],
  "%Array.prototype%": [unscopables],
  "%ArrayBuffer.prototype%": [
    ...["maxByteLength", "resizable", "detached"].map(buffer.getter),
    buffer.method(["resize", 1, ["ToIndex", "HostResizeArrayBuffer"]]),
    buffer.method(["transfer", 0, ["ArrayBufferCopyAndDetach"]]),
    buffer.method(["transferToFixedLength", 0, ["ArrayBufferCopyAndDetach"]]),
  ],
  "%DataView.prototype%": ["BigInt64", "BigUint64", "Float16"].flatMap((element) => [
    dataView([`get${element}`, 1, ["GetViewValue"]]),
    dataView([`set${element}`, 2, ["SetViewValue"]]),
  ]),
  "%Date.prototype%": [symbolMethod("Date.prototype", false)("toPrimitive", 1, ["OrdinaryToPrimitive"])],
  // V8's additions, not the specification's: Node's and Deno's primordials copy them, and a missing key would be silent.
  "%Error%": [
    method("Error")(["captureStackTrace", 2, ["RequireObject"]]),
    { properties: [data("stackTraceLimit", { kind: "number", value: 10 }, true, true, true)], rows: [] },
  ],
  "%IteratorPrototype%": [symbolMethod("IteratorPrototype")("dispose", 0, ["GetMethod", "Call"])],
  "%Map%": [method("Map")(["groupBy", 2, ["GroupBy"]])],
  "%Number%": [globalFunction("parseFloat", 1), globalFunction("parseInt", 2)],
  "%RegExp%": [method("RegExp")(["escape", 1, ["EncodeForRegExpEscape"]])],
  "%RegExp.prototype%": [
    { ...compile, properties: compile.properties.map(legacyProperty) },
    regexpSymbol("match", 1, ["RegExpExec"]),
    regexpSymbol("matchAll", 1, ["SpeciesConstructor", "CreateRegExpStringIterator"]),
    regexpSymbol("replace", 2, ["RegExpExec", "GetSubstitution"]),
    regexpSymbol("search", 1, ["RegExpExec"]),
  ],
  "%Symbol.prototype%": [symbolMethod("Symbol.prototype", false)("toPrimitive", 1, ["ThisSymbolValue"])],
};

/** The properties the catalog row `owner` leaves out. */
export const unlistedProperties = (owner: string): readonly NativeRealmProperty[] =>
  MEMBERS[owner]?.flatMap(({ properties }) => properties) ?? [];
/** The rows of the members' values. */
export const UNLISTED_MEMBER_ROWS: readonly NativeRealmIntrinsic[] = Object.values(MEMBERS).flatMap((members) =>
  members.flatMap(({ rows }) => rows),
);

/** The constructors whose rows, with their prototypes', list every own key once the members above are added. */
const COMPLETE_CONSTRUCTORS = [
  ...["Array", "ArrayBuffer", "BigInt", "Boolean", "DataView", "Date", "Function", "Map", "Number", "Object"],
  ...["Promise", "RegExp", "Set", "String", "Symbol", "WeakMap", "WeakSet", "TypedArray"],
  ...["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array"],
  ...["Float32Array", "Float64Array"],
];
/** The rows whose every own key the catalog and this module list. */
export const COMPLETE_ROW_IDS: ReadonlySet<string> = new Set([
  ...COMPLETE_CONSTRUCTORS.flatMap((name) => [`%${name}%`, `%${name}.prototype%`]),
  // Proxy has no `prototype`.
  ...["%Math%", "%JSON%", "%Reflect%", "%Proxy%", "%Error%"],
  ...["%IteratorPrototype%", "%GeneratorPrototype%", "%GeneratorFunction.prototype%"],
  ...ITERATOR_OBJECT_KINDS.map(iteratorPrototypeId),
]);
