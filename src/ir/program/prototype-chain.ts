// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Whether an object is on the [[Prototype]] chain of another: OrdinaryHasInstance's step 6 (`instanceof`) and
 * Object.prototype.isPrototypeOf; and (#9116) the walk by [[GetPrototypeOf]] itself. An ordinary object's chain ((#7354 G1) an error's included) is the realm's to walk; a
 * function's holds built-in prototypes alone; (#9082) a proxy's is walked by its [[GetPrototypeOf]].
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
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
  crossesRealms,
  holdsFamily,
  isOrdinaryObject,
  objectKinds,
  type CarrierKind,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-types.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";

type InheritanceBuilders = ChainBuilders & Pick<ObjectStaticBuilders, "program">;
const no: Arm = (r) => [booleanConst(false, r)];

/** Whether `prototype` is on the chain of the once-evaluated object `object`, a Boolean. */
export const inheritsFrom =
  (b: InheritanceBuilders, instr: IrInstr, object: IrValueId, prototype: IrValueId): Arm =>
  (result) =>
    b.answeringProxies.kindChain(
      instr,
      object,
      result,
      (kind, r) => {
        if (kind === "proxy") return [sharedObjectOperation("inherits", [object, prototype], r)];
        if (isOrdinaryObject(kind)) return [realmCall("js.object.inherits", [object, prototype], r)];
        return functionChainAnswer(b, instr, object, prototype, r);
      },
      b.kinds.kindsOf(object).filter((kind) => IS_OBJECT[kind]),
      BOOLEAN,
    );

/**
 * The walk from `start`, an object or a nullish value, by [[GetPrototypeOf]] while the visited value is of `kinds` and `goesOn` with its
 * prototype; `end` is the value it stops at.
 */
export function prototypeWalk(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  start: IrValueId,
  kinds: readonly CarrierKind[],
  goesOn: (next: IrValueId) => Arm = () => (r) => [booleanConst(true, r)],
): { readonly instrs: IrInstr[]; readonly end: IrValueId } {
  const cursor = b.slot("prototype chain", VALUE);
  const reachable = [...objectKinds(b.admitted), "null"] as const;
  const [visited, reached] = [slotValue(b, cursor, reachable), slotValue(b, cursor, reachable)];
  const [is, proceed] = [b.fresh(), b.fresh()];
  const step: Arm = (r) => {
    const next = b.fresh();
    return [objectOperation(b, "get-prototype-of", [visited.value], next), writeSlot(cursor, next), ...goesOn(next)(r)];
  };
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [visited.read, ...b.anyKind(instr, kinds, visited.value, is), b.branch(is, step, no, proceed, BOOLEAN)],
    condValue: proceed,
    body: [],
    result: null,
    resultType: null,
  };
  return { instrs: [writeSlot(cursor, start), walk, reached.read], end: reached.value };
}

/** {@link inheritsFrom} of a proxy: the walk by [[GetPrototypeOf]] up to the first object that is none. */
export function proxyInherits(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, prototype: IrValueId): Arm {
  const found = b.fresh();
  const { instrs, end } = prototypeWalk(b, instr, proxy, ["proxy"], (next) => (r) => {
    const same = b.fresh();
    return [
      realmCall("js.object.same-value", [next, prototype], same),
      { kind: "unary", op: "i32.eqz", rand: same, result: r, resultType: BOOLEAN },
    ];
  });
  const above: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      end,
      (kind) => kind === "null",
      no,
      () => inheritsFrom(b, instr, end, prototype),
      r,
      BOOLEAN,
    );
  return (r) => [
    ...instrs,
    realmCall("js.object.same-value", [end, prototype], found),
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
function heritageWalkTest(b: ChainBuilders, instr: IrInstr, prototype: IrValueId): BuiltinMethodTest {
  const isFunction = b.callable(instr, prototype);
  return {
    ...isFunction,
    answer: (s) => [...b.abort(instr, "a function's [[Prototype]] walk through a class heritage", b.fresh()), ...no(s)],
  };
}

/**
 * The answer of a walk over the function `fn`'s [[Prototype]] chain for `prototype` (OrdinaryHasInstance's step 6,
 * isPrototypeOf's step 3): false, but (#7574) `true` where the program holds the Object family and `prototype`
 * is the realm's root, which ends every function's chain, (#7557) where it holds the Function family and `prototype`
 * is %Function.prototype%, on every function's chain but its own, (#8130, #8386) where it holds a generator family and
 * `prototype` is the [[Prototype]] of its functions, whether that is `fn`'s, (#8138)
 * where it holds both and `prototype` is %Function%, whether that is `fn`'s (%GeneratorFunction%'s), and where
 * the program holds the Error family and `prototype` is `%Error%` the run-time abort, which ends the program before the
 * arm's own (unread) answer (`dynamic-error-constructors.ts`), as (#8167) where `prototype` is a function in a program
 * that defines derived classes ({@link heritageWalkTest}). (#8781) Those answers name the running realm's prototypes; a
 * program that makes realms walks the links instead ({@link functionChainWalk}).
 */
function functionChainAnswer(
  b: InheritanceBuilders,
  instr: IrInstr,
  fn: IrValueId,
  prototype: IrValueId,
  r: IrValueId,
): IrInstr[] {
  const { program } = b;
  if (crossesRealms(program)) return [sharedCall(instr, FUNCTION_CHAIN_HELPER, [fn, prototype], r, BOOLEAN)];
  const yes: Arm = (s) => [booleanConst(true, s)];
  // Function.prototype's own [[Prototype]] is the root.
  const functionPrototype = (s: IrValueId): IrInstr[] => {
    const own = identityTest(b, instr, FUNCTION_PROTOTYPE_ID, fn, no);
    return [...own.instrs, b.branch(own.cond, own.answer, yes, s, BOOLEAN)];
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
    ...(program.objects.derivedClasses ? [() => heritageWalkTest(b, instr, prototype)] : []),
  ];
  return builtinMethodChain(b, tests, no, BOOLEAN)(r);
}

/** (#8781) The helper symbol of the walk over a function's [[Prototype]] links ({@link functionChainWalk}). */
export const FUNCTION_CHAIN_HELPER = "__ir_function_chain";

/** (#8781) The shared function of {@link functionChainWalk}, if `symbol` names it. */
export const sharedFunctionChain = (symbol: string): SharedFunction | undefined =>
  symbol === FUNCTION_CHAIN_HELPER
    ? { name: "__function_chain", parameters: ["fn", "prototype"], result: BOOLEAN }
    : undefined;

/**
 * (#8781) The body of the shared function: whether `prototype` is on the chain of the function `fn` (its first
 * operand), by its links, not by the names of the running realm's prototypes, since `fn` may be another realm's. A
 * function's link is a function or an ordinary object (`js.object.get-prototype-of`, which stops at a link it cannot
 * name); the walk goes on by this function for the one and by `js.object.inherits` for the other.
 */
export function functionChainWalk(b: ChainBuilders, call: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [fn, prototype] = call.args as [IrValueId, IrValueId];
  const [parent, same] = [b.fresh(), b.fresh()];
  const further: Arm = (r) => {
    const callable = b.callable(call, parent);
    return [
      ...callable.instrs,
      b.branch(
        callable.cond,
        (s) => [sharedCall(call, FUNCTION_CHAIN_HELPER, [parent, prototype], s, BOOLEAN)],
        (s) => [realmCall("js.object.inherits", [parent, prototype], s)],
        r,
        BOOLEAN,
      ),
    ];
  };
  return [
    realmCall("js.object.get-prototype-of", [fn], parent),
    b.intrinsic(call, "js.value.strict_eq", [parent, prototype], same),
    b.branch(same, (s) => [booleanConst(true, s)], further, call.result!, BOOLEAN),
  ];
}
