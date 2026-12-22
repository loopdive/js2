// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A `for` loop in two copies behind one check of its bound (#3760, ADR-0023 B).
 *
 * `for (let i = 0; i < n; i++)` keeps its counter in an `i32` slot only while `n` leaves room for it, which no proof
 * can say of a parameter. The check runs once, before the loop: with `Math.abs(n) <= 2 ** 30` the copy whose counters
 * are int32 runs, and otherwise (a greater bound, or NaN) the general one, whose counters are Numbers.
 *
 * No loop is emitted more than twice: a copy is not split again, and a loop stays whole around one that needs a check
 * of its own, since that one runs more often.
 */
import { unwrittenBindingOf } from "../analysis/ast-scope.js";
import type { I32PureNames } from "../numeric/i32-pure-bitwise.js";
import { CheckedBounds, detectI32LoopVar, MAX_DENSE_LENGTH, NOTHING_CHECKED } from "../analysis/loop-counter.js";
import { irVal, type IrType, type IrValueId } from "../nodes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { forEachChild, ts } from "../../ts-api.js";

/** Loops above this many syntax nodes stay in one copy: their body outweighs what the counter costs. */
const MAX_NODES = 400;

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

/** The int32 storage of a function's locals under the checks made so far. */
export interface CounterPlan {
  readonly i32Slots?: ReadonlySet<ts.VariableDeclaration>;
  readonly i32PureNames: I32PureNames;
}

interface NumberBinding {
  readonly kind: string;
  readonly type?: IrType;
  readonly value?: IrValueId;
}

/** The slice of the lowering context this needs. Without `planCounters` a loop keeps its one copy. */
interface CheckedLoopContext<Binding> extends CounterPlan {
  readonly builder: IrFunctionBuilder;
  readonly scope: Map<string, Binding>;
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, unknown>;
  readonly planCounters?: (checked: CheckedBounds) => CounterPlan;
  readonly checkedBounds?: CheckedBounds;
}

/**
 * Lowers `stmt` with `lower` in two copies when checking its bound gains it an int32 counter. Answers the scopes the
 * copies leave behind, or `undefined` for a loop that stays in one copy, which is not lowered here.
 */
export function lowerCheckedCounterLoop<Binding extends NumberBinding, Cx extends CheckedLoopContext<Binding>>(
  stmt: ts.ForStatement,
  cx: Cx,
  lower: (stmt: ts.ForStatement, copy: Cx) => void,
): readonly Cx["scope"][] | undefined {
  const { builder, planCounters } = cx;
  // A counted string append is planned for one place in the function.
  if (!planCounters || [...(cx.countedStringAppends?.keys() ?? [])].some((loop) => isInside(loop, stmt)))
    return undefined;
  const bounds = checkableBounds(stmt, cx.checkedBounds, ({ text }) => {
    const binding = cx.scope.get(text);
    // A bound in a slot, a cell or the dynamic carrier is not one value the check could speak for.
    const isNumber = binding?.kind === "local" && binding.type?.kind === "val" && binding.type.val.kind === "f64";
    return isNumber ? binding.value : undefined;
  });
  if (!bounds) return undefined;

  const limit = builder.emitConst({ kind: "f64", value: MAX_DENSE_LENGTH }, F64);
  const fits = bounds.values.map((value) =>
    builder.emitBinary("f64.le", builder.emitUnary("f64.abs", value, F64), limit, I32),
  );
  const allFit = fits.reduce((all, fit) => builder.emitBinary("i32.and", all, fit, I32));
  const inside = planCounters(bounds.checked);
  const int32Copy: Cx = {
    ...cx,
    scope: new Map(cx.scope),
    i32Slots: new Set([...(cx.i32Slots ?? []), ...(inside.i32Slots ?? [])]),
    i32PureNames: new Set([...cx.i32PureNames, ...inside.i32PureNames]),
    checkedBounds: bounds.checked,
  };
  const generalCopy: Cx = { ...cx, scope: new Map(cx.scope), checkedBounds: NOTHING_CHECKED };
  builder.emitIfStmt({
    cond: allFit,
    then: builder.collectBodyInstrs(() => lower(stmt, int32Copy)),
    else: builder.collectBodyInstrs(() => lower(stmt, generalCopy)),
  });
  return [int32Copy.scope, generalCopy.scope];
}

/**
 * The bounds whose check proves the counter of `stmt`, for a loop that has no proof without and may be emitted twice.
 * `within` is the check around the copy `stmt` is in, if any. `numberOf` answers a name's Number, or `undefined` for one
 * the check cannot read.
 */
export function checkableBounds<Value>(
  stmt: ts.ForStatement,
  within: CheckedBounds | undefined,
  numberOf: (name: ts.Identifier) => Value | undefined,
): { readonly checked: CheckedBounds; readonly values: readonly Value[] } | undefined {
  if (within || detectI32LoopVar(stmt) || !isCopyable(stmt)) return undefined;
  const loops = loopsIn(stmt);
  const values = new Map<ts.Node, Value>();
  for (const [declaration, name] of loops.flatMap(boundsOf)) {
    const value = isInside(declaration, stmt) ? undefined : numberOf(name);
    if (value !== undefined) values.set(declaration, value);
  }
  const checked = new CheckedBounds(stmt, new Set(values.keys()));
  if (!detectI32LoopVar(stmt, checked)) return undefined;
  const needsOwnCheck = (loop: ts.ForStatement): boolean =>
    !detectI32LoopVar(loop, checked) &&
    detectI32LoopVar(loop, new CheckedBounds(loop, new Set(boundsOf(loop).map(([declaration]) => declaration)))) !==
      null;
  return loops.some(needsOwnCheck) ? undefined : { checked, values: [...values.values()] };
}

/**
 * Whether `stmt` may be lowered twice: it is small, suspends nowhere, and creates nothing whose identity belongs to its
 * place in the source, which are functions, classes and the strings array of a tagged template.
 */
function isCopyable(stmt: ts.ForStatement): boolean {
  let nodes = 0;
  const visit = (node: ts.Node): boolean =>
    ++nodes <= MAX_NODES &&
    !ts.isFunctionLike(node) &&
    !ts.isClassLike(node) &&
    !ts.isTaggedTemplateExpression(node) &&
    !ts.isAwaitExpression(node) &&
    !ts.isYieldExpression(node) &&
    forEachChild(node, (child) => !visit(child) || undefined) !== true;
  return visit(stmt);
}

/** `stmt` and the `for` loops in it. */
function loopsIn(stmt: ts.ForStatement): readonly ts.ForStatement[] {
  const loops: ts.ForStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isForStatement(node)) loops.push(node);
    forEachChild(node, visit);
  };
  visit(stmt);
  return loops;
}

/** The never written names in the condition of `loop`, when its counter has no proof without a check. */
function boundsOf(loop: ts.ForStatement): readonly (readonly [ts.Node, ts.Identifier])[] {
  if (!loop.condition || detectI32LoopVar(loop)) return [];
  const bounds: [ts.Node, ts.Identifier][] = [];
  const visit = (node: ts.Node): void => {
    const binding = ts.isIdentifier(node) ? unwrittenBindingOf(node) : undefined;
    if (binding) bounds.push([binding, node as ts.Identifier]);
    forEachChild(node, visit);
  };
  visit(loop.condition);
  return bounds;
}

function isInside(node: ts.Node, stmt: ts.ForStatement): boolean {
  return node.pos >= stmt.pos && node.end <= stmt.end && node.getSourceFile() === stmt.getSourceFile();
}
