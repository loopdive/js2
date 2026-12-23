// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { HELD_OBJECT_STATICS, NATIVE_WRAPPER_CONSTRUCTORS } from "../../runtime/contracts/native-realm-catalog.js";
import {
  FAMILY_PRIMITIVES,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  type FamilyPrimitive,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";

/**
 * What a text answers for itself: a RegExp literal with match indices, a protocol of RegExp that the source may replace
 * (`Symbol.match`), and the built-in constructors its classes extend. `super(…)` of any other one is a run-time abort.
 */
type OwnObjectFacts = "regexpUnbuiltMatchParts" | "namesSymbol" | "builtinHeritages";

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
  asyncFunction: true,
  atomics: true,
};

/**
 * (#8635) What a program has to expect of its objects if a text it cannot read made some of them: everything. What the
 * realm cannot serve is not here (`OwnObjectFacts`): there each text answers for itself.
 */
export const WHOLE_RUNTIME_OBJECTS: Required<Omit<ProgramObjects, OwnObjectFacts>> = {
  present: true,
  functions: true,
  iteratorKey: true,
  delegatesYield: true,
  derivedClasses: true,
  regexpSubclasses: true,
  mathOwnProperties: true,
  mutableObjectStatics: true,
  globalObject: true,
  argumentsObjects: true,
  argumentLists: true,
  listsOwnKeys: true,
  readsDescriptors: true,
  realmFamilies: new Set(Object.keys(FAMILIES) as RealmFamily[]),
  wrappers: new Set(NATIVE_WRAPPER_CONSTRUCTORS),
  familyPrototypes: new Set(Object.keys(FAMILY_PRIMITIVES) as FamilyPrimitive[]),
  mayHoldStringObjects: true,
  staticValues: new Set(HELD_OBJECT_STATICS),
  prototypeMethodNames: PROTOTYPE_METHOD_NAMES,
  methodValues: VALUE_BUILTIN_NAMES,
  deletes: true,
  createsFromPrototype: true,
};
