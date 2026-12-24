// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { HELD_OBJECT_STATICS, NATIVE_WRAPPER_CONSTRUCTORS } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import {
  GATED_ITERATOR_NAMES,
  HERITAGE_CONSTRUCTORS,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";

/** A record, so that a new family does not compile before it is here. */
const FAMILIES: Readonly<Record<RealmFamily, true>> = {
  error: true,
  wrapper: true,
  array: true,
  date: true,
  regexp: true,
  object: true,
  function: true,
  bigint: true,
  collection: true,
  buffer: true,
  sharedBuffer: true,
  typedArray: true,
  symbol: true,
  proxy: true,
  promise: true,
  math: true,
  console: true,
  json: true,
  reflect: true,
  intl: true,
  generator: true,
  arrayIterator: true,
  collectionIterator: true,
  stringIterator: true,
  regexpStringIterator: true,
  lazyIterator: true,
  iterator: true,
  bigintArray: true,
  weakHolder: true,
  disposableStack: true,
  asyncDisposableStack: true,
  atomics: true,
  asyncFunction: true,
  keyedPromise: true,
  asyncGenerator: true,
  globalFunction: true,
};

/**
 * (#8635) What a program has to expect of its objects if a text it cannot read made some of them: everything.
 */
export const WHOLE_RUNTIME_OBJECTS: Required<ProgramObjects> = {
  present: true,
  functions: true,
  namesSymbol: true,
  regexpSymbolMethods: new Set(REGEXP_SYMBOL_METHODS.map(({ name }) => name)),
  iteratorKey: true,
  holdsIterators: true,
  reachesIterator: true,
  symbolKeys: new Set(Object.keys(WELL_KNOWN_SYMBOL_IDS) as WellKnownSymbolName[]),
  delegatesYield: true,
  derivedClasses: true,
  rawJson: true,
  newTargetConstructors: new Set(HERITAGE_CONSTRUCTORS),
  mathOwnProperties: true,
  mutableObjectStatics: true,
  globalObject: true,
  globalNames: true,
  argumentsObjects: true,
  argumentLists: true,
  listsOwnKeys: true,
  queriesOwnKeys: true,
  readsDescriptors: true,
  realmFamilies: new Set(Object.keys(FAMILIES) as RealmFamily[]),
  wrappers: new Set(NATIVE_WRAPPER_CONSTRUCTORS),
  mayHoldStringObjects: true,
  staticValues: new Set(HELD_OBJECT_STATICS),
  prototypeMethodNames: PROTOTYPE_METHOD_NAMES,
  methodValues: VALUE_BUILTIN_NAMES,
  lazyIteratorNames: GATED_ITERATOR_NAMES,
  deletes: true,
  createsFromPrototype: true,
  setsPrototypeOf: true,
  recompilesRegExp: true,
  resizableBuffers: true,
  onlyRegExpPatterns: false,
};
