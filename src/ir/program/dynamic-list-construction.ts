// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8441, #8654) The construction of a realm constructor over an argument list known only at run time: a `super(…)`'s
 * (`dynamic-builtin-super.ts`), and `Reflect.construct`'s or a call's through a value (`dynamic-held-constructors.ts`). It is the family's own construction (`dynamic-realm-construction.ts`) over the
 * arguments it reads.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import { argumentArray } from "./dynamic-array-like.js";
import { dynamicCollectionConstruction } from "./dynamic-collections.js";
import { dateOfArguments } from "./dynamic-date.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, type RealmConstruction } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** The most arguments a realm constructor other than Array and Date reads (AggregateError's three). */
const CONSTRUCTOR_ARGUMENTS = 3;

/**
 * Construct(`ctor`, `list`) at `instr`, `callee` being the constructor's value and `list` an argument vector. `link`
 * runs on the new object before the program can reach it: a keyed collection's before its entries are added, since that
 * reads the adder off it.
 */
export function constructionOfList(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  ctor: RealmConstructor,
  list: IrValueId,
  link?: (object: IrValueId) => IrInstr[],
): Arm {
  const construction = (result: IrValueId): RealmConstruction => ({
    kind: "dyn.construct",
    callee,
    args: [],
    result,
    resultType: CARRIER,
    ...(instr.site === undefined ? {} : { site: instr.site }),
  });
  const withArguments =
    (count: number): Arm =>
    (r) => {
      const read = Array.from({ length: count }, (_, index) => argumentOf(b, list, index));
      const args = read.map(({ value }) => value);
      return [...read.flatMap(({ instrs }) => instrs), ...dynamicRealmConstruction(b, construction(r), ctor, args)];
    };
  const linked = (make: Arm): Arm =>
    link === undefined
      ? make
      : (r) => {
          const object = b.fresh();
          return [...make(object), ...link(object), carried(object, r)];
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
      return linked(wherePassed(0, withArguments(0), withArguments(1)));
    case "date":
      return linked(
        wherePassed(
          0,
          withArguments(0),
          wherePassed(1, withArguments(1), (r) => dateOfArguments(b, { instr, args: [], argumentVector: list }, r)),
        ),
      );
    case "array":
      return linked(wherePassed(1, withArguments(1), (r) => argumentArray(b, list, undefined, r)));
    case "collection":
      return (r) => {
        const { instrs, value } = argumentOf(b, list, 0);
        return [...instrs, ...dynamicCollectionConstruction(b, construction(r), ctor, [value], link)];
      };
    // Their `new` throws the TypeError.
    case "symbol":
    case "bigint":
      return withArguments(0);
    default:
      return linked(withArguments(CONSTRUCTOR_ARGUMENTS));
  }
}
