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
import { inlineBody, replaceCalls, type InlineBody } from "../passes/inline-small.js";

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
  return [...node.parameters, node.body].every(isPlain) && accesses;
}

/** `units` with these functions in front, so that each loop finds them lowered, wherever they stand in the source. */
export function elementFunctionsFirst<Unit extends { readonly id: IrUnitId }>(
  units: readonly Unit[],
  declarations: ReadonlyMap<IrUnitId, ts.Node>,
): readonly Unit[] {
  const first = new Set(units.filter(({ id }) => accessesElements(declarations.get(id))));
  return first.size === 0 ? units : [...first, ...units.filter((unit) => !first.has(unit))];
}

/** The functions of a program that name an element of a parameter, with the bodies of those that a copy can replace. */
export class ElementFunctions {
  private readonly functions = new Map<IrUnitId, IrFunction>();
  private readonly bodies = new Map<IrUnitId, InlineBody>();

  constructor(private readonly allocations: AllocSiteRegistry) {}

  remember(fn: IrFunction, declaration: ts.Node | undefined): void {
    // A slot is zero at the start of every call, but a copy's only once.
    if (fn.slots?.length || !accessesElements(declaration)) return;
    const body = inlineBody(fn, 1, MAX_OPERATIONS, true);
    if (!body) return;
    this.functions.set(fn.unitId, fn);
    this.bodies.set(fn.unitId, body);
  }

  /** `caller` with copies of these functions in its loops. */
  copiedInto(caller: IrFunction): IrFunction {
    if (this.bodies.size === 0) return caller;
    const copies = new Map<IrInstr, InlineBody>();
    let growth = 0;
    forEachInLoops(caller, (instr) => {
      const unit = calledUnit(instr);
      const body = unit && this.bodies.get(unit);
      if (!body || growth + body.size > MAX_GROWTH) return;
      growth += body.size;
      copies.set(instr, body);
    });
    if (copies.size === 0) return caller;
    const replaced: IrInstrCall[] = [];
    const copied = replaceCalls(caller, this.functions, (call) => copies.get(call), replaced, this.allocations);
    for (const call of replaced) retireAllocsIn(call, this.allocations);
    return copied;
  }
}
