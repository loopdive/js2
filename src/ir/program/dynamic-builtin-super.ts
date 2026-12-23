// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8441) SuperCall's [[Construct]] of a realm built-in parent (§13.3.7.1): Construct(parent, arguments, new.target)
 * is the construction the parent's family writes for its own `new` (`dynamic-realm-construction.ts`), whose object then
 * takes its [[Prototype]] from new.target (GetPrototypeFromConstructor, §10.1.14).
 *
 * That prototype is the [[Prototype]] of `receiver`, the ordinary object the derived constructor's own [[Construct]]
 * already made from it. Linking after the construction is what the specification's order shows: reading a class's
 * `prototype`, which is fixed, runs no program code, and no construction hands its object out before it is done, except
 * a keyed collection's, which reads its adder off the object and so is linked before it adds.
 *
 * Only `Reflect.construct` passes a new.target that is no class, whose `prototype` may be no object. The new object then
 * has %Object.prototype%, where the built-in's own prototype is due ({@link unlessDefaultPrototype}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OBJECT_PROTOTYPE_ID, realmConstructorId, type HeritageConstructor } from "./builtin-prototype-keys.js";
import { argumentArray } from "./dynamic-array-like.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { dynamicCollectionConstruction } from "./dynamic-collections.js";
import { dateOfArguments } from "./dynamic-date.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, realmCall, type RealmConstruction } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** The operands of a `super(…)`: the parent, the new object new.target's `prototype` made, and the argument vector. */
export interface SuperOperands {
  readonly instr: IrInstr;
  readonly parent: IrValueId;
  readonly receiver: IrValueId;
  readonly list: IrValueId;
}

const OBJECT = realmConstructorId("Object") as HeritageConstructor;

/** The parents' identity tests: `Object`, and each realm constructor the program names as a class heritage. */
export const builtinSuperTests = (b: ObjectStaticBuilders, operands: SuperOperands): (() => BuiltinMethodTest)[] =>
  [...new Set([OBJECT, ...(b.program.objects.builtinHeritages ?? [])])].map((ctor) => () => {
    const construct = constructed(b, operands, ctor);
    const answer = ctor.id === OBJECT.id ? construct : unlessDefaultPrototype(b, operands, construct);
    return identityTest(b, operands.instr, ctor.id, operands.parent, answer);
  });

/**
 * `construct` where the new object's [[Prototype]] is not %Object.prototype%, else the abort: the object does not tell a
 * new.target whose `prototype` is %Object.prototype% from one whose `prototype` is no object.
 */
function unlessDefaultPrototype(b: ObjectStaticBuilders, { instr, receiver }: SuperOperands, construct: Arm): Arm {
  return (r) => {
    const prototype = b.fresh();
    const reason = "super() of a realm built-in constructor whose new.target gives the new object Object.prototype";
    const isDefault = identityTest(b, instr, OBJECT_PROTOTYPE_ID, prototype, (s) => b.abort(instr, reason, s));
    return [
      realmCall("js.object.get-prototype-of", [receiver], prototype),
      ...isDefault.instrs,
      b.branch(isDefault.cond, isDefault.answer, construct, r, CARRIER),
    ];
  };
}

/** `ctor`'s object with the [[Prototype]] of the new object; `Object`'s is the new object itself (§20.1.1.1 step 1). */
function constructed(b: ObjectStaticBuilders, operands: SuperOperands, ctor: HeritageConstructor): Arm {
  const { instr, receiver, list } = operands;
  const construction = (result: IrValueId): RealmConstruction => ({
    kind: "dyn.construct",
    callee: operands.parent,
    args: [],
    result,
    resultType: CARRIER,
    ...(instr.site === undefined ? {} : { site: instr.site }),
  });
  const link = (object: IrValueId): IrInstr[] => {
    const prototype = b.fresh();
    return [
      realmCall("js.object.get-prototype-of", [receiver], prototype),
      realmCall("js.object.set-prototype-link", [object, prototype]),
    ];
  };
  const withArguments =
    (count: number): Arm =>
    (r) => {
      const read = Array.from({ length: count }, (_, index) => argumentOf(b, list, index));
      const args = read.map(({ value }) => value);
      return [...read.flatMap(({ instrs }) => instrs), ...dynamicRealmConstruction(b, construction(r), ctor, args)];
    };
  const linked =
    (make: Arm): Arm =>
    (r) => {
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
    case "object":
      return (r) => [carried(receiver, r)];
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
    case "disposableStack":
      return linked(withArguments(0));
    case "error":
    case "regexp":
    case "buffer":
    case "sharedBuffer":
    case "typedArray":
    case "promise":
      return linked(withArguments(3));
  }
}
