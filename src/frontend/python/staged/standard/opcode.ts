// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14.6 Modules/_opcode.c, without Py_STATS or tier 2 executors. */
import { OPCODE_API, OPCODE_DATA } from "../../../../stdlib/generated/python-opcode.js";
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { cInteger, MAX_SSIZE } from "../indices.js";
import { bool, int, type Arguments, typeName, type Value } from "../values.js";
import { standaloneKernel } from "./standalone-kernel.js";

export const OPCODE = `
import _staged
ENABLE_SPECIALIZATION = ENABLE_SPECIALIZATION_FT = 1
def stack_effect(opcode, oparg=None, /, *, jump=None):
    return _staged.opcode_effect(opcode, oparg, jump)
def get_specialization_stats():
    return None
def get_executor(code, offset):
    return _staged.opcode_executor(code, offset)
${OPCODE_API}
`;

const kernel = standaloneKernel<Record<string, (opcode: number, ...args: number[]) => number>>(OPCODE_DATA);

export function opcodeTest(run: Evaluator, { values: [name, op] }: Arguments, at: Node): Value {
  if (name?.kind !== "str") return refuse("unknown opcode predicate", at);
  const test = kernel()[name.value];
  if (typeof test !== "function") return refuse("unknown opcode predicate", at);
  return bool(Boolean(test(cInteger(run, op!, at))));
}

export function opcodeEffect(run: Evaluator, { values: [op, arg, jump] }: Arguments, at: Node): Value {
  const code = cInteger(run, op!, at);
  const operand = arg?.kind === "none" ? 0 : cInteger(run, arg!, at, "long");
  if (jump?.kind === "dynamic") return refuse("an opcode jump known only at run time", at);
  if (jump?.kind !== "none" && jump?.kind !== "bool")
    return raise("ValueError", "stack_effect: jump must be False, True or None", at);
  const effect = kernel().effect!(code, operand, jump.kind === "none" ? -1 : Number(jump.value));
  if (effect === MAX_SSIZE) return raise("ValueError", "invalid opcode or oparg", at);
  return int(effect);
}

export function opcodeExecutor(run: Evaluator, { values: [code, offset] }: Arguments, at: Node): Value {
  cInteger(run, offset!, at);
  if (code?.kind !== "code") return raise("TypeError", "expected a code object, not '" + typeName(code!) + "'", at);
  return raise("RuntimeError", "Executors are not available in this build", at);
}
