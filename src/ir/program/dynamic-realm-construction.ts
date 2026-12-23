// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A call or a `new` of a constructor the realm serves, written by its family's module: the one place that maps a
 * {@link RealmConstructor}'s family to its construction.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import { dynamicArrayConstruction } from "./dynamic-array-constructors.js";
import { dynamicBigIntConstruction } from "./dynamic-bigint.js";
import { dynamicBufferConstruction } from "./dynamic-buffer.js";
import { dynamicCollectionConstruction } from "./dynamic-collections.js";
import { dynamicDateConstruction } from "./dynamic-date.js";
import { dynamicDisposableStackConstruction } from "./dynamic-disposable-stacks.js";
import { dynamicErrorConstruction } from "./dynamic-error-constructors.js";
import { dynamicObjectConstruction } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { RealmConstruction } from "./dynamic-realm-calls.js";
import { dynamicProxyConstruction } from "./dynamic-proxy.js";
import { dynamicPromiseConstruction } from "./dynamic-promise.js";
import { dynamicRegExpConstruction } from "./dynamic-regexp-construction.js";
import { dynamicSymbolConstruction } from "./dynamic-symbol.js";
import { dynamicTypedArrayConstruction } from "./dynamic-typed-array.js";
import { dynamicWeakHolderConstruction } from "./dynamic-weak-holders.js";
import { gap } from "./dynamic-value-gap.js";
import { dynamicWrapperConstruction } from "./dynamic-wrapper-constructors.js";

/** `ctor(...args)` or `new ctor(...args)` at `instr`, into its result. */
export function dynamicRealmConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor,
  args: readonly IrValueId[],
): IrInstr[] {
  switch (ctor.family) {
    case "error":
      return dynamicErrorConstruction(b, instr, ctor, args);
    case "wrapper":
      return dynamicWrapperConstruction(b, instr, ctor, args);
    case "date":
      return dynamicDateConstruction(b, instr, args);
    case "regexp":
      return dynamicRegExpConstruction(b, instr, args);
    case "array":
      return dynamicArrayConstruction(b, instr, args);
    case "object":
      return dynamicObjectConstruction(b, instr, args);
    // (#7557) CreateDynamicFunction parses source text: the eval lane's.
    case "function":
      return gap("Function(…) (dynamic code)");
    case "bigint":
      return dynamicBigIntConstruction(b, instr, args);
    case "symbol":
      return dynamicSymbolConstruction(b, instr, args);
    case "buffer":
    case "sharedBuffer":
      return dynamicBufferConstruction(b, instr, ctor, args);
    case "typedArray":
      return dynamicTypedArrayConstruction(b, instr, ctor.name, args);
    case "collection":
      return dynamicCollectionConstruction(b, instr, ctor, args);
    case "weakHolder":
      return dynamicWeakHolderConstruction(b, instr, ctor, args);
    case "proxy":
      return dynamicProxyConstruction(b, instr, args);
    case "promise":
      return dynamicPromiseConstruction(b, instr, args);
    case "disposableStack":
      return dynamicDisposableStackConstruction(b, instr);
  }
}
