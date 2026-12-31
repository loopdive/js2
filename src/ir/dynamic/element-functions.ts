// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10707) Small functions that read or write elements of what they get:
 *
 *     function r16(b, o) { return b[o] | (b[o + 1] << 8); }
 *     for (let i = 0; i < a.length; i += 2) s += r16(a, i);
 *
 * A loop knows its arrays by one test in front of it (`analysis/steady-array-reads.ts`), but not what a call does with
 * them. So a loop gets a copy of such a function in the place of the call, before its operations are chosen.
 */
import { ts } from "../../ts-api.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { calledUnit } from "../analysis/parameter-guesses.js";
import { forEachInLoops } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import type { IrUnitId } from "../identity.js";
import { retireAllocsIn } from "../passes/alloc-discipline.js";
import { inlineBody, inlineIntoFunction } from "../passes/inline-small.js";

/** The operations of the greatest body worth a copy: one that puts eight bytes together has 40. */
const MAX_OPERATIONS = 48;
/** The instructions, constants included, that the copies in one function may add. */
const MAX_GROWTH = 480;

/** What a function gets with its call, beside its parameters. */
const isOfCall = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword ||
  ts.isMetaProperty(node) ||
  (ts.isIdentifier(node) && node.text === "arguments");

/** Whether `node` is a function without a loop that names an element of a parameter, and gets nothing else by its call. */
function accessesElements(node: ts.Node | undefined): boolean {
  if (!node || !ts.isFunctionDeclaration(node) || !node.body) return false;
  const parameters = new Set(node.parameters.map(({ name }) => (ts.isIdentifier(name) ? name.text : undefined)));
  let accesses = false;
  const isPlain = (part: ts.Node): boolean => {
    if (ts.isIterationStatement(part, false) || ts.isFunctionLike(part) || isOfCall(part)) return false;
    accesses ||=
      ts.isElementAccessExpression(part) && ts.isIdentifier(part.expression) && parameters.has(part.expression.text);
    return !ts.forEachChild(part, (child) => !isPlain(child));
  };
  return isPlain(node.body) && accesses;
}

/** `units` with these functions in front, so that each loop finds them lowered, wherever they stand in the source. */
export function elementFunctionsFirst<Unit extends { readonly id: IrUnitId }>(
  units: readonly Unit[],
  declarations: ReadonlyMap<IrUnitId, ts.Node>,
): readonly Unit[] {
  const first = new Set(units.filter(({ id }) => accessesElements(declarations.get(id))));
  return first.size === 0 ? units : [...first, ...units.filter((unit) => !first.has(unit))];
}

/** The functions of a program that name an element of a parameter, as they were lowered so far. */
export class ElementFunctions {
  private readonly lowered = new Map<IrUnitId, IrFunction>();

  constructor(private readonly allocations: AllocSiteRegistry) {}

  remember(fn: IrFunction, declaration: ts.Node | undefined): void {
    if (accessesElements(declaration)) this.lowered.set(fn.unitId, fn);
  }

  /** `caller` with copies of these functions in its loops. */
  copiedInto(caller: IrFunction): IrFunction {
    const wanted = new Set<IrInstr>();
    let growth = 0;
    forEachInLoops(caller, (instr) => {
      const callee = this.calleeOf(instr);
      growth += (callee && this.bodyOf(callee)?.size) ?? 0;
      if (callee && callee !== caller && growth <= MAX_GROWTH) wanted.add(instr);
    });
    if (wanted.size === 0) return caller;
    const isWanted = (call: IrInstr): boolean => wanted.has(call);
    const bodiesOf = (_: IrFunction, call: IrInstrCall, callee: IrFunction) => {
      const body = isWanted(call) ? this.bodyOf(callee) : undefined;
      return body ? [body] : [];
    };
    const sites = { isHot: isWanted, isRare: () => true, bodiesOf, foldOf: () => undefined };
    const replaced: IrInstrCall[] = [];
    const copied = inlineIntoFunction(caller, false, this.lowered, sites, replaced, this.allocations);
    for (const call of replaced) retireAllocsIn(call, this.allocations);
    return copied;
  }

  private calleeOf(instr: IrInstr): IrFunction | undefined {
    const unit = calledUnit(instr);
    return unit && this.lowered.get(unit);
  }

  private bodyOf(callee: IrFunction) {
    return inlineBody(callee, 1, MAX_OPERATIONS, true);
  }
}
