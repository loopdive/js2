// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compute both possible answers to a direct numeric call. Only the choice remains at the call site. */
import type { FunctionEvaluator } from "../analysis/evaluate-function.js";
import { functionContents } from "../analysis/function-contents.js";
import { literalNumber, numberPair } from "../analysis/number-pairs.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrConst, IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { type Definitions, definitionsIn } from "../packed/definitions.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

export function foldCallPairs(
  fn: IrFunction,
  targetOf: (call: IrInstrCall) => IrFunction | undefined,
  evaluator: FunctionEvaluator,
): IrFunction {
  const calls = functionContents(fn).ofKind("call");
  if (!calls.length || suspendsFunction(fn)) return fn;
  const replacements = new Map<IrInstr, IrInstr[]>();
  const fresh = new NewValues(fn.valueCount);
  let defs: Definitions | undefined;
  for (const call of calls) {
    if (!call.resultType || asVal(call.resultType)?.kind !== "f64" || !call.args.length || call.alloc !== undefined)
      continue;
    const target = targetOf(call);
    if (!target || !target.params.every(({ type }) => asVal(type)?.kind === "f64")) continue;
    // A comparison and a select can cost more than inlining a few arithmetic instructions.
    const body = functionContents(target);
    if (!body.ofKind("for.loop").length && !body.ofKind("while.loop").length && body.blockSize < 10) continue;
    defs ??= definitionsIn(fn);
    const code = choiceFor(call, defs, evaluator, fresh);
    if (code) replacements.set(call, code);
  }
  if (!replacements.size) return fn;
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const code = replacements.get(instr);
    if (code) out.push(...code);
    else out.push(instr);
  });
  return { ...fn, blocks, valueCount: fresh.valueCount };
}

/** One argument varies. Test its SSA value so even an effectful expression is evaluated exactly once. */
function choiceFor(call: IrInstrCall, defs: Definitions, evaluator: FunctionEvaluator, fresh: NewValues) {
  const args: IrConst[] = [];
  let position = -1;
  for (const arg of call.args) {
    const literal = literalNumber(defs, arg);
    if (literal) args.push(literal);
    else if (position !== -1) return;
    else position = args.length;
  }
  if (position === -1) return;
  const lhs = call.args[position]!;
  const pair = numberPair(defs, lhs);
  if (!pair) return;
  args.splice(position, 0, pair[0]);
  const first = evaluator.answerOf(call, args);
  if (first?.kind !== "f64") return;
  args[position] = pair[1];
  const second = evaluator.answerOf(call, args);
  if (second?.kind !== "f64") return;
  const { result, resultType, site } = call;
  const out: IrInstr[] = [];
  const rhs = fresh.constantNumber(pair[0].value, call, out);
  const condition = fresh.word({ kind: "binary", op: "f64.eq", lhs, rhs }, call, out);
  const whenTrue = fresh.constantNumber(first.value, call, out);
  const whenFalse = fresh.constantNumber(second.value, call, out);
  out.push({
    kind: "select",
    condition,
    whenTrue,
    whenFalse,
    result,
    resultType,
    site,
  });
  return out;
}
