// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O2b, F1, F2) OrdinaryToPrimitive (§7.1.1.1) of the object and function kinds, decided at run time: the one
 * builder ToString, ToNumber and `+` share (`TO_STRING_ARM`, `TO_NUMBER_ARM`, `ADD_ROLE`).
 *
 * For each name in hint order the method is Got; a callable one is called with the object as `this` (the native
 * dispatcher, `js.closure.call:0`) and its result answers if it is a primitive, and a non-callable one is skipped
 * (step 2.b). A method the object does not hold is the realm's: Object.prototype's `valueOf` answers the object (not a
 * primitive, so it is skipped too: the realm's Get answers `undefined` for it, which is skipped the same way) and its
 * `toString` "[object Object]", (#7671) but in a program that can leave an object without the `toString` that constant
 * stands for (`ToPrimitiveBuilders.rootToString`); (F1b) a function's absent `toString` is Function.prototype.toString,
 * the source text the closure does not carry, which the caller answers (`ToPrimitiveAnswer.text`). (#7574) Where the
 * realm's root holds its own conversion methods, the chain's Get is an object's whole answer (a method its chain lacks
 * is absent: a null-prototype chain, a deleted method), and a function's `toString` is the one it owns, else (#7557)
 * the one the program wrote on Function.prototype (`ToPrimitiveBuilders.functionPrototype`), else
 * Function.prototype's own, never the root's behind it (`ToPrimitiveBuilders.hasOwn`). In a program that creates no
 * function value no method can be callable, so only `toString` is consulted. `@@toPrimitive` (§7.1.1 step 2) is reachable only
 * by naming `Symbol`, and such a program refuses by name. (#7354 G1) An error's `toString` is the realm's
 * Error.prototype.toString, which the dispatcher cannot call: recognised by identity and answered here; (#7561) so are
 * a wrapper's `valueOf` and `toString` (`dynamic-builtin-methods.ts`).
 */
import type { IrInstr, IrType, IrValueId } from "../core/nodes.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { realmCall, typeError, type RealmErrorBuilders } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { builtinMethodChain, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";

/** ToPrimitive's hint: `string` for ToString, `number` for ToNumber and (as `default`) for `+`. */
export type ToPrimitiveHint = "string" | "number";

/** What the caller makes of the primitive (ToString's string, ToNumber's number, or `+`'s carrier value). */
export interface ToPrimitiveAnswer {
  readonly type: IrType;
  /**
   * The answer from a built-in `toString`'s text: Object.prototype's, or (`undefined`) Function.prototype's source
   * text. Also the never-produced value of the TypeError arm (`""`).
   */
  readonly text: (value: string | undefined, result: IrValueId) => IrInstr[];
  /** (#7354 A1) The run-time abort, as the answer it never produces: the abort's text is the answer's operand. */
  readonly unsupported: (result: IrValueId) => IrInstr[];
  /** The answer from the primitive a source method returned, a carrier value of a primitive kind. */
  readonly primitive: (value: IrValueId, result: IrValueId) => IrInstr[];
}

/** The builders OrdinaryToPrimitive is written with. */
export interface ToPrimitiveBuilders extends RealmErrorBuilders {
  readonly branch: (
    cond: IrValueId,
    then: (result: IrValueId) => IrInstr[],
    else_: (result: IrValueId) => IrInstr[],
    result: IrValueId,
    resultType: IrType,
  ) => IrInstr;
  /** Where the program creates function values: `js.value.is_function` of `value` into `result`. */
  readonly isCallable: ((value: IrValueId, result: IrValueId) => IrInstr) | undefined;
  /** Whether the carrier `value` holds a primitive (none of the program's object kinds), into `result`. */
  readonly isPrimitive: (value: IrValueId, result: IrValueId) => IrInstr[];
  /**
   * (#7354 G1, #7561) The realm's conversion methods a method read under `name` may be (`conversionMethodTests`):
   * built-ins the dispatcher cannot call, each tested on the method read and answered here.
   */
  readonly builtins: (name: string, method: IrValueId, object: IrValueId) => readonly (() => BuiltinMethodTest)[];
  /**
   * (#7354 G1) Where the program creates no source function, every callable method is a built-in, which the
   * dispatcher could only abort for: the run-time abort itself, as a carrier answer.
   */
  readonly builtinOnly?: (result: IrValueId) => IrInstr[];
  /**
   * (#7574) Where the realm's root holds its conversion methods (the program holds the Object family): whether `object`
   * owns `key` (HasOwnProperty), into the i32 `result`.
   */
  readonly hasOwn?: (object: IrValueId, key: IrValueId, result: IrValueId) => IrInstr[];
  /**
   * (#7557) Where the program holds the Function family, and so can write Function.prototype: the realm's
   * Function.prototype, into `result`.
   */
  readonly functionPrototype?: (result: IrValueId) => IrInstr[];
  /**
   * (#7671) Where the root holds no `toString` and the program can leave an object's realm chain without the one
   * "[object Object]" stands for (`ProgramObjects.deletes`, `createsFromPrototype`): Object.prototype.toString of
   * `object`, a carrier string into `result`, or the run-time abort where its chain may not end at the root.
   */
  readonly rootToString?: (object: IrValueId, result: IrValueId) => IrInstr[];
  /** (#7354 A1) Where the program holds arrays: whether `object` is one (its brand), into the i32 `result`. */
  readonly isDate?: (object: IrValueId, result: IrValueId) => IrInstr[];
  readonly isArray?: (object: IrValueId, result: IrValueId) => IrInstr[];
}

/**
 * OrdinaryToPrimitive of the once-evaluated `object` (an ordinary object, or (F1b) a function value) with `hint`: the
 * caller's `answer` of the primitive into `result`, or a TypeError.
 */
export function ordinaryToPrimitive(
  b: ToPrimitiveBuilders,
  program: LegalizationProgram,
  object: IrValueId,
  hint: ToPrimitiveHint,
  result: IrValueId,
  kind: "object" | "function",
  answer: ToPrimitiveAnswer,
): IrInstr[] {
  if (program.objects.namesSymbol) gap("ToPrimitive of an object in a program that names 'Symbol'");
  // Without a callable kind `valueOf` is skipped whether held or not, so it is not consulted at all: the answers are
  // the same, and a program without function values keeps the bytes it had before F1.
  const names = !b.isCallable ? ["toString"] : hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
  // An object's `toString` where its realm chain holds none: the root's own, which the realm lacks.
  const rootToString = (r: IrValueId): IrInstr[] => {
    if (!b.rootToString) return answer.text("[object Object]", r);
    const tag = b.fresh();
    return [...b.rootToString(object, tag), ...answer.primitive(tag, r)];
  };
  // The method `names[index]` and the ones after it, into `r`.
  const step = (index: number, r: IrValueId): IrInstr[] => {
    const name = names[index];
    // The TypeError does not complete; the text only gives the arm its value.
    if (name === undefined) return [...typeError(b, "Cannot convert object to primitive value"), ...answer.text("", r)];
    const [text, key] = [b.fresh(), b.fresh()];
    const next = (s: IrValueId) => step(index + 1, s);
    const method = (s: IrValueId) => callIfCallable(b, name, object, key, answer, next, s);
    const named: IrInstr[] = [
      b.text(name, text),
      { kind: "coerce.to_externref", value: text, result: key, resultType: b.carrier },
    ];
    // Only a `toString` the realm lacks has an answer of its own; an absent method is skipped like any non-callable
    // one. A root that holds its `toString` leaves an object's chain none to lack.
    if (name !== "toString" || (b.hasOwn && kind === "object")) return [...named, ...method(r)];
    const absent = kind === "object" ? rootToString : (s: IrValueId) => answer.text(undefined, s);
    const where = (holds: (held: IrValueId) => IrInstr[], otherwise: (s: IrValueId) => IrInstr[]) => {
      const held = b.fresh();
      return (s: IrValueId): IrInstr[] => [...holds(held), b.branch(held, method, otherwise, s, answer.type)];
    };
    const { hasOwn, functionPrototype } = b;
    if (!hasOwn) return [...named, ...where((held) => [realmCall("js.object.has", [object, key], held)], absent)(r)];
    // The realm lacks Function.prototype's `toString`, so a chain read would find the root's behind it: a function's is
    // the one it owns, else the one the program wrote on Function.prototype.
    const prototype = b.fresh();
    const written = functionPrototype
      ? (s: IrValueId) => [...functionPrototype(prototype), ...where((held) => hasOwn(prototype, key, held), absent)(s)]
      : absent;
    return [...named, ...where((held) => hasOwn(object, key, held), written)(r)];
  };
  // (#7354 A1) An array's `toString` is Array.prototype's (`join`), which the realm does not hold yet: whatever
  // its chain holds (a program may write Object.prototype's `toString` / `valueOf`), an array aborts before any read.
  const guards = kind === "object" ? [b.isArray, b.isDate] : [];
  // Date default coercion can differ from a numeric hint. Its full prototype conversion is not held yet.
  const guarded = guards.reduce<(r: IrValueId) => IrInstr[]>(
    (otherwise, guard) => {
      if (!guard) return otherwise;
      return (r) => {
        const condition = b.fresh();
        return [...guard(object, condition), b.branch(condition, answer.unsupported, otherwise, r, answer.type)];
      };
    },
    (r) => step(0, r),
  );
  return guarded(result);
}

/**
 * A method `key` of `object`: (#7354 F2) a callable one is called with the object as `this`, and a primitive result
 * answers; a non-callable method (the object stands in for its result) or an object result goes on to the next name.
 */
function callIfCallable(
  b: ToPrimitiveBuilders,
  name: string,
  object: IrValueId,
  key: IrValueId,
  answer: ToPrimitiveAnswer,
  next: (result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  if (!b.isCallable) return next(result);
  const [method, callable, value, primitive] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const dispatch = (r: IrValueId): IrInstr[] =>
    b.builtinOnly
      ? b.builtinOnly(r)
      : [
          {
            kind: "call",
            target: irClosureMethodReference(0),
            args: [object, method],
            result: r,
            resultType: b.carrier,
          },
        ];
  const call = builtinMethodChain(b, b.builtins(name, method, object), dispatch, b.carrier);
  const skip = (r: IrValueId): IrInstr[] => [
    { kind: "coerce.to_externref", value: object, result: r, resultType: b.carrier },
  ];
  return [
    realmCall("js.object.get", [object, key, object], method),
    b.isCallable(method, callable),
    b.branch(callable, call, skip, value, b.carrier),
    ...b.isPrimitive(value, primitive),
    b.branch(primitive, (r) => answer.primitive(value, r), next, result, answer.type),
  ];
}
