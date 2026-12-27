// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  HELD_OBJECT_STATICS,
  NATIVE_STRING_STATICS,
  NUMBER_DECIMAL_FORMAT_METHODS,
} from "../../runtime/contracts/native-realm-catalog.js";
import { PRIMITIVE_OBJECT_CONSTRUCTORS } from "../../runtime/contracts/primitive-object-constructors.js";
import {
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_PREPARE_STACK_TRACE,
  ERROR_STACK,
} from "../../runtime/contracts/realm-error-family.js";
import { REGEXP_LEGACY_NAMES } from "../../runtime/contracts/realm-regexp-legacy.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import {
  isNamedConstructor,
  LAZY_ITERATOR_NAMES,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  VALUE_CONSTRUCTORS,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";

/**
 * What a text answers for itself: a RegExp literal with match indices, a protocol of RegExp that the source may replace
 * (`Symbol.match`), and (#9225) whether its agent may block, which only the host's text for that says,
 * and (#9722) whether it makes the object that emulates `undefined`.
 */
type OwnObjectFacts = "namesSymbol" | "isCommand" | "yieldsToHost" | "cannotBlock" | "emulatesUndefined";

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
  iterator: true,
  proxy: true,
  promise: true,
  math: true,
  console: true,
  json: true,
  reflect: true,
  generator: true,
  arrayIterator: true,
  collectionIterator: true,
  stringIterator: true,
  lazyIterator: true,
  regexpStringIterator: true,
  weakHolder: true,
  disposableStack: true,
  asyncDisposableStack: true,
  globalFunction: true,
  keyedPromise: true,
  bigintArray: true,
  atomics: true,
  asyncGenerator: true,
  asyncFunction: true,
};

/**
 * (#8635) What a program has to expect of its objects if a text it cannot read made some of them: everything. What the
 * realm cannot serve is not here (`OwnObjectFacts`), nor whether it is a command: there each text answers for itself.
 */
export const WHOLE_RUNTIME_OBJECTS: Required<Omit<ProgramObjects, OwnObjectFacts>> = {
  present: true,
  functions: true,
  regexpSymbolMethods: new Set(REGEXP_SYMBOL_METHODS.map(({ name }) => name)),
  iteratorKey: true,
  holdsIterators: true,
  reachesIterator: true,
  storesIntoIterators: true,
  symbolKeys: new Set(Object.keys(WELL_KNOWN_SYMBOL_IDS) as WellKnownSymbolName[]),
  delegatesYield: true,
  derivedClasses: true,
  rawJson: true,
  schedulesAgents: true,
  tracksRejections: true,
  carriesAsyncContext: true,
  mathOwnProperties: true,
  mutableObjectStatics: true,
  globalObject: true,
  globalNames: true,
  argumentsObjects: true,
  argumentLists: true,
  listsOwnKeys: true,
  readsListedNames: true,
  queriesOwnKeys: true,
  readsDescriptors: true,
  realmFamilies: new Set(Object.keys(FAMILIES) as RealmFamily[]),
  wrappers: new Set(PRIMITIVE_OBJECT_CONSTRUCTORS),
  mayHoldStringObjects: true,
  staticValues: new Set(HELD_OBJECT_STATICS),
  prototypeMethodNames: new Set([...PROTOTYPE_METHOD_NAMES, ...NUMBER_DECIMAL_FORMAT_METHODS]),
  methodValues: new Set([
    ...VALUE_BUILTIN_NAMES,
    ...VALUE_CONSTRUCTORS.map(({ name }) => name),
    ...NATIVE_STRING_STATICS,
    ERROR_STACK,
    ERROR_CAPTURE_STACK_TRACE,
    ERROR_PREPARE_STACK_TRACE,
  ]),
  newTargetConstructors: new Set(VALUE_CONSTRUCTORS.filter(isNamedConstructor)),
  lazyIteratorNames: LAZY_ITERATOR_NAMES,
  regexpLegacyNames: REGEXP_LEGACY_NAMES,
  deletes: true,
  createsFromPrototype: true,
  moduleNamespaces: true,
  setsPrototypeOf: true,
  linksFresh: true,
  recompilesRegExp: true,
  resizableBuffers: true,
  spellsDecomposed: true,
  immutableBuffers: true,
  onlyRegExpPatterns: false,
};
