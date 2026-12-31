// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isOpenJoin } from "../analysis/number-homes.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import { NOTHING, statementIf } from "../core/statements.js";
import { Held, heldIn, Kind, Op } from "../packed/codes.js";
import { changeInstruction, join, renameEverywhere } from "../packed/edits.js";
import { NUMBER_BOX, NUMBER_UNBOX, operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";

const IS_UNDEFINED = operation("js.extern.is_undefined");

/** If the tested value is a number, the return reads it directly or adds -0 to quiet a NaN. */
function returnsNumber(p: PackedFunction, branch: number, value: number): boolean {
  const read = p.bufferOf(branch, 1);
  if (read === NONE || p.operationOf(read) !== NUMBER_UNBOX || p.operandOf(read, 0) !== value) return false;
  const zero = p.next[read]!;
  if (zero === NONE) return p.operandOf(branch, 2) === p.result[read];
  const constant = p.sources[zero]!;
  if (constant.kind !== "const" || constant.value.kind !== "f64" || !Object.is(constant.value.value, -0)) return false;
  const add = p.next[zero]!;
  return (
    add !== NONE &&
    p.next[add] === NONE &&
    p.operationOf(add) === Op["f64.add"] &&
    p.operandOf(add, 0) === p.result[read] &&
    p.operandOf(add, 1) === p.result[zero] &&
    p.operandOf(branch, 2) === p.result[add]
  );
}

/** (#10607) A numeric element hit is x === x ? box(x) : other. A NaN always takes the miss, so neither
 * the undefined marker nor quieting can change x on the hit. Follow only the final expression of an arm. */
function hit(p: PackedFunction, branch: number, test: number): number {
  if (!isOpenJoin(p, branch) || p.alloc[branch] !== NONE || !isPlainCarrier(p.sources[branch]!.resultType)) return NONE;
  if (test !== NONE && p.operationOf(test) === Op["f64.eq"] && p.result[test] === p.operandOf(branch, 0)) {
    const box = p.bufferOf(branch, 0);
    if (
      box !== NONE &&
      p.next[box] === NONE &&
      p.operationOf(box) === NUMBER_BOX &&
      p.alloc[box] === NONE &&
      p.result[box] === p.operandOf(branch, 1) &&
      p.operandOf(box, 0) === p.operandOf(test, 0) &&
      p.operandOf(test, 0) === p.operandOf(test, 1) &&
      // Splicing the miss into its caller must preserve its logical type.
      isPlainCarrier(irValueTypes(p.fn).get(p.operandOf(branch, 2)))
    )
      return branch;
  }
  for (const arm of [0, 1]) {
    let before = NONE;
    let last = p.bufferOf(branch, arm);
    if (last === NONE) continue;
    while (p.next[last] !== NONE) {
      before = last;
      last = p.next[last]!;
    }
    if (p.result[last] !== p.operandOf(branch, arm + 1)) continue;
    const found = hit(p, last, before);
    if (found !== NONE) return found;
  }
  return NONE;
}

/** Nothing may stand between the choice of carrier and the optional number return. */
export function numberHit(p: PackedFunction): number {
  if (
    p.blockCount !== 1 ||
    p.terminators[0]?.kind !== "return" ||
    p.blockUseCount[0] !== 1 ||
    heldIn(p.fn.resultTypes[0]) !== Held.f64 ||
    suspendsFunction(p.fn)
  )
    return NONE;
  let previous = NONE,
    choice = NONE,
    check = NONE,
    result = NONE;
  for (let i = p.blockFirst[0]!; i !== NONE; i = p.next[i]!) {
    previous = choice;
    choice = check;
    check = result;
    result = i;
  }
  if (
    choice === NONE ||
    p.operationOf(choice) !== Kind.if ||
    p.operationOf(check) !== IS_UNDEFINED ||
    p.operationOf(result) !== Kind.if ||
    p.result[result] !== p.operands[p.blockUses[0]!] ||
    p.operandOf(result, 0) !== p.result[check] ||
    p.operandOf(check, 0) !== p.result[choice] ||
    !returnsNumber(p, result, p.result[choice]!)
  )
    return NONE;
  return hit(p, choice, previous);
}

/** Return in place of the box. Only the original miss arm reaches the rest of the function. */
export function returnHit(p: PackedFunction, branch: number): void {
  const box = p.lastOf(p.bufferOf(branch, 0));
  const result = p.result[branch]!;
  const other = p.operandOf(branch, 2);
  const condition = p.operandOf(branch, 0);
  changeInstruction(p, box, {
    kind: "early.return",
    value: p.operandOf(box, 0),
    site: p.sources[box]!.site,
    ...NOTHING,
  });
  p.next[branch] = join(p, p.bufferOf(branch, 1), p.next[branch]!);
  p.setBuffer(branch, 1, NONE);
  changeInstruction(p, branch, { ...statementIf(condition, []), site: p.sources[branch]!.site });
  renameEverywhere(p, new Map([[result, other]]));
}
