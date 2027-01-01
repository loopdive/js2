// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Struct-backed objects: `object.*` on a shape, `class.*` on class instances (construction, members, calls,
 * `super`, `instanceof`) and `fnctor.*` on instances of function-style constructors.
 */
import type { IrVecLowering } from "../backend/handles.js";
import type { IrInstr, IrValueId } from "../nodes.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";
import { isInstanceViewed } from "../core/frame-forms.js";
import { inlineFieldOf } from "../core/types.js";
import { describeShape } from "./value-types.js";

type ObjectInstr = Extract<
  IrInstr,
  {
    kind:
      | "object.new"
      | "object.get"
      | "object.set"
      | "object.temporary"
      | "fnctor.new"
      | "fnctor.get"
      | "class.new"
      | "class.get"
      | "class.set"
      | "class.call"
      | "class.super_init"
      | "class.super_call"
      | "class.instanceof"
      | "class.static_call";
  }
>;

export function emitObjectInstr<S>(instr: ObjectInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf, dynamicScratch } = ctx;
  switch (instr.kind) {
    case "fnctor.new": {
      const lowering = resolver.resolveFnctor?.(instr.shape);
      if (
        !lowering ||
        !lowering.supportsConstruction ||
        lowering.resultIsExternref ||
        lowering.constructorResultType.kind !== "ref"
      ) {
        throw new Error(
          `ir/lower: fnctor.new ${instr.shape.constructorName} has no exact struct ABI resolver (${func.name})`,
        );
      }
      if (lowering.hiddenIdentity !== (instr.constructorIdentity !== null)) {
        throw new Error(`ir/lower: fnctor.new hidden identity disagrees with resolved ABI (${func.name})`);
      }
      for (const value of instr.captureArgs) emitValue(value, out);
      for (const value of instr.args) emitValue(value, out);
      if (instr.constructorIdentity !== null) emitValue(instr.constructorIdentity, out);
      if (emitter.backend !== "wasmgc") {
        throw new Error(
          `ir/lower: fnctor.new backend ${emitter.backend} has no representation contract (${func.name})`,
        );
      }
      // The validated WasmGC fnctor constructor handle is lowered as a plain call;
      // non-Wasm backends are rejected above.
      emitter.pushRaw(out, { op: "call", funcIdx: resolver.resolveFunc(lowering.constructorFunc) }); // pushraw-ok(#3521): validated fnctor constructor call
      return;
    }
    case "fnctor.get": {
      const lowering = resolver.resolveFnctor?.(instr.shape);
      if (
        !lowering ||
        !lowering.supportsFieldGet ||
        lowering.structTypeIdx === undefined ||
        lowering.instanceCarrierType.kind === "externref"
      ) {
        throw new Error(
          `ir/lower: fnctor.get ${instr.shape.constructorName} has no exact struct ABI resolver (${func.name})`,
        );
      }
      emitValue(instr.value, out);
      if (emitter.backend !== "wasmgc") {
        throw new Error(
          `ir/lower: fnctor.get backend ${emitter.backend} has no representation contract (${func.name})`,
        );
      }
      const field = lowering.field(instr.fieldName);
      // pushraw-ok(#3521): validated fnctor struct field read
      emitter.pushRaw(out, { op: "record.get", type: lowering.structTypeIdx, field: field.fieldIdx });
      if (field.refinement === "nullable-native-string") {
        if (field.logicalType.kind !== "string" || field.physicalType.kind !== "ref_null") {
          throw new Error(`ir/lower: fnctor.get ${instr.fieldName} has an invalid field refinement (${func.name})`);
        }
        emitter.pushRaw(out, { op: "object.non_null" }); // pushraw-ok(#3521): exact nullable native-string field refinement
      }
      return;
    }
    case "object.new": {
      const obj = resolver.resolveObject?.(instr.shape, instr.alloc);
      if (!obj) {
        throw new Error(`ir/lower: resolver cannot lower object<${describeShape(instr.shape)}> (${func.name})`);
      }
      // Push values in canonical (sorted) field order — same order as
      // shape.fields, which is also the WasmGC struct's declared field
      // order. The builder enforces value-count parity with shape arity,
      // so this loop always produces the right stack shape.
      // (a2) struct/object family (#1584 §2a): route through emitAggregateNew
      // — byte-identical {op:"struct.new"} on WasmGC.
      for (const v of instr.values) emitValue(v, out);
      emitter.emitAggregateNew(obj, instr.values.length, out);
      return;
    }
    case "object.get": {
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "object") {
        throw new Error(`ir/lower: object.get value must be an object IrType, got ${valueIrType.kind} (${func.name})`);
      }
      const obj = resolver.resolveObject?.(valueIrType.shape);
      if (!obj) {
        throw new Error(`ir/lower: resolver cannot lower object<${describeShape(valueIrType.shape)}> (${func.name})`);
      }
      // (a2): route through emitFieldGet — byte-identical {op:"struct.get"}
      // on WasmGC.
      emitValue(instr.value, out);
      emitter.emitFieldGet(obj, instr.name, out);
      return;
    }
    case "object.set": {
      const valueIrType = typeOf(instr.value);
      if (valueIrType.kind !== "object") {
        throw new Error(`ir/lower: object.set value must be an object IrType, got ${valueIrType.kind} (${func.name})`);
      }
      const obj = resolver.resolveObject?.(valueIrType.shape);
      if (!obj) {
        throw new Error(`ir/lower: resolver cannot lower object<${describeShape(valueIrType.shape)}> (${func.name})`);
      }
      // (a2): route through emitFieldSet — byte-identical {op:"struct.set"}
      // on WasmGC.
      emitValue(instr.value, out);
      emitValue(instr.newValue, out);
      emitter.emitFieldSet(obj, instr.name, out);
      return;
    }
    case "object.temporary":
      emitValue(instr.value, out);
      emitter.pushRaw(out, { op: "object.temporary" }); // pushraw-ok(#9568): the linear backend can reuse this block
      return;
    // Slice 4 (#1169d): class ops.
    case "class.new": {
      const record = resolver.resolveClassRecord?.(instr.shape);
      if (record) {
        const inline = instr.shape.fields.indexOf(inlineFieldOf(instr.shape)!);
        if (inline >= 0) emitVectorFields(instr.args[inline]!, ctx, out);
        for (const [index, arg] of instr.args.entries()) if (index !== inline) emitValue(arg, out);
        emitter.emitAggregateNew(record, instr.args.length, out, instr.isTemporary);
        return;
      }
      const cl = resolver.resolveClass?.(instr.shape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower class ${instr.shape.className} (${func.name})`);
      }
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, {
        op: "call",
        funcIdx: resolver.resolveFunc(instr.target ?? cl.constructorFunc),
      });
      return;
    }
    case "class.get": {
      const recvT = typeOf(instr.value);
      if (recvT.kind !== "class") {
        throw new Error(`ir/lower: class.get receiver must be class IrType, got ${recvT.kind} (${func.name})`);
      }
      const cl = resolver.resolveClassRecord?.(recvT.shape) ?? resolver.resolveClass?.(recvT.shape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower class ${recvT.shape.className} (${func.name})`);
      }
      emitValue(instr.value, out);
      if (inlineFieldOf(recvT.shape)?.name === instr.fieldName) return;
      emitter.emitFieldGet(cl, instr.fieldName, out);
      return;
    }
    case "class.set": {
      const recvT = typeOf(instr.value);
      if (recvT.kind !== "class") {
        throw new Error(`ir/lower: class.set receiver must be class IrType, got ${recvT.kind} (${func.name})`);
      }
      const cl = resolver.resolveClassRecord?.(recvT.shape) ?? resolver.resolveClass?.(recvT.shape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower class ${recvT.shape.className} (${func.name})`);
      }
      emitValue(instr.value, out);
      emitValue(instr.newValue, out);
      emitter.emitFieldSet(cl, instr.fieldName, out);
      return;
    }
    case "class.call": {
      const recvT = typeOf(instr.receiver);
      if (recvT.kind !== "class") {
        throw new Error(`ir/lower: class.call receiver must be class IrType, got ${recvT.kind} (${func.name})`);
      }
      const cl = resolver.resolveClass?.(recvT.shape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower class ${recvT.shape.className} (${func.name})`);
      }
      // `this` first, then user args, then call $<className>_<methodName>.
      emitValue(instr.receiver, out);
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, {
        op: "call",
        funcIdx: resolver.resolveFunc(cl.memberFunc(instr.memberKind, instr.methodName, instr.target)),
      });
      return;
    }
    case "class.super_init": {
      // #3000-E: `super(args)` — run the PARENT's `<parent>_init` on the
      // already-allocated `self`. Legacy `_init` signature is
      // `(...ctorParams, self) -> (ref $struct)` (self LAST), so emit the user
      // args first, then `self`, then call. The returned instance is discarded
      // (super() is a statement) → drop.
      const cl = resolver.resolveClass?.(instr.parentShape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower super class ${instr.parentShape.className} (${func.name})`);
      }
      for (const a of instr.args) emitValue(a, out);
      emitValue(instr.self, out);
      emitter.pushRaw(out, {
        op: "call",
        funcIdx: resolver.resolveFunc(instr.target ?? cl.initFunc),
      });
      emitter.pushRaw(out, { op: "drop" });
      return;
    }
    case "class.super_call": {
      // #3000-E: `super.<member>(args)` — static-dispatch to the PARENT's slot
      // with the subclass receiver first, then args; resolving against
      // `parentShape` (not the receiver's shape) bypasses any subclass override.
      // (#3522) `memberKind` picks the slot, absent means `"method"` as before.
      const cl = resolver.resolveClass?.(instr.parentShape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower super class ${instr.parentShape.className} (${func.name})`);
      }
      emitValue(instr.receiver, out);
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, {
        op: "call",
        funcIdx: resolver.resolveFunc(cl.memberFunc(instr.memberKind ?? "method", instr.methodName, instr.target)),
      });
      return;
    }
    case "class.instanceof": {
      // (#3144) `value instanceof <target>` — read the receiver struct's
      // hidden `__tag` (slot 0) and compare against the TARGET class's
      // instanceof-compatible tag set (own + descendants), mirroring the
      // legacy `compileInstanceOf` non-nullable-ref path. The IR class
      // carrier is a non-null `(ref $Struct)`, so no null arm exists.
      // (#8948) A sealed instance is told by its struct, from a dynamic value or (#9151) a reference.
      const record = resolver.resolveClassRecord?.(instr.targetShape);
      if (record) {
        emitValue(instr.value, out);
        if (!isInstanceViewed(typeOf(instr.value))) emitter.pushRaw(out, { op: "value.to_object" }); // pushraw-ok(#8948): only the neutral resolver has records
        emitter.pushRaw(out, { op: "object.is", type: record.typeIdx }); // pushraw-ok(#8948): as above
        return;
      }
      const recvT = typeOf(instr.value);
      if (recvT.kind !== "class") {
        throw new Error(`ir/lower: class.instanceof value must be class IrType, got ${recvT.kind} (${func.name})`);
      }
      const recvCl = resolver.resolveClass?.(recvT.shape);
      if (!recvCl) {
        throw new Error(`ir/lower: resolver cannot lower class ${recvT.shape.className} (${func.name})`);
      }
      const targetCl = resolver.resolveClass?.(instr.targetShape);
      if (!targetCl) {
        throw new Error(`ir/lower: resolver cannot lower class ${instr.targetShape.className} (${func.name})`);
      }
      const tags = targetCl.instanceOfTags;
      emitValue(instr.value, out);
      if (tags.length === 0) {
        // Tag-less target class — legacy parity: evaluate LHS, false.
        emitter.pushRaw(out, { op: "drop" });
        emitter.pushRaw(out, { op: "i32.const", value: 0 });
        return;
      }
      emitter.emitFieldGet(recvCl, "__tag", out);
      if (tags.length === 1) {
        emitter.pushRaw(out, { op: "i32.const", value: tags[0]! });
        emitter.pushRaw(out, { op: "i32.eq" });
        return;
      }
      // Multiple compatible tags: (tag == t0) || (tag == t1) || … via an
      // i32 scratch local (same shape as legacy's multi-tag emission).
      const scratch = dynamicScratch.instanceofTag();
      emitter.pushRaw(out, { op: "local.set", index: scratch });
      emitter.pushRaw(out, { op: "local.get", index: scratch });
      emitter.pushRaw(out, { op: "i32.const", value: tags[0]! });
      emitter.pushRaw(out, { op: "i32.eq" });
      for (let i = 1; i < tags.length; i++) {
        emitter.pushRaw(out, { op: "local.get", index: scratch });
        emitter.pushRaw(out, { op: "i32.const", value: tags[i]! });
        emitter.pushRaw(out, { op: "i32.eq" });
        emitter.pushRaw(out, { op: "i32.or" });
      }
      return;
    }
    case "class.static_call": {
      // (#3144) `C.m(args)` — legacy statics take NO self param
      // (class-bodies.ts: `methodParams = isStatic ? [] : [self]`), so
      // emission is args then a direct call by collision-relocated key.
      const cl = resolver.resolveClass?.(instr.shape);
      if (!cl) {
        throw new Error(`ir/lower: resolver cannot lower class ${instr.shape.className} (${func.name})`);
      }
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, {
        op: "call",
        funcIdx: resolver.resolveFunc(cl.memberFunc("static", instr.methodName, instr.target)),
      });
      return;
    }
    default:
      unhandledInstruction(instr, "emitObjectInstr");
  }
}

/** (#10959) What a struct that extends the type of `vector` takes over from it: the length and the elements. */
function emitVectorFields<S>(
  vector: IrValueId,
  { emitter, emitValue, typeOf, resolveVecType, ensureVecScratch }: IrBodyLoweringContext<S>,
  out: S,
): void {
  const layout = resolveVecType(typeOf(vector)) as IrVecLowering;
  const local = ensureVecScratch(layout.vecStructTypeIdx);
  emitValue(vector, out);
  emitter.emitLocalTee(local, out);
  emitter.emitVecLen(layout, out);
  emitter.emitLocalGet(local, out);
  emitter.emitVecDataPtr(layout, out);
}
