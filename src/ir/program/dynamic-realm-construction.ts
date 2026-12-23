// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A call or a `new` of a constructor the realm serves, written by its family's module: the one place that maps a
 * {@link RealmConstructor}'s family to its construction, over arguments the site spells or (#8441, #8689) an argument
 * vector.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import { dynamicArrayConstruction } from "./dynamic-array-constructors.js";
import { argumentArray } from "./dynamic-array-like.js";
import { dynamicBigIntConstruction } from "./dynamic-bigint.js";
import { dynamicBufferConstruction } from "./dynamic-buffer.js";
import { dynamicCollectionConstruction } from "./dynamic-collections.js";
import { dateOfArguments, dynamicDateConstruction } from "./dynamic-date.js";
import { dynamicErrorConstruction } from "./dynamic-error-constructors.js";
import { dynamicObjectConstruction } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, type RealmConstruction } from "./dynamic-realm-calls.js";
import { dynamicProxyConstruction } from "./dynamic-proxy.js";
import { dynamicPromiseConstruction } from "./dynamic-promise.js";
import { dynamicRegExpConstruction } from "./dynamic-regexp-construction.js";
import { dynamicSymbolConstruction } from "./dynamic-symbol.js";
import { dynamicTypedArrayConstruction } from "./dynamic-typed-array.js";
import type { Arm } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import { CARRIER, booleanOf, numberConst } from "./dynamic-value-types.js";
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
      return dynamicBufferConstruction(b, instr, ctor, args);
    case "typedArray":
      return dynamicTypedArrayConstruction(b, instr, ctor.name, args);
    case "collection":
      return dynamicCollectionConstruction(b, instr, ctor, args);
    case "proxy":
      return dynamicProxyConstruction(b, instr, args);
    case "promise":
      return dynamicPromiseConstruction(b, instr, args);
  }
}

/** `new callee(…)` at `instr`, into `result`; its family's module reads the arguments it is given beside it. */
export const constructionAt = (instr: IrInstr, callee: IrValueId, result: IrValueId): RealmConstruction => ({
  kind: "dyn.construct",
  callee,
  args: [],
  result,
  resultType: CARRIER,
  ...(instr.site === undefined ? {} : { site: instr.site }),
});

/** `new ctor(…list)` at `instr` of the constructor `ctor`, the value `callee`, over the argument vector `list`. */
export function constructOverList(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  ctor: RealmConstructor,
  list: IrValueId,
): Arm {
  const withArguments =
    (count: number): Arm =>
    (r) => {
      const read = Array.from({ length: count }, (_, index) => argumentOf(b, list, index));
      const args = read.map(({ value }) => value);
      return [
        ...read.flatMap(({ instrs }) => instrs),
        ...dynamicRealmConstruction(b, constructionAt(instr, callee, r), ctor, args),
      ];
    };
  /** A missing argument is read as `undefined`, so only a constructor that tells the two apart asks the count. */
  const wherePassed =
    (count: number, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      const [passed, wanted, test] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        argumentCount(list, passed),
        numberConst(count, wanted),
        booleanOf("f64.eq", passed, wanted, test),
        b.branch(test, then, otherwise, r, CARRIER),
      ];
    };
  switch (ctor.family) {
    case "wrapper":
      return wherePassed(0, withArguments(0), withArguments(1));
    case "date":
      return wherePassed(
        0,
        withArguments(0),
        wherePassed(1, withArguments(1), (r) => dateOfArguments(b, { instr, args: [], argumentVector: list }, r)),
      );
    case "array":
      return wherePassed(1, withArguments(1), (r) => argumentArray(b, list, undefined, r));
    // Their `new` throws the TypeError.
    case "symbol":
    case "bigint":
      return withArguments(0);
    default:
      return withArguments(3);
  }
}
