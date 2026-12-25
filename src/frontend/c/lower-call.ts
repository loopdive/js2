// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates the calls of C. */
import { irTypeOf } from "../addressed-module.js";
import { builtinOf, NOTHING, writeBuiltin } from "./builtins.js";
import { type CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import type { FunctionBody } from "./lower-function.js";
import type { CallExpression } from "./syntax.js";
import { isScalar, kindOf, TEXT } from "./types.js";
import { putArguments } from "./variable-arguments.js";

/** The address of the arguments that a function takes behind its named ones: `va_start` reads it. */
const REST = "__builtin_rest";

export function lowerCall(body: FunctionBody, call: CallExpression, all: readonly CValue[]): CValue {
  const { code, module, unit } = body;
  const { callee } = call;
  if (callee.kind !== "name") refuse("only a function that is named can be called", callee);
  if (callee.name === REST) {
    if (body.rest === undefined) refuse("the function has no ... to read arguments from", call);
    return { type: TEXT, id: body.rest };
  }
  const builtin = builtinOf(callee.name);
  if (builtin) return writeBuiltin(code, builtin, all, call);
  const { type, ref } = module.function(callee.name, unit, call);
  const { parameters, returns, variadic } = type;
  // A program can leave out the parameters of `main`.
  const given = callee.name === "main" ? all.slice(0, parameters.length) : all;
  const [few, many] = [given.length < parameters.length, given.length > parameters.length];
  if (few || (many && !variadic))
    refuse(`${callee.name} takes ${parameters.length} arguments, got ${given.length}`, call);
  // The address of a struct goes over, and the function copies what is there.
  const operands = parameters.map(
    (parameter, index) => code.converted(given[index]!, parameter, call.arguments[index]!).id,
  );
  if (variadic) operands.push(putArguments(body, given.slice(parameters.length), call));
  if (!isScalar(returns)) {
    code.builder.emitCall(ref, operands, null);
    return { type: returns, id: NOTHING };
  }
  return { type: returns, id: code.builder.emitCall(ref, operands, irTypeOf(kindOf(returns))) };
}
