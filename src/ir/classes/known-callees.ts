// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9698) What the analysis of the program says of the functions that a callee can be. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts as api, type ts } from "../../ts-api.js";
import { onlyBuiltIn } from "../analysis/object-flow/only-built-in.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, isNumber, onlyHolds, type Type } from "../analysis/object-flow/known.js";

/** The functions of the language that end by calling the one they get. */
const HAND_ON: ReadonlySet<unknown> = new Set(["Function.prototype.call", "Function.prototype.apply", "Reflect.apply"]);

export interface KnownCallees {
  /**
   * Whether the callee is always this one function, one of the program or the built-in one at the path, and getting it runs
   * no code.
   */
  isAlways(callee: ts.Expression, target: ts.Node | string): boolean;
  /** Whether the callee is always a function of the program, whichever, or undefined or null. */
  isOwn(callee: ts.Expression): boolean;
  /** Whether the callee is always a function of the language that does not end by calling another one. */
  isAnswering(callee: ts.Expression): boolean;
  /**
   * Whether `receiver.test` is the function of the language, and nothing shows what it reads: `exec` is that of the
   * language too, and `lastIndex` converts without running code.
   */
  isPlainTest(callee: ts.PropertyAccessExpression): boolean;
}

/** `here` asks in the context whose code the callees belong to. */
export function knownCallees(
  known: KnownTypes,
  here: <A extends unknown[], V>(ask: (...of: A) => V) => (...of: A) => V,
): KnownCallees {
  const { flow } = known;
  const isOwnFunction = (type: Type): boolean => typeof type === "object" && !type.isBuiltIn && type.code !== undefined;
  const isAnswer = (type: Type): boolean => typeof type === "object" && type.isBuiltIn && !HAND_ON.has(type.origin.at);
  const isPattern = (type: Type): boolean => typeof type === "object" && type.name === "RegExp" && !type.isBuiltIn;
  const runsGetter = (callee: ts.Expression): boolean => {
    const node = skipOuterExpressions(callee);
    return (
      api.isPropertyAccessExpression(node) && flow.runsGetter(known.expression(node.expression), node.name.text, node)
    );
  };
  return {
    isAlways: here((callee, target) => {
      const value = known.expression(callee);
      if (runsGetter(callee)) return false;
      if (typeof target === "string") return onlyBuiltIn(value) === target;
      return (
        value.types.size === 1 && onlyHolds(value, (type) => typeof type === "object" && type.origin.at === target)
      );
    }),
    isOwn: here((callee) => onlyHolds(known.expression(callee), (type) => isNullish(type) || isOwnFunction(type))),
    isAnswering: here((callee) => onlyHolds(known.expression(callee), isAnswer)),
    isPlainTest: here((callee) => {
      const receiver = known.expression(callee.expression);
      return (
        onlyHolds(receiver, isPattern) &&
        !["test", "exec", "lastIndex"].some((name) => flow.runsGetter(receiver, name, callee)) &&
        onlyBuiltIn(known.expression(callee)) === "RegExp.prototype.test" &&
        onlyBuiltIn(flow.read(receiver, "exec", callee)) === "RegExp.prototype.exec" &&
        onlyHolds(flow.read(receiver, "lastIndex", callee), (type) => type === "undefined" || isNumber(type))
      );
    }),
  };
}
