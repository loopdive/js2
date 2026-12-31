// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9639) Gives a function that divides numbers from outside in a loop a version for whole ones:
 *
 *     function gcd(a, b) { …a % b… }   →   function gcd(a, b) { return isWhole(a) && isWhole(b) ? gcd$whole(a, b) : gcd$general(a, b); }
 *
 * The version is called with numbers from 0 to 2^31 - 1 only, so the ranges of the program make its divisions, and what
 * goes into them and comes out, int32s. A negative number is not whole here, because `-6 % 3` is -0, which no int32 is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { I32_MAX } from "../analysis/counter-bounds.js";
import { dividedParameters } from "../analysis/divided-parameters.js";
import { int32Range } from "../analysis/integer-range.js";
import { directCallGraph } from "../analysis/known-callers.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { asVal } from "../core/types.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import type { IrFuncRef, IrFunction, IrInstr, IrParam, IrValueId } from "../nodes.js";
import { retireAllocsOf } from "./alloc-discipline.js";
import {
  canHaveVersions,
  choosing,
  refTo,
  versionBody,
  versionProvenance,
  type VersionedFunctions,
} from "./function-versions.js";
import { NewValues } from "./new-values.js";

/** `functions`, those that divide what they get with a version for whole numbers and one for all others. */
export function wholeNumberVersions(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
  registry?: AllocSiteRegistry,
): VersionedFunctions {
  const dividing = new Map(
    functions.filter(canDivide).flatMap((fn) => {
      const divided = [...dividedParameters(fn)].filter((position) => isNumber(fn.params[position]!));
      return divided.length > 0 ? [[fn, divided] as const] : [];
    }),
  );
  if (dividing.size === 0) return { functions, derivedUnits: [] };

  // A call of itself would need the stack of two functions, that of the entry too.
  const { recursiveSet } = directCallGraph(
    functions,
    (id) => `ir/whole-number-versions: duplicate function unitId ${id}`,
    () => {},
  );
  // Where all callers pass int32s, the function computes with them already, and a test would only hide them.
  const ranges = new ProgramRanges(functions, exported);
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  const versioned = functions.flatMap((fn) => {
    if (recursiveSet.has(fn.unitId)) return [fn];
    const known = ranges.callRangesOf(fn.unitId)?.parameters;
    const divided = dividing.get(fn)?.filter((position) => !int32Range(known?.[position]));
    if (!divided?.length) return [fn];
    const [whole, general] = [versionProvenance(fn.unitId, "whole"), versionProvenance(fn.unitId, "general")];
    derivedUnits.push(whole, general);
    const bodies = [versionBody(fn, whole, "whole", registry), versionBody(fn, general, "general", registry)];
    retireAllocsOf(fn, registry);
    return [entryOf(fn, whole, general, divided), ...bodies];
  });
  return { functions: versioned, derivedUnits };
}

const canDivide = (fn: IrFunction): boolean => !fn.closureSubtype && fn.params.some(isNumber) && canHaveVersions(fn);

const isNumber = ({ type }: IrParam): boolean => asVal(type)?.kind === "f64";

/** What stands for `fn`: it calls `whole` where the `divided` parameters are whole. */
function entryOf(
  fn: IrFunction,
  whole: IrDerivedUnitProvenance,
  general: IrDerivedUnitProvenance,
  divided: readonly number[],
): IrFunction {
  const place = { site: fn.blocks[0]!.instrs[0]?.site };
  const fresh = new NewValues(fn.valueCount);
  const instrs: IrInstr[] = [];
  const limit = fresh.constantWord(I32_MAX, place, instrs);
  const numbers = fn.params.map(({ value }) => value);
  const words = [...numbers];
  const tests = divided.map((position) => {
    const number = numbers[position]!;
    const word = fresh.number({ kind: "binary", op: "js.bitand", lhs: number, rhs: limit }, place, instrs);
    words[position] = word;
    return fresh.haveSameBits(word, number, place, instrs);
  });
  const cond = fresh.all(tests, place, instrs);
  const resultType = fn.resultTypes[0] ?? null;
  const calling = (target: IrFuncRef, args: readonly IrValueId[]) => {
    const result = resultType && fresh.next();
    return { instrs: [{ kind: "call", target, args, result, resultType, ...place }] as const, result };
  };
  const arms = [calling(refTo(fn, whole, "whole"), words), calling(refTo(fn, general, "general"), numbers)] as const;
  return choosing(fn, cond, arms, fresh, instrs);
}
