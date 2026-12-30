// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Per-backend IR legality verifier (#1850).
//
// `verifyIrFunction` answers "is this a valid IR function?". This pass answers
// the emit-boundary question: "is this valid IR legal for the selected backend
// emitter?". Keeping the check before lowering gives unsupported backend
// surfaces a localized diagnostic instead of a late raw-emitter throw or
// malformed Wasm.

import { rowOf } from "../core/instruction-fields.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import type { IrConst, IrFunction, IrInstr } from "../core/nodes.js";
import type { IrPartialBackend } from "../core/operations/operation.js";
import { asVal, type IrClassShape, type IrType } from "../core/types.js";
import type { IrFnctorShape } from "../core/fnctor-shapes.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { askedByPart } from "../packed/by-part.js";
import { adjacentStores } from "./adjacent-stores.js";
import { readingOf } from "../packed/reading.js";

export type IrBackendKind = "wasmgc" | "linear";

export interface IrBackendLegalityError {
  readonly message: string;
  readonly func: string;
  readonly block?: number;
  readonly instr?: string;
}

/** The other constants are references, which each backend makes in its own way. */
const LINEAR_CONSTANTS: ReadonlySet<IrConst["kind"]> = new Set(["i32", "i64", "f32", "f64", "bool"]);
const LINEAR_INTRINSICS: ReadonlySet<IntrinsicId> = new Set([
  "js.to_uint32",
  "math.abs",
  "math.ceil",
  "math.clz32",
  "math.floor",
  "math.fround",
  "math.imul",
  "math.max",
  "math.min",
  "math.sqrt",
  "math.trunc",
]);

/** What a backend lacks of `instr`, which may be less than its kind. */
function lackOf(backend: IrPartialBackend, instr: IrInstr): string | null {
  if (!rowOf(instr.kind).backends.includes(backend))
    return `IR instruction '${instr.kind}' at the function-lowering boundary`;
  if (instr.kind === "const" && !LINEAR_CONSTANTS.has(instr.value.kind)) return `const '${instr.value.kind}'`;
  if (instr.kind === "intrinsic" && !LINEAR_INTRINSICS.has(instr.id))
    return `semantic intrinsic '${instr.id}' without a native backend operation`;
  return null;
}

function backendInstrError(backend: IrBackendKind, instr: IrInstr): string | null {
  if (backend === "wasmgc") return null;
  const lack = lackOf(backend, instr);
  if (lack) return `${backend} backend does not support ${lack}`;
  // Linear memory repeats bytes, which are characters only in an ASCII text.
  return instr.kind === "string.repeat" && instr.encodingEvidence !== "ascii"
    ? `${backend} backend requires authenticated ASCII evidence for string.repeat, got '${instr.encodingEvidence}'`
    : null;
}

/** Optional finalized ABI authority used only by the WasmGC fnctor seam. */
export interface IrBackendFnctorResolver {
  resolveFnctor?(shape: IrFnctorShape): {
    readonly supportsConstruction: boolean;
    readonly supportsFieldGet: boolean;
  } | null;
}

export function verifyIrBackendLegality(
  func: IrFunction,
  backend: IrBackendKind,
  fnctorResolver?: IrBackendFnctorResolver,
): IrBackendLegalityError[] {
  const check = new LegalityCheck(func.name, backend, fnctorResolver);
  for (const p of func.params) check.type(p.type, undefined, `param ${p.name}`);
  func.resultTypes.forEach((type, i) => check.type(type, undefined, `result ${i}`));
  for (const slot of func.slots ?? [])
    checkValType(backend, slot.type, check.errors, func.name, undefined, `slot ${slot.name}`);

  const stores = adjacentStores(func);
  if (stores) {
    for (const instr of stores) check.instr(instr, func.blocks[0]!.id);
    return check.errors;
  }

  const packed = readingOf(func);
  const isLegalAlone = LEGAL_ALONE[backend];
  func.blocks.forEach((block, place) => {
    const blockId = block.id as number;
    block.blockArgTypes.forEach((type, i) => check.type(type, blockId, `block arg ${i}`));
    packed.forEach(packed.blockFirst[place]!, (row) => {
      if (!isLegalAlone(packed, row)) check.instr(packed.sources[row]!, blockId);
    });
  });
  return check.errors;
}

/** Whether an instruction is legal without a resolver, which can only allow more. */
const legalAloneFor = (backend: IrBackendKind) =>
  askedByPart((instr) => {
    const check = new LegalityCheck("", backend, undefined);
    check.instr(instr, 0);
    return check.errors.length === 0;
  });

const LEGAL_ALONE: { readonly [backend in IrBackendKind]: ReturnType<typeof legalAloneFor> } = {
  wasmgc: legalAloneFor("wasmgc"),
  linear: legalAloneFor("linear"),
};

class LegalityCheck {
  readonly errors: IrBackendLegalityError[] = [];
  readonly #checkedClassShapes = new Set<IrClassShape>();

  constructor(
    readonly func: string,
    readonly backend: IrBackendKind,
    readonly resolver: IrBackendFnctorResolver | undefined,
  ) {}

  readonly type = (type: IrType, block: number | undefined, where: string): void => {
    const { backend } = this;
    const fnctorResolved =
      type.kind === "fnctor" &&
      backend === "wasmgc" &&
      this.resolver?.resolveFnctor?.(type.shape)?.supportsFieldGet === true;
    const msg = backendTypeError(backend, type, fnctorResolved);
    if (msg) this.errors.push({ message: `${where}: ${msg}`, func: this.func, block });
    checkNestedTypeShapes(type, block, where, this.type, this.#checkedClassShapes);
  };

  /** Checks `instr` itself, without the instructions in its buffers. */
  instr(instr: IrInstr, block: number): void {
    if (instr.resultType) this.type(instr.resultType, block, `${instr.kind} result`);
    for (const reason of [this.#fnctorError(instr), backendInstrError(this.backend, instr)]) {
      if (reason === null) continue;
      const message = `block ${block} instr ${instr.kind}: ${reason}`;
      this.errors.push({ message, func: this.func, block, instr: instr.kind });
    }
    checkInstrEmbeddedTypes(instr, block, this.type);
  }

  /**
   * A nominal fnctor type may cross this boundary only for WasmGC after a concrete resolver has supplied the
   * constructor/layout handle. Other backends and resolver-free callers remain fail-closed.
   */
  #fnctorError(instr: IrInstr): string | null {
    if (instr.kind !== "fnctor.new" && instr.kind !== "fnctor.get") return null;
    if (this.backend !== "wasmgc") return "nominal fnctor instruction is only legal for the WasmGC ABI";
    const lowering = this.resolver?.resolveFnctor?.(instr.shape);
    const supported = instr.kind === "fnctor.new" ? lowering?.supportsConstruction : lowering?.supportsFieldGet;
    return supported ? null : "nominal fnctor instruction requires an explicit validated resolver";
  }
}

function backendTypeError(backend: IrBackendKind, type: IrType, fnctorResolved = false): string | null {
  // This backend-only checker cannot confer target/program support ownership.
  // The complete program admission separately requires standalone support.
  if (type.kind === "support-ref")
    return backend === "wasmgc" ? null : `${backend} backend does not support support-ref types`;
  if (type.kind === "fnctor" && !fnctorResolved) {
    return `${backend} backend does not support nominal fnctor types until an explicit ABI resolver is installed`;
  }
  if (backend === "wasmgc") return null;
  if (type.kind === "string") return null;
  if (type.kind === "vec") {
    const element = asVal(type.elementType);
    return element?.kind === "f64"
      ? null
      : `${backend} backend does not support vec element IR type '${type.elementType.kind}'`;
  }
  if (type.kind === "object") return linearAggregateTypeError(type);
  if (type.kind === "boxed") {
    const inner = asVal(type.inner);
    return inner && (inner.kind === "i32" || inner.kind === "f64")
      ? null
      : `${backend} backend does not support boxed IR type '${type.inner.kind}'`;
  }
  const v = asVal(type);
  if (!v) return `${backend} backend does not support IR type '${type.kind}'`;
  return linearValTypeError(v);
}

function linearAggregateTypeError(type: Extract<IrType, { kind: "object" }>): string | null {
  for (const field of type.shape.fields) {
    if (field.type.kind === "val") {
      if (field.type.val.kind !== "i32" && field.type.val.kind !== "f64") {
        return `linear backend does not support aggregate field ValType '${field.type.val.kind}'`;
      }
      continue;
    }
    if (field.type.kind === "object") {
      const nested = linearAggregateTypeError(field.type);
      if (nested) return nested;
      continue;
    }
    if (field.type.kind === "string") continue;
    if (field.type.kind === "boxed") {
      const inner = asVal(field.type.inner);
      if (inner && (inner.kind === "i32" || inner.kind === "f64")) continue;
    }
    return `linear backend does not support aggregate field IR type '${field.type.kind}'`;
  }
  return null;
}

function checkValType(
  backend: IrBackendKind,
  type: ValType,
  errors: IrBackendLegalityError[],
  func: string,
  block: number | undefined,
  where: string,
): void {
  const msg = backend === "linear" ? linearValTypeError(type) : null;
  if (msg) errors.push({ message: `${where}: ${msg}`, func, block });
}

function linearValTypeError(v: ValType): string | null {
  switch (v.kind) {
    case "i32":
    case "i64":
    case "f32":
    case "f64":
      return null;
    default:
      return `linear backend does not support ValType '${v.kind}'`;
  }
}

function checkNestedTypeShapes(
  type: IrType,
  block: number | undefined,
  where: string,
  checkType: (type: IrType, block: number | undefined, where: string) => void,
  checkedClassShapes: Set<IrClassShape>,
): void {
  switch (type.kind) {
    case "object":
      for (const field of type.shape.fields) checkType(field.type, block, `${where}.${field.name}`);
      return;
    case "closure":
    case "callable":
      for (let i = 0; i < type.signature.params.length; i++)
        checkType(type.signature.params[i]!, block, `${where}.param${i}`);
      if (type.signature.returnType) checkType(type.signature.returnType, block, `${where}.return`);
      return;
    case "class":
      if (checkedClassShapes.has(type.shape)) return;
      checkedClassShapes.add(type.shape);
      for (const field of type.shape.fields) checkType(field.type, block, `${where}.${field.name}`);
      for (const method of type.shape.methods) {
        for (let i = 0; i < method.params.length; i++)
          checkType(method.params[i]!, block, `${where}.${method.name}.param${i}`);
        if (method.returnType) checkType(method.returnType, block, `${where}.${method.name}.return`);
      }
      return;
    default:
      return;
  }
}

function checkInstrEmbeddedTypes(
  instr: IrInstr,
  block: number,
  checkType: (type: IrType, block: number | undefined, where: string) => void,
): void {
  switch (instr.kind) {
    case "const":
      if (instr.value.kind === "null") checkType(instr.value.ty, block, "const null type");
      return;
    case "box":
      checkType(instr.toType, block, "box target");
      return;
    case "object.new":
      checkType({ kind: "object", shape: instr.shape }, block, "object.new shape");
      return;
    case "closure.new":
      for (let i = 0; i < instr.captureFieldTypes.length; i++) {
        checkType(instr.captureFieldTypes[i]!, block, `closure.new capture ${i}`);
      }
      return;
    case "class.new":
      checkType({ kind: "class", shape: instr.shape }, block, "class.new shape");
      return;
    case "forof.vec":
      checkType(instr.elementType, block, "forof.vec element");
      return;
    case "vec.new_fixed":
      checkType(instr.elementType, block, "vec.new_fixed element");
      return;
    case "fnctor.new":
      checkType({ kind: "fnctor", shape: instr.shape }, block, "fnctor.new shape");
      return;
    case "fnctor.get":
      checkType({ kind: "fnctor", shape: instr.shape }, block, "fnctor.get shape");
      return;
    default:
      return;
  }
}
