// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `dyn.*` operations that produce, classify or convert a dynamic value: `undefined`, `typeof`, `truthy`,
 * `to_number`, `to_string`, `eq`, `json_stringify`, `object_tag` and `string_carrier`.
 */
import type { IrInstr } from "../nodes.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";

type DynamicValueInstr = Extract<
  IrInstr,
  {
    kind:
      | "dyn.undefined"
      | "dyn.typeof"
      | "dyn.to_string"
      | "dyn.json_stringify"
      | "dyn.object_tag"
      | "dyn.string_carrier"
      | "dyn.truthy"
      | "dyn.to_number"
      | "dyn.eq";
  }
>;

export function emitDynamicValueInstr<S>(instr: DynamicValueInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf, dynamicScratch } = ctx;
  switch (instr.kind) {
    case "dyn.undefined": {
      // #7104 — the carrier's `undefined` value; no operands. The op sequence
      // comes from the `IrDynamicLowering` handle so each lane pushes exactly
      // the representation legacy's `emitUndefined` pushes.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.undefined (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // pushraw-ok(#7104): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitUndefined()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.typeof": {
      // #7104 — typeof over the boxed-any carrier via the lane's `__typeof`.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.typeof operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.typeof (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7104): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitTypeof()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.to_string": {
      // #7106 S1 — ToString over the boxed-any carrier via the lane's `__extern_toString`.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.to_string operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.to_string (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitToString()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.json_stringify": {
      // #7106 S1b — JSON.stringify over the boxed-any carrier via the native codec root.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.json_stringify operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.json_stringify (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitJsonStringify()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.object_tag": {
      // #7106 S1c — Object.prototype.toString.call over the boxed-any carrier.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.object_tag operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.object_tag (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitObjectToStringTag(dynamicScratch.toNumber)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.string_carrier": {
      // #7106 S1c — checked native-string carrier recovery, legacy's return ladder.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.string_carrier operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.string_carrier (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitStringCarrier()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.truthy": {
      // #2949 S5.1 — ToBoolean on a boxed-any carrier. The operand MUST be
      // dynamic (verifier enforces); the op sequence comes from the
      // `IrDynamicLowering` handle, which routes to the CANONICAL
      // `coercion-engine.emitToBoolean` (`__any_unbox_bool` gc /
      // `__is_truthy` host) — one ToBoolean engine, byte-parity with the
      // legacy condition path (June-audit D4). Result is i32, directly
      // usable as an if / loop / ternary condValue.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.truthy operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.truthy (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      for (const op of dyn.emitToBoolean()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.to_number": {
      // #2949 S5.3 — ToNumber on a boxed-any carrier → f64 (the numeric-
      // abstract relational operand conversion). The operand MUST be dynamic
      // (verifier enforces); the op sequence comes from the
      // `IrDynamicLowering` handle, which routes to the CANONICAL per-backend
      // ToNumber (`__any_to_f64` gc / `__unbox_number` host) — one ToNumber
      // engine (June-audit D4). String×string lexicographic relational is
      // DEFERRED (see the `dyn.to_number` node doc); this arm implements only
      // the numeric path.
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.to_number operand must be dynamic, got ${valueIrType.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.to_number (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out); // pushraw-ok(#4588): canonical backend ToNumber sequence follows
      for (const op of dyn.emitToNumber(dynamicScratch.toNumber)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.eq": {
      // #2949 S5.2 — strict/loose equality over two boxed-any carriers,
      // routed through the CANONICAL `__any_strict_eq` / `__any_eq` helpers
      // (June-audit D4). Both operands MUST be dynamic (verifier enforces);
      // each is marshalled to the `(ref null $AnyValue)` eq-helper ABI by
      // `emitEqOperand` (gc: identity; host: `__any_from_extern`) IMMEDIATELY
      // after it is pushed, so no scratch local is needed. The tag-5
      // classifier — incl. `NaN === NaN → false` — stays in the helper body.
      const lt = typeOf(instr.lhs);
      const rt = typeOf(instr.rhs);
      if (lt.kind !== "dynamic" || rt.kind !== "dynamic") {
        throw new Error(`ir/lower: dyn.eq operands must be dynamic, got ${lt.kind}/${rt.kind} (${func.name})`);
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(`ir/lower: resolver cannot lower dyn.eq (resolveDynamicLowering missing/null) (${func.name})`);
      }
      emitValue(instr.lhs, out);
      for (const op of dyn.emitEqOperand()) emitter.pushRaw(out, op);
      emitValue(instr.rhs, out);
      for (const op of dyn.emitEqOperand()) emitter.pushRaw(out, op);
      const call = instr.loose ? dyn.emitLooseEq(instr.negate) : dyn.emitStrictEq(instr.negate);
      for (const op of call) emitter.pushRaw(out, op);
      return;
    }
    default:
      unhandledInstruction(instr, "emitDynamicValueInstr");
  }
}
