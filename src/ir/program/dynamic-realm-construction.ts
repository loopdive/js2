// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A call or a `new` of a constructor the realm serves, written by its family's module: the one place that maps a
 * {@link RealmConstructor}'s family to its construction.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import { abstractConstruction } from "./dynamic-abstract-constructors.js";
import { dynamicArrayConstruction } from "./dynamic-array-constructors.js";
import { dynamicBigIntConstruction } from "./dynamic-bigint.js";
import { dynamicBufferConstruction } from "./dynamic-buffer.js";
import { dynamicCollectionConstruction } from "./dynamic-collections.js";
import { dynamicDateConstruction } from "./dynamic-date.js";
import { dynamicDisposableStackConstruction } from "./dynamic-disposable-stacks.js";
import { dynamicErrorConstruction } from "./dynamic-error-constructors.js";
import { dynamicObjectConstruction } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Allocation, RealmConstruction } from "./dynamic-realm-calls.js";
import { dynamicProxyConstruction } from "./dynamic-proxy.js";
import { dynamicPromiseConstruction } from "./dynamic-promise.js";
import { dynamicRegExpConstruction } from "./dynamic-regexp-construction.js";
import { dynamicSymbolConstruction } from "./dynamic-symbol.js";
import { dynamicTypedArrayConstruction } from "./dynamic-typed-array.js";
import { dynamicWeakHolderConstruction } from "./dynamic-weak-holders.js";
import { dynamicWrapperConstruction } from "./dynamic-wrapper-constructors.js";

/**
 * `ctor(...args)` or `new ctor(...args)` at `instr`, into its result. `allocate` is written around the allocation of
 * the families that run the program's code both before and after it (or allocate in one of several arms); around the
 * others' the caller writes it (`dynamic-builtin-construction.ts`).
 */
export function dynamicRealmConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor,
  args: readonly IrValueId[],
  allocate?: Allocation,
): IrInstr[] {
  switch (ctor.family) {
    case "error":
      return dynamicErrorConstruction(b, instr, ctor, args);
    case "wrapper":
      return dynamicWrapperConstruction(b, instr, ctor, args);
    case "date":
      return dynamicDateConstruction(b, instr, args);
    case "regexp":
      return dynamicRegExpConstruction(b, instr, args, allocate);
    case "array":
      return dynamicArrayConstruction(b, instr, args);
    case "object":
      return dynamicObjectConstruction(b, instr, args);
    // (#7557) CreateDynamicFunction parses source text: the eval lane's. (#10097) A host may refuse it, where it runs.
    case "function":
      return b.abort(instr, "Function(…) (dynamic code)", instr.result!);
    case "bigint":
      return dynamicBigIntConstruction(b, instr, args);
    case "symbol":
      return dynamicSymbolConstruction(b, instr, args);
    case "buffer":
    case "sharedBuffer":
      return dynamicBufferConstruction(b, instr, ctor, args, allocate);
    case "typedArray":
    case "bigintArray":
      return dynamicTypedArrayConstruction(b, instr, ctor.name, args, allocate);
    case "collection":
      return dynamicCollectionConstruction(b, instr, ctor, args, allocate);
    case "weakHolder":
      return dynamicWeakHolderConstruction(b, instr, ctor, args);
    case "proxy":
      return dynamicProxyConstruction(b, instr, args);
    case "promise":
      return dynamicPromiseConstruction(b, instr, args, allocate);
    case "disposableStack":
    case "asyncDisposableStack":
      return dynamicDisposableStackConstruction(b, instr, ctor.family);
    case "iterator":
      return abstractConstruction(b, instr, "Iterator")(instr.result!);
  }
}
