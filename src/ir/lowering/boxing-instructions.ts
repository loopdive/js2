// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Tagged-union and externref carriers: `box` a concrete value, `unbox` it, test its tag (`tag.test`), and
 * the crossings `coerce.to_externref` and `coerce.from_externref`.
 */
import { isInstanceViewed } from "../core/frame-forms.js";
import { type IrInstr, type IrType, asVal } from "../nodes.js";
import { jsTagOf } from "../js-tag-domain.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";
import { lowerIrTypeToValType, memberValType } from "./value-types.js";

type BoxingInstr = Extract<
  IrInstr,
  { kind: "box" | "unbox" | "tag.test" | "coerce.to_externref" | "coerce.from_externref" }
>;

export function emitBoxingInstr<S>(instr: BoxingInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf, dynamicScratch } = ctx;
  switch (instr.kind) {
    case "box": {
      // #2949 slice 3 — box-to-dynamic: erase a concrete value into the
      // module's canonical boxed-any carrier. The op sequence comes from
      // the `IrDynamicLowering` handle (integration.ts), which routes
      // through the CANONICAL boxing entry points — `boxToAny` /
      // `__any_box_*` on the gc strategy, the `__box_number` import family
      // on host — never a second boxing engine (June-audit D4). The
      // operand's mode-resolved ValType picks the arm, exactly as legacy's
      // `coerceType(from, <any-carrier>)` dispatches on the same kind.
      if (instr.toType.kind === "dynamic") {
        const dyn = resolver.resolveDynamicLowering?.();
        if (!dyn) {
          throw new Error(
            `ir/lower: resolver cannot lower box-to-dynamic (resolveDynamicLowering missing/null) (${func.name})`,
          );
        }
        const operandIr = typeOf(instr.value);
        if (operandIr.kind === "dynamic") {
          // Verifier R1 backstop — a re-box is provably redundant.
          throw new Error(`ir/lower: box operand is already dynamic (${func.name})`);
        }
        const fromVal = lowerIrTypeToValType(operandIr, resolver, func.name);
        emitValue(instr.value, out);
        // The target's tag refinement (if the producer proved a partition)
        // becomes the boxing hint — e.g. a Boolean-refined i32 boxes as a
        // tag-4 boolean instead of the unbranded NUMBER default.
        // #3954 — the refinement is an opaque `TagId`; the `IrDynamicLowering`
        // contract (backend/handles.ts, frozen #3029-S1) still speaks `JsTag`.
        // `jsTagOf` is the ONE explicit crossing and throws on a foreign id
        // rather than emitting a bogus `$AnyValue.tag` constant.
        const boxHint = instr.toType.tag === undefined ? undefined : jsTagOf(instr.toType.tag);
        // pushraw-ok(#2949): pre-existing hatch — emitBox returns an opaque Instr[] by contract
        for (const op of dyn.emitBox(fromVal, boxHint)) emitter.pushRaw(out, op);
        return;
      }
      // `toType` must be a union (V1 only boxes into tagged unions). The
      // tag + value are pushed onto the stack in declaration order, then
      // struct.new builds the union instance.
      if (instr.toType.kind !== "union") {
        throw new Error(`ir/lower: box target must be a union IrType, got ${instr.toType.kind} (${func.name})`);
      }
      const valueType = asVal(typeOf(instr.value));
      if (!valueType) {
        throw new Error(`ir/lower: box value must be a val-kind IrType (${func.name})`);
      }
      // #1926 — unwrap each member IrType to its backend ValType.
      const members = instr.toType.members.map((m) => memberValType(m, func.name));
      const union = resolver.resolveUnion?.(members);
      if (!union) {
        throw new Error(
          `ir/lower: resolver cannot lower union<${members.map((m) => m.kind).join(",")}> (${func.name})`,
        );
      }
      if (!emitter.emitBox) {
        throw new Error(`ir/lower: ${emitter.backend} backend cannot lower union boxing (${func.name})`);
      }
      const boxedValue = emitter.newSink();
      emitValue(instr.value, boxedValue);
      emitter.emitBox(union, valueType, boxedValue, out);
      return;
    }
    case "unbox": {
      // Caller must have proved the tag already; lowering is a plain
      // `struct.get $val`. A future debug mode may prepend a tag check.
      const valueIrType = typeOf(instr.value);
      // #2949 slice 3 — unbox-from-dynamic: read the proven partition's
      // payload off the carrier. `tagId` is verifier-REQUIRED here (R2,
      // payload-bearing partitions only); the handle picks the payload
      // read (gc: canonical `__any_unbox_f64`/`__any_unbox_i32` readers /
      // struct.get; host: `__unbox_number` family / identity).
      if (valueIrType.kind === "dynamic") {
        const dyn = resolver.resolveDynamicLowering?.();
        if (!dyn) {
          throw new Error(
            `ir/lower: resolver cannot lower unbox-from-dynamic (resolveDynamicLowering missing/null) (${func.name})`,
          );
        }
        if (instr.tagId === undefined) {
          // Verifier R2 backstop.
          throw new Error(`ir/lower: unbox on a dynamic operand requires tagId (${func.name})`);
        }
        emitValue(instr.value, out);
        // #3954 phase 3 (W4) — the instruction field is now a neutral
        // `TagId`; the `IrDynamicLowering` contract (backend/handles.ts,
        // frozen #3029-S1) still speaks `JsTag`. `jsTagOf` is the same
        // explicit crossing the box arm above uses, and throws on a foreign
        // id rather than reading a bogus partition. Moving this crossing into
        // `integration.ts` is W2/W6 and is deliberately NOT done here.
        // pushraw-ok(#2949): pre-existing hatch — emitUnbox returns an opaque Instr[] by contract
        for (const op of dyn.emitUnbox(jsTagOf(instr.tagId))) emitter.pushRaw(out, op);
        return;
      }
      if (valueIrType.kind !== "union") {
        throw new Error(`ir/lower: unbox value must be a union IrType, got ${valueIrType.kind} (${func.name})`);
      }
      // #1926 — unwrap each member IrType to its backend ValType.
      const unboxMembers = valueIrType.members.map((m) => memberValType(m, func.name));
      const union = resolver.resolveUnion?.(unboxMembers);
      if (!union) {
        throw new Error(
          `ir/lower: resolver cannot lower union<${unboxMembers.map((m) => m.kind).join(",")}> (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      if (!emitter.emitUnbox) {
        throw new Error(`ir/lower: ${emitter.backend} backend cannot lower union unboxing (${func.name})`);
      }
      emitter.emitUnbox(union, out);
      return;
    }
    case "tag.test": {
      // Emit struct.get $tag; i32.const <tagFor(tag)>; i32.eq.
      const valueIrType = typeOf(instr.value);
      // #2949 slice 3 — tag.test-on-dynamic: does the carrier's runtime
      // tag match the partition? `tagId` is verifier-REQUIRED here (R3,
      // ANY partition incl. Null/Undefined). Number partitions test the
      // numeric CLASS in both strategies (the V2 contract — see
      // `IrDynamicLowering` in backend/handles.ts for the WHY). The
      // scratch callback lazily allocates a carrier-typed local for arms
      // that read the operand twice (host Object test).
      if (valueIrType.kind === "dynamic") {
        const dyn = resolver.resolveDynamicLowering?.();
        if (!dyn) {
          throw new Error(
            `ir/lower: resolver cannot lower tag.test-on-dynamic (resolveDynamicLowering missing/null) (${func.name})`,
          );
        }
        if (instr.tagId === undefined) {
          // Verifier R3 backstop.
          throw new Error(`ir/lower: tag.test on a dynamic operand requires tagId (${func.name})`);
        }
        emitValue(instr.value, out);
        // #3954 phase 3 (W4) — see the `unbox` arm: `jsTagOf` is the one
        // explicit TagId→JsTag crossing at the frozen handle contract.
        for (const op of dyn.emitTagTest(jsTagOf(instr.tagId), () => dynamicScratch.tag(dyn.carrier))) {
          emitter.pushRaw(out, op);
        }
        return;
      }
      if (valueIrType.kind !== "union") {
        throw new Error(`ir/lower: tag.test value must be a union IrType, got ${valueIrType.kind} (${func.name})`);
      }
      // #2949 — `tag` became optional (dynamic operands use `tagId`); the
      // union path still REQUIRES it (verifier enforces; this is the
      // structural backstop).
      if (!instr.tag) {
        throw new Error(`ir/lower: tag.test on a union operand requires a ValType tag (${func.name})`);
      }
      // #1926 — unwrap each member IrType to its backend ValType.
      const tagTestMembers = valueIrType.members.map((m) => memberValType(m, func.name));
      const union = resolver.resolveUnion?.(tagTestMembers);
      if (!union) {
        throw new Error(
          `ir/lower: resolver cannot lower union<${tagTestMembers.map((m) => m.kind).join(",")}> (${func.name})`,
        );
      }
      const tag = union.tagFor(instr.tag);
      emitValue(instr.value, out);
      if (!emitter.emitTagLoad) {
        throw new Error(`ir/lower: ${emitter.backend} backend cannot lower union tag loads (${func.name})`);
      }
      emitter.emitTagLoad(union, out);
      emitter.emitConst(
        {
          kind: "const",
          result: null,
          resultType: null,
          value: { kind: "i32", value: tag },
        },
        func.name,
        out,
      );
      emitter.emitBinary("i32.eq", out);
      return;
    }
    // Slice 6 part 3 (#1182) — coercion + iterator protocol ops.
    case "coerce.to_externref": {
      // Push the value, then re-tag an anyref subtype → externref.
      //
      // #2955 — whether the operand is ALREADY externref is a string-mode
      // decision that belongs HERE, at lower time, not in the from-ast
      // front-end. `extern.convert_any` maps an anyref subtype into
      // externref, but it is INVALID over an operand whose Wasm valtype is
      // already externref (externref is not itself an anyref subtype). In
      // host-strings mode `IrType.string` lowers to externref, so the
      // convert must be ELIDED; in native-strings mode it lowers to
      // `(ref $AnyString)` (an anyref subtype) and the convert is REQUIRED.
      // An operand already typed `(val) externref` is likewise a no-op.
      // Emitting the convert over an already-externref operand is dead
      // today (from-ast guards every site), so this elision is byte-inert
      // for existing callers while letting from-ast drop those guards and
      // emit `coerce.to_externref` mode-agnostically (identical IR in both
      // string modes; per-mode lowered bytes unchanged).
      emitValue(instr.value, out);
      const opTy = typeOf(instr.value);
      const alreadyExternref =
        (opTy.kind === "val" && opTy.val.kind === "externref") ||
        opTy.kind === "extern" ||
        opTy.kind === "callable" ||
        (opTy.kind === "string" && resolver.resolveString?.()?.kind === "externref") ||
        // (#7106 S3a) the boxed-any carrier on the host strategy IS externref
        // (`IrDynamicLowering.carrier`); only the `$AnyValue` carrier converts.
        (opTy.kind === "dynamic" && resolver.resolveDynamicLowering?.()?.carrier.kind === "externref");
      if (!alreadyExternref) {
        emitter.emitToExternref(out);
      }
      return;
    }
    case "coerce.from_externref": {
      emitValue(instr.value, out);
      const target: IrType = { kind: "val", val: lowerIrTypeToValType(instr.resultType!, resolver, func.name) };
      // (#9045) A reference to a sealed instance has left the carrier already.
      if (isInstanceViewed(typeOf(instr.value))) emitter.emitDowncast(target, out);
      else emitter.emitFromExternref(target, out);
      return;
    }
    default:
      unhandledInstruction(instr, "emitBoxingInstr");
  }
}
