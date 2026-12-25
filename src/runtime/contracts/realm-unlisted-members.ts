// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8547) The own members of the built-ins that the realm catalog's rows leave out, by owner. A key of a catalog row
 * counts in every program: a read of that name may then reach a built-in (`isRealmCatalogKey`). These count only where
 * a program lists a built-in's own keys and so holds its complete row (`completeRow`). No function here has an
 * algorithm but (#8927) Error.captureStackTrace, where the program names it: its call aborts, "call through a value of a
 * built-in the realm cannot call".
 */
import { INTL_ID, INTL_SERVICES, intlServicePath } from "../../shared/contracts/intl-services.js";
import type { RealmMethod } from "../../shared/contracts/realm-method.js";
import {
  callable,
  data,
  realmMethodId,
  reference,
  symbolKeyed,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";
import {
  ITERATOR_OBJECT_KINDS,
  LAZY_ITERATOR_KINDS,
  iteratorPrototypeId,
  lazyIteratorPrototypeId,
} from "./iterator-objects.js";
import { ERROR_CAPTURE_STACK_TRACE, ERROR_STACK_TRACE_LIMIT } from "./realm-error-family.js";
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
/** (#8994) The catalog id of the method `owner` holds under the well-known `symbol`. */
const symbolMethodId = (owner: string, symbol: WellKnownSymbolName): string => `%${owner}[@@${symbol}]%`;
export const SYMBOL_TO_PRIMITIVE_ID = symbolMethodId("Symbol.prototype", "toPrimitive");
const symbolMethod =
  (owner: string, writable = true) =>
  (symbol: WellKnownSymbolName, length: number, requires: readonly string[]): UnlistedMembers => {
    const id = symbolMethodId(owner, symbol);
    return {
      properties: [symbolKeyed(reference("", id, writable), `Symbol.${symbol}`)],
      rows: [heldAlone(callable(id, `[Symbol.${symbol}]`, length, `${owner} [ @@${symbol} ]`, requires))],
    };
  };
/** The global function `name`, which `Number` holds too (§21.1.2.12-13); the catalog has its row (#8213). */
const globalFunction = (name: string): UnlistedMembers => ({ properties: [reference(name, `%${name}%`)], rows: [] });

const MEMBERS: Readonly<Record<string, readonly UnlistedMembers[]>> = {
  "%AsyncIteratorPrototype%": [symbolMethod("AsyncIteratorPrototype")("asyncDispose", 0, ["GetMethod", "Call"])],
  "%Date.prototype%": [symbolMethod("Date.prototype", false)("toPrimitive", 1, ["OrdinaryToPrimitive"])],
  // V8's additions, not the specification's: Node's and Deno's primordials copy them, and a missing key would be silent.
  "%Error%": [
    method("Error")([ERROR_CAPTURE_STACK_TRACE, 2, ["RequireObject"]]),
    { properties: [data(ERROR_STACK_TRACE_LIMIT, { kind: "number", value: 10 }, true, true, true)], rows: [] },
  ],
  "%IteratorPrototype%": [symbolMethod("IteratorPrototype")("dispose", 0, ["GetMethod", "Call"])],
  "%Map%": [method("Map")(["groupBy", 2, ["GroupBy"]])],
  "%Number%": [globalFunction("parseFloat"), globalFunction("parseInt")],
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
  ...["Promise", "RegExp", "Set", "SharedArrayBuffer", "String", "Symbol", "TypedArray"],
  ...["WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry"],
  ...["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array"],
  ...["Float32Array", "Float64Array"],
];
/** The rows whose every own key the catalog and this module list. */
export const COMPLETE_ROW_IDS: ReadonlySet<string> = new Set([
  ...COMPLETE_CONSTRUCTORS.flatMap((name) => [`%${name}%`, `%${name}.prototype%`]),
  // Proxy has no `prototype`.
  ...["%Math%", "%JSON%", "%Reflect%", "%Atomics%", "%Proxy%", "%Error%"],
  ...["%IteratorPrototype%", "%GeneratorPrototype%", "%GeneratorFunction.prototype%"],
  ...["%AsyncIteratorPrototype%", "%AsyncGeneratorPrototype%", "%AsyncGeneratorFunction.prototype%"],
  "%AsyncFunction.prototype%",
  INTL_ID,
  ...INTL_SERVICES.flatMap(({ name }) => [`%${intlServicePath(name)}%`, `%${intlServicePath(name)}.prototype%`]),
  ...ITERATOR_OBJECT_KINDS.map(iteratorPrototypeId),
  ...LAZY_ITERATOR_KINDS.map(lazyIteratorPrototypeId),
]);
