// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9508) `value instanceof F` in a program with sealed instances. The language looks for `F.prototype` among the
 * prototypes of the value. For a struct the class says it, where these hold:
 *
 * - F is one function of the program with a `prototype` of its own, always an object, and no `Symbol.hasInstance`.
 * - `F.prototype` had its last store before the struct's first instance. So whenever there is an instance, it is the
 *   object that the facts name.
 * - On the way from the struct to that object, each prototype is one object that never gets another prototype.
 *
 * Every other value has the walk, unless none of the objects that `F.prototype` ever is can be among its prototypes.
 * The analysis does not know what every built-in object inherits from (`Uint8Array.prototype`), nor which of them are
 * above a value from outside, so there each built-in object stands for all of them.
 */
import { lazily } from "../../shared/lazily.js";
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isPrimitive, join, type Known, objectsOf, only, openPart, type Type } from "../analysis/object-flow/known.js";
import { type AbstractObject, oneObject } from "../analysis/object-flow/objects.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { comparesPrototypes } from "./general-uses.js";
import { isOneOf } from "./sealed-calls.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import { prototypeSlot } from "./sealed-members.js";
import { BOOLEAN, type SealedShapes } from "./sealed-shapes.js";
import { isInstance } from "./sealed-values.js";

/**
 * What is known about an `instanceof` whose right side is one known function. (#10777) `Struct`: what the caller has
 * for an object that a test of its class tells from the rest. For the facts that is the constructor of a struct.
 */
export interface SealedInstanceTest<Struct = SealedConstructor> {
  /** Those whose objects all pass. */
  readonly passing: readonly Struct[];
  /** Whether no other of them gets there, nor an object that the language iterates by itself. */
  readonly areAllStructs: boolean;
  /** Whether another value gets there, and passes: `maybe` needs the walk. */
  readonly others: "none" | "fail" | "maybe";
}

/**
 * What is known at an `instanceof`; undefined where the walk finds no less. (#10777) `structs` names the objects that a
 * test of their class tells from the rest, each by what the caller tests it with.
 */
export function sealedInstanceTests<Struct = SealedConstructor>(
  known: KnownTypes,
  structs: { of(instance: AbstractObject): Struct | undefined },
): (node: ts.BinaryExpression) => SealedInstanceTest<Struct> | undefined {
  const { flow } = known;
  const objectsThat = (are: (object: AbstractObject) => boolean): Known => only(...[...flow.objects()].filter(are));
  const anyBuiltIn = lazily(() => objectsThat(({ isBuiltIn }) => isBuiltIn));
  /** What code outside the file can use as a prototype. */
  const fromOutside = lazily(() => {
    const handedOut = objectsThat(({ isHandedOut }) => isHandedOut);
    return join(flow.outside.anyObject, anyBuiltIn(), handedOut);
  });

  /** Whether one of `targets` can be among `prototypes` and all that these inherit from. */
  const mayInherit = (prototypes: readonly Known[], targets: ReadonlySet<AbstractObject>): boolean => {
    const seen = new Set<AbstractObject>();
    const pending = [...prototypes];
    for (const each of pending) {
      const unseen = objectsOf(each).filter((object) => !seen.has(object));
      if (unseen.some((object) => targets.has(object))) return true;
      unseen.forEach((object) => seen.add(object));
      pending.push(...unseen.flatMap(prototypesOf));
      if (each.open || unseen.some(({ isHandedOut }) => isHandedOut)) pending.push(fromOutside());
      else if (unseen.some(hasUnknownParent)) pending.push(anyBuiltIn());
    }
    return false;
  };

  /** Whether one of the values, of which none is a struct that passes, can have an object of `targets` above it. */
  const mayPass = (values: Known, targets: ReadonlySet<AbstractObject>): boolean =>
    [...values.types].some((type) => typeof type === "string" && !isPrimitive(type)) ||
    mayInherit([...objectsOf(values).flatMap(prototypesOf), openPart(values)], targets);

  return ({ left, right }) => {
    const target = known.expression(right);
    const fn = oneObject(target);
    if (!fn || !comparesPrototypes(target, known) || !keepsOwnPrototype(fn)) return undefined;
    const passes = (instance: AbstractObject): boolean => {
      if (!structs.of(instance) || fn.lastStore("prototype") >= instance.born) return false;
      const prototype = flow.clock.at(instance.born, () => flow.read(target, "prototype", right));
      return alwaysInherits(instance, oneObject(prototype));
    };
    const values = known.expression(left);
    const passing = new Set<Type>(objectsOf(values).filter(passes));
    const rest: Known = { types: new Set([...values.types].filter((type) => !passing.has(type))), open: values.open };
    const others =
      !rest.open && rest.types.size === 0
        ? "none"
        : mayPass(rest, new Set(objectsOf(fn.own("prototype"))))
          ? "maybe"
          : "fail";
    // Where no value gets there at all, nothing is known either.
    if (passing.size === 0 && others !== "fail") return undefined;
    return {
      passing: objectsOf({ types: passing }).map((instance) => structs.of(instance)!),
      areAllStructs: !objectsOf(rest).some((object) => structs.of(object) || object.isIterable),
      others,
    };
  };
}

/** Whether `fn` has a `prototype` of its own from the start, which only the stores that the file spells change. */
function keepsOwnPrototype(fn: AbstractObject): boolean {
  const { types, open } = fn.own("prototype");
  const areObjects = !open && [...types].every((type) => typeof type !== "string");
  const isInherited = [...fn.chain()].some(({ prototypes }) => prototypes.open !== undefined);
  return areObjects && !isInherited && !fn.isHandedOut && fn.names() !== undefined;
}

/** Whether `prototype` is always above the object: each step finds one object, and no store can change the next one. */
function alwaysInherits(object: AbstractObject, prototype: AbstractObject | undefined): boolean {
  const seen = new Set<AbstractObject>();
  let above = oneObject(object.prototypes);
  while (above && above !== prototype && !seen.has(above)) {
    seen.add(above);
    const isSpelled = !above.isHandedOut && above.names() !== undefined;
    above = isSpelled ? oneObject(above.prototypes) : undefined;
  }
  return above !== undefined && above === prototype;
}

/** What the object can inherit from: a store under a key that is not spelled can be one to `__proto__`. */
const prototypesOf = (object: AbstractObject): Known[] => [object.prototypes, object.storedAnywhere];

/** Whether the analysis may name another parent of the object than the language gives it. */
const hasUnknownParent = ({ isBuiltIn, origin }: AbstractObject): boolean =>
  isBuiltIn && origin.at !== "Object.prototype" && origin.at !== "Function.prototype";

/** `value instanceof target`, both evaluated. `readPrototype` is the [[Get]] of `target.prototype`. */
export type SealedInstanceTestLowering = (
  expr: ts.BinaryExpression,
  builder: IrFunctionBuilder,
  value: IrValueId,
  target: IrValueId,
  readPrototype: () => IrValueId,
) => IrValueId;

export function sealedInstanceTestLowering(
  tests: ReadonlyMap<ts.BinaryExpression, SealedInstanceTest>,
  shapes: SealedShapes,
): SealedInstanceTestLowering {
  return (expr, builder, value, target, readPrototype) => {
    const test = tests.get(expr);
    const walk = () => walkPrototypes(builder, shapes, value, target, readPrototype);
    if (!test) return walk();
    const { passing, areAllStructs, others } = test;
    const answer = (passes: boolean) => builder.emitConst({ kind: "bool", value: passes }, BOOLEAN);
    if (others === "none") return answer(true);
    if (passing.length === 0) return answer(false);
    const isPassing = areAllStructs
      ? isInstance(builder, value, shapes.commonOf(passing).shape)
      : isOneOf(builder, value, passing, shapes);
    const otherwise = others === "maybe" ? walk : () => answer(false);
    return builder.emitIfElseValue(isPassing, () => answer(true), otherwise, BOOLEAN);
  };
}

/**
 * The generic walk knows the prototypes from the first one on, so an instance's is compared here, after the walk that
 * also refuses a `target` that is no constructor.
 */
function walkPrototypes(
  builder: IrFunctionBuilder,
  { header }: SealedShapes,
  value: IrValueId,
  target: IrValueId,
  readPrototype: () => IrValueId,
): IrValueId {
  const generic = (operand: IrValueId) => builder.emitDynInstanceOf(operand, target);
  const ofInstance = (): IrValueId => {
    const prototype = prototypeSlot(builder, value, header);
    const inherits = generic(prototype);
    return builder.emitIfElseValue(
      inherits,
      () => inherits,
      () => builder.emitDynEq(prototype, readPrototype(), { loose: false, negate: false }),
      builder.typeOf(inherits),
    );
  };
  return builder.emitIfElseValue(builder.emitClassInstanceOf(value, header), ofInstance, () => generic(value), BOOLEAN);
}
