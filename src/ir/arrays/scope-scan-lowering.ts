// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { SCOPE_SCAN_GUARD, scopeScanGuardHint } from "../../shared/contracts/scope-scan-guard.js";
import { ts } from "../../ts-api.js";
import { planScopeScanGuards } from "../analysis/scope-scan-guards.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { speculativeReceiver, type SpeculativeHost } from "../functions/prepared-lane.js";
import { asVal, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { prepareBackwardScanMask, type BackwardMaskBinding } from "./backward-array-scan.js";

type ScopeScanPlan = NonNullable<ReturnType<typeof planScopeScanGuards>>;
type MaskBinding = (identifier: ts.Identifier) => BackwardMaskBinding | undefined;
/** A mask operand whose read is pure: a number that needs no check, or a carrier the runtime checks. */
type GetterMask = "number" | BackwardMaskBinding;

const I32 = irVal({ kind: "i32" });
const REF = irVal({ kind: "externref" });
const BOOL = irBool();

/** The getter masks are only checked for purity. */
function getterMask(operand: ScopeScanPlan["getterMasks"][number], binding: MaskBinding): GetterMask | undefined {
  if (!ts.isIdentifier(operand)) return "number";
  const storage = binding(operand);
  const type = storage && asVal(storage.type);
  if (type?.kind === "f64" || (type?.kind === "i32" && !type.symbol)) return "number";
  if (storage?.type.kind === "dynamic") return storage;
}

/** Resolve every mask before emitting any speculative read. */
function prepareMasks(plan: ScopeScanPlan, binding: MaskBinding) {
  const getters = plan.getterMasks.map((operand) => getterMask(operand, binding));
  const include = prepareBackwardScanMask(plan.scan.operands, binding);
  const exclude = prepareBackwardScanMask(plan.extra?.exclude ?? [], binding);
  if (include && exclude && getters.every((mask) => mask !== undefined)) return { getters, include, exclude };
}

/**
 * Answer a run of literal-demand guards with one scan of the scope stack. The covered statements follow as written on
 * a miss. Returns how many statements it covers, 0 when it emitted nothing.
 */
export function emitScopeScanGuards(
  stmts: readonly ts.Statement[],
  start: number,
  host: SpeculativeHost & { readonly builder: IrFunctionBuilder },
  lowering: {
    readonly binding: MaskBinding;
    readonly operand: (expression: ts.Expression) => IrValueId;
    readonly ordinary: (covered: number) => void;
  },
): number {
  const { builder: b, objectEnvironment, scope } = host;
  const receiver = objectEnvironment ? undefined : speculativeReceiver(host);
  if (receiver === undefined) return 0;
  const plan = planScopeScanGuards(stmts, start);
  if (!plan) return 0;
  const { first, second, scan, extra } = plan;
  const name = scope.get(first.name.text);
  if (name?.kind !== "local" && name?.kind !== "slot") return 0;

  // The recorded getter and scanner bind their masks in this same module,
  // outside every function. Do not substitute any shadowing local, TDZ access,
  // or getter-based global.
  const masks = prepareMasks(plan, (id) =>
    scope.has(id.text) && scope.get(id.text)?.kind !== "moduleGlobal" ? undefined : lowering.binding(id),
  );
  if (!masks) return 0;

  const integral = (value: number) => b.emitConst({ kind: "i32", value }, I32);
  const literal = (text: string) => b.emitCoerceToExternref(b.emitStringConst(text));
  const nil = () => b.emitConst({ kind: "null", ty: REF }, REF);
  const optional = (text: string | undefined) => (text === undefined ? nil() : literal(text));
  const carried = (mask: GetterMask | undefined) =>
    mask && mask !== "number" ? b.emitCoerceToExternref(mask.read()) : nil();
  const included = masks.include(b);
  const excluded = masks.exclude(b);
  const valid =
    included.valid !== undefined && excluded.valid !== undefined
      ? b.emitBinary("i32.and", included.valid, excluded.valid, BOOL)
      : (included.valid ?? excluded.valid);
  const probe = () =>
    b.emitCall(
      irIntrinsicFuncRef(SCOPE_SCAN_GUARD),
      [
        b.emitCoerceToExternref(receiver),
        b.emitCoerceToExternref(lowering.operand(first.name)),
        literal(first.field!),
        literal(second.field!),
        literal(plan.method),
        literal(first.literals[0]!),
        literal(second.literals[0]!),
        literal(scan.array),
        literal(scan.bits),
        included.mask ?? integral(0),
        included.carrier ?? nil(),
        carried(masks.getters[0]),
        carried(masks.getters[1]),
        optional(extra?.method),
        optional(extra?.getter),
        optional(extra?.literal),
        excluded.mask ?? integral(0),
        excluded.carrier ?? nil(),
        carried(masks.getters[2]),
        carried(masks.getters[3]),
      ],
      BOOL,
      scopeScanGuardHint(plan.targets),
    )!;
  const hit =
    valid === undefined
      ? probe()
      : b.emitIfElseValue(valid, probe, () => b.emitConst({ kind: "i32", value: 0 }, BOOL), BOOL);
  const covered = extra ? 4 : 2;
  const miss = b.collectBodyInstrs(() => lowering.ordinary(covered));
  b.emitIfStmt({ cond: b.emitUnary("i32.eqz", hit, BOOL), then: miss, else: [] });
  return covered;
}
