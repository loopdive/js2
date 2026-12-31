// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9639) Gives a function that divides numbers from outside in a loop a version for whole ones:
 *
 *     function gcd(a, b) { …a % b… }   →   function gcd(a, b) { if (isWhole(a) && isWhole(b)) return gcd$whole(a, b); …a % b… }
 *
 * The version is called with numbers from 0 to 2^31 - 1 only, so the ranges of the program make its divisions, and what
 * goes into them and comes out, int32s. A negative number is not whole here, because `-6 % 3` is -0, which no int32 is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { I32_MAX } from "../analysis/counter-bounds.js";
import { dividedParameters } from "../analysis/divided-parameters.js";
import { int32Range } from "../analysis/integer-range.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { asVal } from "../core/types.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import type { IrFunction, IrInstr, IrParam, IrValueId } from "../nodes.js";
import { copiedBlocks } from "./copy-function.js";
import { canHaveVersions, versionProvenance, type VersionedFunctions } from "./function-versions.js";
import { NewValues } from "./new-values.js";

/** `functions` with versions for whole numbers. Those of the versions that they have themselves come behind them. */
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

  // Where all callers pass int32s, the function computes with them already, and a test would only hide them.
  const ranges = new ProgramRanges(functions, exported);
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  const versioned = functions.flatMap((fn) => {
    const { params } = fn;
    const divided = dividing.get(fn)?.filter((at) => !int32Range(ranges.rangesOf(fn).rangeOf(params[at]!.value)));
    if (!divided?.length) return [fn];
    const provenance = versionProvenance(fn.unitId, "whole");
    derivedUnits.push(provenance);
    const blocks = copiedBlocks(fn, provenance.id, registry);
    const version: IrFunction = { ...fn, unitId: provenance.id, name: `${fn.name}$whole`, exported: false, blocks };
    return [callingFirst(fn, version, divided), version];
  });
  return { functions: versioned, derivedUnits };
}

const canDivide = (fn: IrFunction): boolean => !fn.closureSubtype && fn.params.some(isNumber) && canHaveVersions(fn);

const isNumber = ({ type }: IrParam): boolean => asVal(type)?.kind === "f64";

/** `fn`, which calls `version` instead where the `divided` parameters are whole. */
function callingFirst(fn: IrFunction, version: IrFunction, divided: readonly number[]): IrFunction {
  const [entry, ...others] = fn.blocks;
  const place = { site: entry!.instrs[0]?.site };
  const fresh = new NewValues(fn.valueCount);
  const instrs: IrInstr[] = [];
  const limit = fresh.constantWord(I32_MAX, place, instrs);
  const args = fn.params.map(({ value }) => value);
  const tests = divided.map((position) => {
    const number = args[position]!;
    const whole = fresh.number({ kind: "binary", op: "js.bitand", lhs: number, rhs: limit }, place, instrs);
    args[position] = whole;
    // Their bits also tell -0 from 0.
    const [lhs, rhs] = [whole, number].map((rand) =>
      fresh.wide({ kind: "unary", op: "i64.reinterpret_f64", rand }, place, instrs),
    ) as [IrValueId, IrValueId];
    return fresh.word({ kind: "binary", op: "i64.eq", lhs, rhs }, place, instrs);
  });
  const cond = tests.reduce((lhs, rhs) => fresh.word({ kind: "binary", op: "i32.and", lhs, rhs }, place, instrs));
  const resultType = fn.resultTypes[0] ?? null;
  const value = resultType && fresh.next();
  const target = irUnitFuncRef({ unitId: version.unitId, name: version.name });
  const then: IrInstr[] = [
    { kind: "call", target, args, result: value, resultType, ...place },
    { kind: "early.return", value, result: null, resultType: null, ...place },
  ];
  instrs.push({ kind: "if.stmt", cond, then, else: [], result: null, resultType: null, ...place });
  const blocks = [{ ...entry!, instrs: [...instrs, ...entry!.instrs] }, ...others];
  return { ...fn, blocks, valueCount: fresh.valueCount };
}
