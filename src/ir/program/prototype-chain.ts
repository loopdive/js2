// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Whether an object is on the [[Prototype]] chain of another: OrdinaryHasInstance's step 6 (`instanceof`) and
 * Object.prototype.isPrototypeOf. An ordinary object's chain ((#7354 G1) an error's included) is the realm's to walk; a
 * function's holds built-in prototypes alone; (#9082) a proxy's is walked by its [[GetPrototypeOf]].
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  ERROR_ID,
  FUNCTION_KINDS,
  FUNCTION_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_ID,
  heldFunctionConstructors,
} from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { VALUE, slotValue, writeSlot } from "./dynamic-index-loop.js";
import { objectOperation, sharedObjectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import {
  IS_OBJECT,
  holdsFamily,
  isOrdinaryObject,
  objectKinds,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-types.js";

/** Whether `prototype` is on the chain of the once-evaluated object `object`, a Boolean. */
export const inheritsFrom =
  (
    b: ChainBuilders & Pick<ObjectStaticBuilders, "program">,
    instr: IrInstr,
    object: IrValueId,
    prototype: IrValueId,
  ): Arm =>
  (result) =>
    b.answeringProxies.kindChain(
      instr,
      object,
      result,
      (kind, r) => {
        if (kind === "proxy") return [sharedObjectOperation("inherits", [object, prototype], r)];
        if (isOrdinaryObject(kind)) return [realmCall("js.object.inherits", [object, prototype], r)];
        return functionChainAnswer(b, instr, b.program, object, prototype, (s) => [booleanConst(false, s)], r, BOOLEAN);
      },
      b.kinds.kindsOf(object).filter((kind) => IS_OBJECT[kind]),
      BOOLEAN,
    );

/** {@link inheritsFrom} of a proxy: the walk by [[GetPrototypeOf]] up to the first object that is none. */
export function proxyInherits(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, prototype: IrValueId): Arm {
  const objects = objectKinds(b.admitted);
  const cursor = b.slot("prototype chain", VALUE);
  const [visited, reached] = [slotValue(b, cursor, objects), slotValue(b, cursor, [...objects, "null"])];
  const no: Arm = (r) => [booleanConst(false, r)];
  const [is, proceed, found] = [b.fresh(), b.fresh(), b.fresh()];
  const step: Arm = (r) => {
    const [next, same] = [b.fresh(), b.fresh()];
    return [
      objectOperation(b, "get-prototype-of", [visited.value], next),
      writeSlot(cursor, next),
      realmCall("js.object.same-value", [next, prototype], same),
      { kind: "unary", op: "i32.eqz", rand: same, result: r, resultType: BOOLEAN },
    ];
  };
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [
      visited.read,
      ...b.kindTest(instr, "proxy", visited.value, is, BOOLEAN),
      b.branch(is, step, no, proceed, BOOLEAN),
    ],
    condValue: proceed,
    body: [],
    result: null,
    resultType: null,
  };
  const above: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      reached.value,
      (kind) => kind === "null",
      no,
      () => inheritsFrom(b, instr, reached.value, prototype),
      r,
      BOOLEAN,
    );
  return (r) => [
    writeSlot(cursor, proxy),
    walk,
    reached.read,
    realmCall("js.object.same-value", [reached.value, prototype], found),
    b.branch(found, (s) => [booleanConst(true, s)], above, r, BOOLEAN),
  ];
}

/** (#7486) The reason of the walk's run-time abort. */
const ERROR_WALK = "a function's [[Prototype]] walk for %Error%";

/**
 * (#8167) Where the program defines derived classes, a function's chain may pass through program functions (the
 * heritages its constructor links to), which the walk does not model: `prototype` being a function is the run-time
 * abort. No program object but a function is on a function's chain.
 */
function heritageWalkTest(b: ChainBuilders, instr: IrInstr, prototype: IrValueId, no: Arm): BuiltinMethodTest {
  const isFunction = b.callable(instr, prototype);
  return {
    ...isFunction,
    answer: (s) => [...b.abort(instr, "a function's [[Prototype]] walk through a class heritage", b.fresh()), ...no(s)],
  };
}

/**
 * The answer of a walk over the function `fn`'s [[Prototype]] chain for `prototype` (OrdinaryHasInstance's step 6,
 * isPrototypeOf's step 3): `no` (false), but (#7574) `true` where the program holds the Object family and `prototype`
 * is the realm's root, which ends every function's chain, (#7557) where it holds the Function family and `prototype`
 * is %Function.prototype%, on every function's chain but its own, (#8130, #8386) where it holds a generator family and
 * `prototype` is the [[Prototype]] of its functions, whether that is `fn`'s, (#8138)
 * where it holds both and `prototype` is %Function%, whether that is `fn`'s (%GeneratorFunction%'s), and where
 * the program holds the Error family and `prototype` is `%Error%` the run-time abort, which ends the program before the
 * arm's own (unread) answer (`dynamic-error-constructors.ts`), as (#8167) where `prototype` is a function in a program
 * that defines derived classes ({@link heritageWalkTest}).
 */
function functionChainAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  fn: IrValueId,
  prototype: IrValueId,
  no: (r: IrValueId) => IrInstr[],
  r: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const yes = (s: IrValueId): IrInstr[] => [booleanConst(true, s)];
  // Function.prototype's own [[Prototype]] is the root.
  const functionPrototype = (s: IrValueId): IrInstr[] => {
    const own = identityTest(b, instr, FUNCTION_PROTOTYPE_ID, fn, no);
    return [...own.instrs, b.branch(own.cond, own.answer, yes, s, resultType)];
  };
  // `prototype` is the realm's `id`, on `fn`'s chain only as its [[Prototype]]: only the immediate one is read. That is
  // exact while no function's chain reaches one of `FUNCTION_KINDS`' prototypes or %Function% further up: (#8167) a class
  // whose heritage is a generator function throws (no constructor), one that names `Function` as its heritage is
  // refused at select (its `extends` clause), one of a held %GeneratorFunction% has that as its immediate one, and
  // Object.setPrototypeOf of a function aborts
  // (tests/issue-8138-ir-generator-function-constructor.test.ts).
  const parentTest = (id: string) => () =>
    identityTest(b, instr, id, prototype, (s) => {
      const [parent, expected] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.get-prototype-of", [fn], parent),
        ...b.realmIntrinsic(id, expected),
        b.intrinsic(instr, "js.value.strict_eq", [parent, expected], s),
      ];
    });
  const tests = [
    ...(holdsFamily(program, "object") ? [() => identityTest(b, instr, OBJECT_PROTOTYPE_ID, prototype, yes)] : []),
    ...FUNCTION_KINDS.filter(({ family }) => holdsFamily(program, family)).map(({ prototype: id }) => parentTest(id)),
    ...(heldFunctionConstructors((family) => holdsFamily(program, family)).length ? [parentTest("%Function%")] : []),
    ...(holdsFamily(program, "function")
      ? [() => identityTest(b, instr, FUNCTION_PROTOTYPE_ID, prototype, functionPrototype)]
      : []),
    ...(holdsFamily(program, "error")
      ? [() => identityTest(b, instr, ERROR_ID, prototype, (s) => [...b.abort(instr, ERROR_WALK, b.fresh()), ...no(s)])]
      : []),
    ...(program.objects.derivedClasses ? [() => heritageWalkTest(b, instr, prototype, no)] : []),
  ];
  return builtinMethodChain(b, tests, no, resultType)(r);
}
