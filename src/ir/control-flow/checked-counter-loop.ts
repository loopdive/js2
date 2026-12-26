// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A `for` loop in two copies behind one check of its bound (#3760, ADR-0023 B).
 *
 * `for (let i = 0; i < n; i++)` keeps its counter in an `i32` slot only while `n` leaves room for it, which no proof
 * can say of a parameter. The check runs once, before the loop: with `Math.abs(n) <= 2 ** 30` the copy whose counters
 * are int32 runs, and otherwise (a greater bound, or NaN) the general one, whose counters are Numbers.
 *
 * `analysis/counter-loop-copies.ts` says which loops are worth it. None is emitted more than twice: a copy is not split
 * again, and a loop stays whole around one that needs a check of its own.
 */
import { counterCheckOf, type CheckedName, type NameKind } from "../analysis/counter-loop-copies.js";
import { MAX_CHECKED_BOUND, NOTHING_CHECKED, type CheckedBounds } from "../analysis/loop-counter.js";
import { isInside } from "../analysis/loop-shape.js";
import type { IrVecLowering } from "../backend/handles.js";
import type { IrFunctionBuilder } from "../builder.js";
import { asVal, irVal, type IrType, type IrValueId } from "../nodes.js";
import type { I32PureNames } from "../numeric/i32-pure-bitwise.js";
import type { ValType } from "../types.js";
import { ts } from "../../ts-api.js";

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
  /** What a slot holds, where that says more than its storage. */
  readonly asType?: IrType;
  readonly value?: IrValueId;
}

/** The slice of the lowering context this needs. Without `planCounters` a loop keeps its one copy. */
interface CheckedLoopContext<Binding> extends CounterPlan {
  readonly builder: IrFunctionBuilder;
  readonly scope: Map<string, Binding>;
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, unknown>;
  readonly planCounters?: (checked: CheckedBounds) => CounterPlan;
  readonly checkedBounds?: CheckedBounds;
  readonly resolver?: {
    resolveVec?(type: ValType): IrVecLowering | null;
    /** (#8655) No code sets the `length` of a proven number vector (#8369), so its elements are all in memory. */
    readonly numberVectors?: { readonly isVector: (name: ts.Identifier) => boolean };
  };
}

/**
 * Lowers `stmt` with `lower` in two copies when checking its bound gains it an int32 counter. Answers the scopes the
 * copies leave behind, or `undefined` for a loop that stays in one copy, which is not lowered here.
 */
export function lowerCheckedCounterLoop<Binding extends NumberBinding, Cx extends CheckedLoopContext<Binding>>(
  stmt: ts.ForStatement,
  cx: Cx,
  lowerExpr: (expression: ts.Expression, cx: Cx, hint: IrType) => IrValueId,
  lower: (stmt: ts.ForStatement, copy: Cx) => void,
): readonly Cx["scope"][] | undefined {
  const { builder, planCounters } = cx;
  // A counted string append is planned for one place in the function.
  if (!planCounters || [...(cx.countedStringAppends?.keys() ?? [])].some((loop) => isInside(loop, stmt)))
    return undefined;
  const check = cx.checkedBounds ? undefined : counterCheckOf(stmt, (name) => kindOfName(name, cx));
  if (!check) return undefined;

  const isWithinLimit = ({ name, length }: CheckedName): IrValueId => {
    const value = lowerExpr(length ?? name, cx, F64);
    if (asVal(builder.typeOf(value))?.kind === "i32") {
      const limit = builder.emitConst({ kind: "i32", value: MAX_CHECKED_BOUND }, I32);
      return builder.emitBinary("i32.le_u", value, limit, I32); // a `length`
    }
    const limit = builder.emitConst({ kind: "f64", value: MAX_CHECKED_BOUND }, F64);
    return builder.emitBinary("f64.le", builder.emitUnary("f64.abs", value, F64), limit, I32);
  };
  const inside = planCounters(check.checked);
  const int32Copy: Cx = {
    ...cx,
    scope: new Map(cx.scope),
    i32Slots: new Set([...(cx.i32Slots ?? []), ...(inside.i32Slots ?? [])]),
    i32PureNames: new Set([...cx.i32PureNames, ...inside.i32PureNames]),
    checkedBounds: check.checked,
  };
  if (check.bounds.length === 0) {
    lower(stmt, int32Copy);
    return [int32Copy.scope];
  }
  const fits = check.bounds.map(isWithinLimit);
  const allFit = fits.reduce((all, fit) => builder.emitBinary("i32.and", all, fit, I32));
  const generalCopy: Cx = { ...cx, scope: new Map(cx.scope), checkedBounds: NOTHING_CHECKED };
  builder.emitIfStmt({
    cond: allFit,
    then: builder.collectBodyInstrs(() => lower(stmt, int32Copy)),
    else: builder.collectBodyInstrs(() => lower(stmt, generalCopy)),
  });
  return [int32Copy.scope, generalCopy.scope];
}

/** What `name` holds, while nothing stores into it. */
function kindOfName<Binding extends NumberBinding>(name: ts.Identifier, cx: CheckedLoopContext<Binding>): NameKind {
  const binding = cx.scope.get(name.text);
  const held = binding?.asType ?? binding?.type;
  if (held?.kind === "string") return "short";
  if (held?.kind === "dynamic") return "dynamic";
  const type = held && asVal(held);
  if (type?.kind === "i32") return "scalar";
  if (type?.kind === "f64") return "number";
  const elements =
    held?.kind === "vec" ? asVal(held.elementType) : type && cx.resolver?.resolveVec?.(type)?.elementValType;
  if (elements?.kind !== "f64" && elements?.kind !== "i32") return undefined;
  // On the Prepared path only a proven vector has this type. The other lanes also give it to an annotated `number[]`, whose
  // `length` the program may set, and have no proof. The type comes first: the proof goes by the text of the name, which
  // another array may share.
  return cx.resolver?.numberVectors?.isVector(name) ? "short" : "numbers";
}
