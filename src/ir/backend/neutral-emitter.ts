// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#1713, #8405) The emitter of the Wasm backends. It writes neutral object operations: WasmGC resolves the finished body
// to GC instructions (`neutral-to-gc.ts`), linear memory lowers it to addresses.

import type { IrMemoryInstr } from "../core/nodes.js";
import { memoryInstruction } from "./memory-instruction.js";
import { emitConstInstr } from "./wasm-constants.js";
import type { IrLowerResolver } from "./lower-contracts.js";
import {
  asVal,
  type AllocSiteId,
  type IrBinop,
  type IrFuncRef,
  type IrGlobalRef,
  type IrInstr,
  type IrStringLengthProvider,
  type IrType,
  type IrUnop,
} from "../nodes.js";
import type { IrStringConcatMode, IrStringEncoding } from "../string-runtime.js";
import type { BlockType, ValType } from "../types.js";
import type { OrderRelation } from "../../shared/contracts/number-comparisons.js";
import type { RareArm } from "../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../try-table.js";
import type { StringBuilderEmitter } from "./string-contract.js";
import {
  STRING_BUILDER_INITIAL_CAP,
  stringBuilderAppendCharAtInstrs,
  stringBuilderAppendCodeUnitInstrs,
  stringBuilderAppendStringInstrs,
  stringBuilderInitInstrs,
  stringBuilderPresizedInitInstrs,
  stringBuilderReadInstrs,
} from "../../backend/wasmgc/lowering/wasm-string-builder.js";
import type {
  BackendEmitter,
  BackendI32BitwiseOp,
  BackendNumericConversionOp,
  BackendScalarConstType,
} from "./emitter.js";
import type {
  IrClassLowering,
  IrClosureLowering,
  IrObjectStructLowering,
  IrRefCellLowering,
  IrUnionLowering,
  IrVecLayout,
  IrVecLowering,
} from "./handles.js";

export class NeutralEmitter implements BackendEmitter {
  /** The dialect of the bodies it writes, which both backends take (#8427); the name is WasmGC's from before there was one. */
  readonly backend = "wasmgc" as const;
  constructor(private readonly stringRuntime?: IrLowerResolver) {}

  // #1584: the sink is a plain array and the raw escape hatch a direct `push`.
  newSink(): LoweredInstr[] {
    return [];
  }
  pushRaw(out: LoweredInstr[], instr: LoweredInstr): void {
    out.push(instr);
  }

  emitStringConst(
    value: string,
    alloc: AllocSiteId | undefined,
    out: LoweredInstr[],
    storage?: IrGlobalRef,
    materializer?: IrFuncRef,
  ): void {
    const ops = this.stringRuntime?.emitStringConst?.(value, alloc, storage, materializer);
    if (!ops) throw new Error("NeutralEmitter: string.const runtime is unavailable");
    out.push(...ops);
  }

  emitStringConcat(
    alloc: AllocSiteId | undefined,
    mode: IrStringConcatMode,
    out: LoweredInstr[],
    provider?: IrFuncRef,
  ): void {
    const ops = this.stringRuntime?.emitStringConcat?.(alloc, mode, provider);
    if (!ops) throw new Error("NeutralEmitter: string.concat runtime is unavailable");
    out.push(...ops);
  }

  emitStringRepeat(
    alloc: AllocSiteId | undefined,
    inputEncoding: IrStringEncoding,
    out: LoweredInstr[],
    provider?: IrFuncRef,
    countedStringAppendTripCount?: number,
  ): void {
    const ops = this.stringRuntime?.emitStringRepeat?.(alloc, inputEncoding, provider, countedStringAppendTripCount);
    if (!ops) throw new Error("NeutralEmitter: string.repeat runtime is unavailable");
    out.push(...ops);
  }

  emitStringEquals(negate: boolean, out: LoweredInstr[], provider?: IrFuncRef): void {
    const ops = this.stringRuntime?.emitStringEquals?.(provider);
    if (!ops) throw new Error("NeutralEmitter: string.eq runtime is unavailable");
    out.push(...ops);
    if (negate) out.push({ op: "i32.eqz" });
  }

  emitStringLength(
    _inputEncoding: IrStringEncoding | undefined,
    out: LoweredInstr[],
    provider?: IrStringLengthProvider,
  ): void {
    const ops = this.stringRuntime?.emitStringLen?.(_inputEncoding, provider);
    if (!ops) throw new Error("NeutralEmitter: string.len runtime is unavailable");
    out.push(...ops, { op: "f64.convert_i32_s" });
  }

  emitStringCharAt(
    _alloc: AllocSiteId | undefined,
    _inputEncoding: IrStringEncoding,
    out: LoweredInstr[],
    provider?: IrFuncRef,
  ): void {
    const ops = this.stringRuntime?.emitStringCharAt?.(_alloc, _inputEncoding, provider);
    if (!ops) throw new Error("NeutralEmitter: string.char_at runtime is unavailable");
    out.push(...ops);
  }

  emitStringCharCodeAt(_inputEncoding: IrStringEncoding, out: LoweredInstr[], provider?: IrFuncRef): void {
    const ops = this.stringRuntime?.emitStringCharCodeAt?.(_inputEncoding, provider);
    if (!ops) throw new Error("NeutralEmitter: string.char_code_at runtime is unavailable");
    out.push(...ops);
  }

  stringBuilder(): StringBuilderEmitter<LoweredInstr[]> | undefined {
    const lowering = this.stringRuntime?.resolveStringBuilderLowering?.();
    if (!lowering) return undefined;
    const { types: t, helpers } = lowering;
    return {
      bufType: { kind: "ref_null", typeIdx: t.data },
      flatType: { kind: "ref_null", typeIdx: t.flat },
      stringType: { kind: "ref_null", typeIdx: t.any },
      init: (sb, presize, out) =>
        out.push(
          ...(presize
            ? stringBuilderPresizedInitInstrs(t, sb, presize)
            : stringBuilderInitInstrs(t, sb, STRING_BUILDER_INITIAL_CAP)),
        ),
      appendString: (sb, scratch, out) => out.push(...stringBuilderAppendStringInstrs(t, sb, scratch, helpers)),
      appendCodeUnit: (sb, scratch, out) =>
        out.push(...stringBuilderAppendCodeUnitInstrs(t, sb, scratch, helpers.nextCap)),
      appendCharAt: (sb, scratch, out) => out.push(...stringBuilderAppendCharAtInstrs(t, sb, scratch, helpers)),
      read: (sb, out) => out.push(...stringBuilderReadInstrs(t, sb)),
      length: (sb, out) => out.push({ op: "local.get", index: sb.len }, { op: "f64.convert_i32_s" }),
    };
  }

  // ---- vec (array) ----------------------------------------------------

  emitVecLen(layout: IrVecLayout, out: LoweredInstr[]): void {
    if (layout.isBare) {
      out.push({ op: "sequence.length" });
      return;
    }
    out.push({
      op: "record.get",
      type: layout.vecStructTypeIdx,
      field: layout.lengthFieldIdx,
    });
  }

  emitVecDataPtr(layout: IrVecLayout, out: LoweredInstr[]): void {
    if (layout.isBare) return;
    out.push({
      op: "record.get",
      type: layout.vecStructTypeIdx,
      field: layout.dataFieldIdx,
    });
  }

  emitElemGet(layout: IrVecLayout, out: LoweredInstr[], inBounds?: true): void {
    const { kind } = layout.elementValType;
    const isPacked = kind === "i8" || kind === "i16";
    out.push({ op: isPacked ? "sequence.get_unsigned" : "sequence.get", type: layout.arrayTypeIdx, inBounds });
  }

  emitElemSet(layout: IrVecLowering, _valueScratchLocal: number, out: LoweredInstr[], inBounds?: true): void {
    out.push({ op: "sequence.set", type: layout.arrayTypeIdx, inBounds });
  }

  emitLanesGet(layout: IrVecLowering, out: LoweredInstr[]): void {
    out.push({ op: "sequence.get_lanes", type: layout.arrayTypeIdx });
  }

  emitLanesSet(layout: IrVecLowering, out: LoweredInstr[]): void {
    out.push({ op: "sequence.set_lanes", type: layout.arrayTypeIdx });
  }

  emitBufferGet(array: number, packed: boolean, out: LoweredInstr[]): void {
    out.push({ op: packed ? "sequence.get_unsigned" : "sequence.get", type: array, inBounds: true });
  }

  emitBufferSet(array: number, out: LoweredInstr[]): void {
    out.push({ op: "sequence.set", type: array, inBounds: true });
  }

  emitBufferFill(type: number, out: LoweredInstr[]): void {
    out.push({ op: "sequence.fill", type });
  }

  emitBufferCopy(to: number, from: number, out: LoweredInstr[]): void {
    out.push({ op: "sequence.copy", to, from });
  }

  emitBufferMatches(type: number, relation: OrderRelation, direction: 1 | -1, out: LoweredInstr[]): void {
    out.push({ op: "sequence.matches", type, relation, direction });
  }

  emitMemory(instr: IrMemoryInstr, out: LoweredInstr[]): void {
    out.push(memoryInstruction(instr));
  }

  emitVecSetLength(layout: IrVecLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.set", type: layout.vecStructTypeIdx, field: layout.lengthFieldIdx });
  }

  // #1804 — build a fixed-length vec from N element values already on the
  // stack (e0 deepest … eN top). Mirrors the legacy `compileArrayLiteral` fast
  // path (src/codegen/literals.ts): the vec struct is { length:i32,
  // data:(ref $arr) }, so the length (field 0) must sit BELOW the data ref
  // (field 1) for `struct.new`. `array.new_fixed` leaves the data ref on top,
  // so stash it in `dataScratchLocal`, push the length, re-load the data ref,
  // then `struct.new`.
  emitVecNewFixed(
    layout: IrVecLayout,
    count: number,
    capacity: number,
    dataScratchLocal: number | undefined,
    out: LoweredInstr[],
  ): void {
    if (capacity === count) {
      out.push({ op: "sequence.new_fixed", type: layout.arrayTypeIdx, length: count });
    } else if (count === 0 && capacity > 0) {
      out.push({ op: "i32.const", value: capacity });
      out.push({ op: "sequence.new_default", type: layout.arrayTypeIdx });
    } else {
      throw new Error(`NeutralEmitter: vec capacity ${capacity} unsupported for logical length ${count}`);
    }
    if (layout.isBare) return;
    const data = dataScratchLocal!;
    out.push({ op: "local.set", index: data });
    out.push({ op: "i32.const", value: count });
    out.push({ op: "local.get", index: data });
    out.push({ op: "object.non_null" });
    out.push({ op: "record.new", type: layout.vecStructTypeIdx });
  }

  // ---- scalars / locals / globals / control flow ----------------------

  emitConst(instr: Extract<IrInstr, { kind: "const" }>, funcName: string, out: LoweredInstr[]): void {
    if (instr.value.kind === "null") {
      if (!instr.resultType) {
        throw new Error(`NeutralEmitter: const null requires a result type (${funcName})`);
      }
      this.emitNull(instr.resultType, out);
      return;
    }
    // Delegate to the shared free function (unchanged) so the const-lowering
    // logic stays in one place. The arg order is the free fn's
    // `(instr, out, funcName)` -- the trait method's order is
    // `(instr, funcName, out)` to keep `out` last like every other method.
    emitConstInstr(instr, out, funcName);
  }

  // The cast mirrors lower.ts's documented `as Instr` pattern: `IrBinop`/`IrUnop`
  // are a superset of the bare-op `Instr` variants (they also name the
  // composite `js.*` bitwise ops). Those `js.*` ops are lowered to a multi-op
  // sequence in lower.ts and NEVER reach emitBinary, so the runtime value is
  // always a valid `Instr` -- the cast just states what the call site proves.
  emitBinary(op: IrBinop, out: LoweredInstr[]): void {
    out.push((op === "ref.eq" ? { op: "object.same" } : { op }) as LoweredInstr); // computed-op
  }

  emitUnary(op: IrUnop, out: LoweredInstr[]): void {
    out.push((op === "ref.is_null" ? { op: "object.is_null" } : { op }) as LoweredInstr);
  }

  emitScalarConst(type: BackendScalarConstType, value: number, out: LoweredInstr[]): void {
    out.push(type === "f64" ? { op: "f64.const", value } : { op: "i32.const", value });
  }

  emitNumericConversion(op: BackendNumericConversionOp, out: LoweredInstr[]): void {
    out.push({ op });
  }

  emitI32Bitwise(op: BackendI32BitwiseOp, out: LoweredInstr[]): void {
    out.push({ op });
  }

  emitLocalGet(index: number, out: LoweredInstr[]): void {
    out.push({ op: "local.get", index });
  }

  emitLocalSet(index: number, out: LoweredInstr[]): void {
    out.push({ op: "local.set", index });
  }

  emitLocalTee(index: number, out: LoweredInstr[]): void {
    out.push({ op: "local.tee", index });
  }

  emitGlobalGet(index: number, out: LoweredInstr[]): void {
    out.push({ op: "global.get", index });
  }

  emitGlobalSet(index: number, out: LoweredInstr[]): void {
    out.push({ op: "global.set", index });
  }

  emitDrop(out: LoweredInstr[]): void {
    out.push({ op: "drop" });
  }

  emitSelect(out: LoweredInstr[]): void {
    out.push({ op: "select" });
  }

  emitReturn(out: LoweredInstr[], properTail?: true): void {
    out.push(properTail ? { op: "return", properTail } : { op: "return" });
  }

  emitUnreachable(out: LoweredInstr[]): void {
    out.push({ op: "unreachable" });
  }

  emitIf(blockType: BlockType, then: LoweredInstr[], els: LoweredInstr[], out: LoweredInstr[], rare?: RareArm): void {
    out.push({ op: "if", blockType, then, else: els, ...(rare && { rare }) });
  }

  emitBr(depth: number, out: LoweredInstr[]): void {
    out.push({ op: "br", depth });
  }

  emitBrIf(depth: number, out: LoweredInstr[]): void {
    out.push({ op: "br_if", depth });
  }

  // ---- (a3) control-flow family (#1584 §2a). The bytecode backend realizes
  // the same intent as JZ/JNZ/JMP + backpatch labels.
  emitBlock(blockType: BlockType, body: LoweredInstr[], out: LoweredInstr[]): void {
    out.push({ op: "block", blockType, body });
  }

  emitLoop(blockType: BlockType, body: LoweredInstr[], out: LoweredInstr[]): void {
    out.push({ op: "loop", blockType, body, ofProgram: true });
  }

  // ---- (a6) union/boxing family (#2953) ----
  emitBox(layout: IrUnionLowering, member: ValType, value: LoweredInstr[], out: LoweredInstr[]): void {
    const fields: Array<() => void> = [];
    fields[layout.tagFieldIdx] = () => out.push({ op: "i32.const", value: layout.tagFor(member) });
    fields[layout.valFieldIdx] = () => out.push(...value);
    for (const emitField of fields) emitField();
    out.push({ op: "record.new", type: layout.typeIdx });
  }

  emitUnbox(layout: IrUnionLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: layout.typeIdx, field: layout.valFieldIdx });
  }

  emitTagLoad(layout: IrUnionLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: layout.typeIdx, field: layout.tagFieldIdx });
  }

  // ---- ref-coercion / null family (#2953). Operand evaluation remains with
  // the caller.
  emitNull(irType: IrType, out: LoweredInstr[]): void {
    const valType = asVal(irType);
    switch (valType?.kind) {
      case "ref":
      case "ref_null":
        out.push({ op: "object.null", type: valType.typeIdx });
        return;
      case "externref":
      case "ref_extern":
        out.push({ op: "value.null" });
        return;
      case "eqref":
        out.push({ op: "object.null", type: COMPARABLE_OBJECT });
        return;
      case "funcref":
        out.push({ op: "function.null" });
        return;
      default:
        throw new Error(`NeutralEmitter: cannot materialize null for IrType '${irType.kind}'`);
    }
  }

  emitToExternref(out: LoweredInstr[]): void {
    out.push({ op: "value.from_object" });
  }

  emitDowncast(target: { typeIdx: number } | IrType, out: LoweredInstr[]): void {
    // A nullable IrType target keeps null.
    const nullable = !("typeIdx" in target) && asVal(target)?.kind === "ref_null";
    out.push({ op: "object.as", type: refTargetTypeIdx(target), ...(nullable && { nullable }) });
  }

  emitFromExternref(target: { typeIdx: number } | IrType, out: LoweredInstr[]): void {
    out.push({ op: "value.to_object" });
    this.emitDowncast(target, out);
  }

  // ---- function-reference family (#2953). Name/handle resolution and operand
  // order remain with the caller.
  emitFuncRef(funcIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "function.value", function: funcIdx });
  }

  // ---- Promise aggregate family (#2953). The canonical Promise layout is { state: i32, value: externref, callbacks: externref,
  // $bag: externref, $handled: i32 }. The first three operands are already on
  // the stack; every new Promise starts without an expando bag or handler.
  emitPromiseNew(promiseTypeIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "value.null" });
    out.push({ op: "i32.const", value: 0 });
    out.push({ op: "record.new", type: promiseTypeIdx });
  }

  emitPromiseStateGet(promiseTypeIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: promiseTypeIdx, field: 0 });
  }

  emitPromiseValueGet(promiseTypeIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: promiseTypeIdx, field: 1 });
  }

  // ---- closure family (#2953). The caller has already emitted the lifted
  // function reference through emitFuncRef, captures, and any required cast.
  emitClosureNew(
    layout: IrClosureLowering,
    _captureCount: number,
    out: LoweredInstr[],
    method?: string,
    target?: number,
  ): void {
    const authorityGlobalIdx = layout.domCallbackAuthorityGlobalIdx?.();
    if (authorityGlobalIdx !== undefined && layout.realmStateInitializer !== undefined)
      throw new Error("closure allocation cannot combine unrelated DOM and realm state tails");
    if (authorityGlobalIdx !== undefined) out.push({ op: "global.get", index: authorityGlobalIdx });
    if (layout.realmStateInitializer !== undefined) out.push({ op: "call", funcIdx: layout.realmStateInitializer });
    out.push({
      op: "record.new",
      type: layout.structTypeIdx,
      ...(target !== undefined && { sourceClosure: { target, ...(method && { method }) } }),
    });
  }

  // (#3673) $arity operand — sits between the lifted funcref and the captures
  // in every root-wrapper-hierarchy closure allocation. (#4241) The `$bag`
  // expando slot follows it, so the two header operands are pushed together:
  // the trait has ONE hook for "the header operands between the funcref and
  // the captures", and splitting them would let a backend emit half a header.
  emitClosureArityOperand(arity: number, out: LoweredInstr[]): void {
    out.push({ op: "i32.const", value: arity });
    out.push({ op: "value.null" }); // (#4241) $bag — no expandos at birth
  }

  emitClosureFuncGet(layout: IrClosureLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: layout.structTypeIdx, field: layout.funcFieldIdx });
  }

  emitCaptureGet(layout: IrClosureLowering, index: number, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: layout.structTypeIdx, field: layout.capFieldIdx(index) });
  }

  // ---- (a1) call family (#1584 §2a). The bytecode backend realizes the same
  // intent as OP.CALL / OP.CALL_REF.
  emitCall(funcIdx: number, out: LoweredInstr[], prototypeMethod?: string): void {
    out.push({ op: "call", funcIdx, ...(prototypeMethod && { prototypeMethod }) });
  }

  emitCallRef(funcTypeIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "function.call", type: funcTypeIdx });
  }

  // ---- (a2) struct/object family (#1584 §2a). The bytecode backend realizes
  // the same intent as OP.STRUCT_NEW / STRUCT_GET / STRUCT_SET over a VM heap.
  emitAggregateNew(
    layout: IrObjectStructLowering,
    _fieldCount: number,
    out: LoweredInstr[],
    isTemporary?: boolean,
  ): void {
    out.push({ op: "record.new", type: layout.typeIdx, ...(isTemporary && { isTemporary }) });
  }

  emitFieldGet(layout: IrObjectStructLowering | IrClassLowering, name: string, out: LoweredInstr[]): void {
    out.push({
      op: "record.get",
      type: structTypeIdxOf(layout),
      field: layout.fieldIdx(name),
    });
  }

  emitFieldSet(layout: IrObjectStructLowering | IrClassLowering, name: string, out: LoweredInstr[]): void {
    out.push({
      op: "record.set",
      type: structTypeIdxOf(layout),
      field: layout.fieldIdx(name),
    });
  }

  // ---- (a4) try-throw family (#1584 §2a). The bytecode backend realizes the
  // same intent as OP.THROW / OP.TRY_START+TRY_END + the exceptionTable.
  emitThrow(tagIdx: number, out: LoweredInstr[]): void {
    out.push({ op: "throw", tagIdx });
  }

  emitRethrow(depth: number, out: LoweredInstr[]): void {
    out.push({ op: "rethrow", depth });
  }

  emitTry(
    blockType: BlockType,
    body: LoweredInstr[],
    catches: { tagIdx: number; body: LoweredInstr[] }[],
    catchAll: LoweredInstr[] | undefined,
    out: LoweredInstr[],
  ): void {
    if (catches.length > 0) {
      out.push(
        buildStandardTryTable(
          blockType,
          body,
          catches.map((clause) => ({
            kind: "catch",
            tagIdx: clause.tagIdx,
            payloadType: { kind: "externref" },
            body: clause.body,
          })),
        ),
      );
      return;
    }

    if (!catchAll) {
      throw new Error("NeutralEmitter: standardized try requires a handler");
    }
    const tagIdx = this.stringRuntime?.ensureExnTag?.();
    if (tagIdx === undefined) {
      throw new Error("NeutralEmitter: standardized try requires the shared exception tag");
    }
    const handler = [...catchAll];
    const terminal = handler[handler.length - 1];
    if (!terminal || terminal.op !== "rethrow" || terminal.depth !== 0) {
      throw new Error("NeutralEmitter: standardized finally handler must end in rethrow 0");
    }
    // The handler block result leaves the caught externref on the operand
    // stack beneath the balanced finally body. Replace legacy rethrow with
    // a throw of that same payload through the module's shared tag.
    handler[handler.length - 1] = { op: "throw", tagIdx };
    out.push(
      buildStandardTryTable(blockType, body, [
        { kind: "catch", tagIdx, payloadType: { kind: "externref" }, body: handler },
      ]),
    );
  }

  // ---- (a5) ref-cell family (#2953): a 1-field mutable record. ----
  emitRefCellNew(layout: IrRefCellLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.new", type: layout.typeIdx });
  }

  emitRefCellGet(layout: IrRefCellLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.get", type: layout.typeIdx, field: layout.fieldIdx });
  }

  emitRefCellSet(layout: IrRefCellLowering, out: LoweredInstr[]): void {
    out.push({ op: "record.set", type: layout.typeIdx, field: layout.fieldIdx });
  }
}

/** The WasmGC struct typeIdx for an object (`typeIdx`) or class (`structTypeIdx`). */
function structTypeIdxOf(layout: IrObjectStructLowering | IrClassLowering): number {
  return "typeIdx" in layout ? layout.typeIdx : layout.structTypeIdx;
}

function refTargetTypeIdx(target: { typeIdx: number } | IrType): number {
  if ("typeIdx" in target) return target.typeIdx;
  const valType = asVal(target);
  if (valType?.kind === "ref" || valType?.kind === "ref_null") return valType.typeIdx;
  throw new Error(`NeutralEmitter: ref cast target must be a ref IrType, got '${target.kind}'`);
}
