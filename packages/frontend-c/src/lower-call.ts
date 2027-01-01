// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates the calls of C. */
import { irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import { builtinOf, NOTHING, writeBuiltin } from "./builtins.js";
import { type CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import type { FunctionBody } from "./lower-function.js";
import type { CallExpression } from "./syntax.js";
import { isScalar, kindOf, TEXT } from "./types.js";
import { putArguments } from "./variable-arguments.js";

/** The address of the arguments that a function takes behind its named ones: `va_start` reads it. */
const REST = "__builtin_rest";

export function lowerCall(
  body: FunctionBody,
  call: CallExpression,
  all: readonly CValue[],
  evaluate: () => CValue,
): CValue {
  const { code, module, unit } = body;
  const { callee } = call;
  const name = callee.kind === "name" && !callee.local ? callee.name : undefined;
  if (name === REST) {
    if (body.rest === undefined) refuse("the function has no ... to read arguments from", call);
    return { type: TEXT, id: body.rest };
  }
  const builtin = name && builtinOf(name);
  if (builtin) return writeBuiltin(code, builtin, all, call);
  // Reaching the compiler intrinsic is undefined in C. Trap through libc.
  const direct = name === "__builtin_unreachable" ? "abort" : name;
  const target = direct && !unit.variables.has(direct) ? module.function(direct, unit, call) : undefined;
  const pointer = target ? undefined : evaluate();
  const type =
    target?.type ??
    (pointer?.type.kind === "pointer" && pointer.type.to.kind === "function"
      ? pointer.type.to
      : refuse("called expression is not a function pointer", callee));
  const ref = target?.ref ?? module.dispatcher(type, call);
  const { parameters, returns, variadic } = type;
  // A program can leave out the parameters of `main`.
  const given = name === "main" ? all.slice(0, parameters.length) : all;
  const [few, many] = [given.length < parameters.length, given.length > parameters.length];
  if (few || (many && !variadic))
    refuse(`${name ?? "callback"} takes ${parameters.length} arguments, got ${given.length}`, call);
  // The address of a struct goes over, and the function copies what is there.
  const operands = parameters.map(
    (parameter, index) => code.converted(given[index]!, parameter, call.arguments[index]!).id,
  );
  if (variadic) operands.push(putArguments(body, given.slice(parameters.length), call));
  const result = returns.kind === "struct" ? body.resultStorage(returns, call) : undefined;
  if (result !== undefined) operands.unshift(result);
  if (pointer) operands.unshift(pointer.id);
  if (!isScalar(returns)) {
    code.builder.emitCall(ref, operands, null);
    return { type: returns, id: result ?? NOTHING };
  }
  return { type: returns, id: code.builder.emitCall(ref, operands, irTypeOf(kindOf(returns))) };
}
