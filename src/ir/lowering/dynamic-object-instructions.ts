// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `dyn.*` operations that treat a dynamic value as an object (`own_property`, `member_get`, `member_set`,
 * `instanceof`, `instanceof_fn`, `construct`) or read the dynamic call frame (`current_this`, `global_object`,
 * `arguments_length`, `publish_argc`).
 */
import type { IrInstr } from "../nodes.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";

type DynamicObjectInstr = Extract<
  IrInstr,
  {
    kind:
      | "dyn.own_property"
      | "dyn.arguments_length"
      | "dyn.current_this"
      | "dyn.global_object"
      | "dyn.instanceof_fn"
      | "dyn.instanceof"
      | "dyn.publish_argc"
      | "dyn.construct"
      | "dyn.member_get"
      | "dyn.member_set";
  }
>;

export function emitDynamicObjectInstr<S>(instr: DynamicObjectInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf } = ctx;
  switch (instr.kind) {
    case "dyn.own_property": {
      // #7106 S1g — receiver then key, both carriers, then the provider call.
      for (const [label, operand] of [
        ["receiver", instr.receiver],
        ["key", instr.key],
      ] as const) {
        const t = typeOf(operand);
        if (t.kind !== "dynamic") {
          throw new Error(`ir/lower: dyn.own_property ${label} must be dynamic, got ${t.kind} (${func.name})`);
        }
      }
      const dynOwn = resolver.resolveDynamicLowering?.();
      if (!dynOwn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.own_property (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.receiver, out);
      emitValue(instr.key, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dynOwn.emitOwnPropertyTest(instr.test)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.arguments_length": {
      // #7106 S1e — the invocation's actual argument count, legacy's prologue.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.arguments_length (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitArgumentsLength(instr.formals)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.current_this": {
      // #7106 S3c — the invocation's `this`, legacy's receiver ladder.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.current_this (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitCurrentThis(instr.strict)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.global_object": {
      // #7106 — the realm's global object (legacy's `emitNativeGlobalThisObject`).
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.global_object (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitGlobalObject()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.instanceof_fn": {
      // #7106 S3c — OrdinaryHasInstance against F's per-function prototype.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.instanceof_fn (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitInstanceOfFunction(instr.target.name)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.instanceof": {
      // #7106 — legacy's generic runtime operator over two carriers.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.instanceof (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      emitValue(instr.target, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitInstanceOf()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.publish_argc": {
      // #7106 S1i — the call site's argument count, legacy's `emitSetArgc`.
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.publish_argc (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitPublishArgc(instr.count)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.construct": {
      // #7106 S3a — `new <dynamic callee>(<dynamic args>)` through the lane's
      // ordinary-[[Construct]] driver; callee then args, source order.
      for (const [label, operand] of [
        ["callee", instr.callee] as const,
        ...instr.args.map((a, i) => [`arg${i}`, a] as const),
      ]) {
        const t = typeOf(operand);
        if (t.kind !== "dynamic") {
          throw new Error(`ir/lower: dyn.construct ${label} must be dynamic, got ${t.kind} (${func.name})`);
        }
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.construct (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.callee, out);
      for (const arg of instr.args) emitValue(arg, out);
      // pushraw-ok(#7106): same opaque Instr[] contract as emitBox
      for (const op of dyn.emitConstruct(instr.args.length)) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.member_get": {
      // #3053 U1 / #2949 S5.4 — dynamic member read `recv[key]` / `recv.name`
      // through the unified reader primitive `__dyn_member_get(recv, key)`
      // (#3053 U0). Both operands MUST be dynamic carriers (verifier +
      // builder enforce); the handle emits a bare `[call __dyn_member_get]`
      // and flips `ctx.usesDynMemberGet` so the finalize `ensureDynMemberGet`
      // pass builds the helper. The result is the identity-preserving,
      // tag-honest carrier — no externref↔$AnyValue impedance at the boundary
      // (the helper closes the round-trip in its own frame).
      const recvT = typeOf(instr.recv);
      const keyT = typeOf(instr.key);
      if (recvT.kind !== "dynamic" || keyT.kind !== "dynamic") {
        throw new Error(
          `ir/lower: dyn.member_get operands must be dynamic, got ${recvT.kind}/${keyT.kind} (${func.name})`,
        );
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.member_get (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      emitValue(instr.recv, out);
      emitValue(instr.key, out);
      for (const op of dyn.emitMemberGet()) emitter.pushRaw(out, op);
      return;
    }
    case "dyn.member_set": {
      const recvT = typeOf(instr.recv);
      const keyT = typeOf(instr.key);
      const valueT = typeOf(instr.value);
      if (recvT.kind !== "dynamic" || keyT.kind !== "dynamic" || valueT.kind !== "dynamic") {
        throw new Error(
          `ir/lower: dyn.member_set operands must be dynamic, got ${recvT.kind}/${keyT.kind}/${valueT.kind} (${func.name})`,
        );
      }
      const dyn = resolver.resolveDynamicLowering?.();
      if (!dyn) {
        throw new Error(
          `ir/lower: resolver cannot lower dyn.member_set (resolveDynamicLowering missing/null) (${func.name})`,
        );
      }
      // JS assignment evaluation order: receiver, key, RHS. The SSA
      // scheduler anchors this side-effecting instruction; operands are
      // emitted in the same order immediately before the strict helper call.
      emitValue(instr.recv, out);
      emitValue(instr.key, out);
      emitValue(instr.value, out);
      // pushraw-ok(#3795): backend-provided dynamic store sequence is rejected by non-Wasm backend legality
      for (const op of dyn.emitMemberSet(instr.sloppy === true)) emitter.pushRaw(out, op);
      return;
    }
    default:
      unhandledInstruction(instr, "emitDynamicObjectInstr");
  }
}
