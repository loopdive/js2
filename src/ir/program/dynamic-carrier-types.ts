// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 D1, Fa) The carrier form of the types a legalized function names. The dynamic value is the carrier (an
 * externref), and so is every dynamic parameter or result of a function value's signature: a closure created on the
 * Prepared path with the all-dynamic contract is called with, and returns, carrier values. The allocation registry
 * recorded each closure site with its logical signature when from-ast allocated it, so the legalized sites are
 * re-typed with it.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { forEachInstrDeep, mapNestedBuffers, type IrFunction, type IrInstr } from "../core/nodes.js";
import { containsDynamic, type IrClosureSignature, type IrType } from "../core/types.js";
import { Part } from "../packed/fixed-parts.js";
import { readingOf } from "../packed/reading.js";
import { CARRIER } from "./dynamic-value-chains.js";

/** A single straight-line block with a scalar signature, including unused parameters. */
export function singleScalarBlock(fn: IrFunction) {
  const block = fn.blocks[0];
  if (
    fn.closureSubtype ||
    fn.asyncPlan ||
    (fn.funcKind && fn.funcKind !== "regular") ||
    fn.slots?.length ||
    fn.blocks.length !== 1 ||
    !block ||
    block.blockArgs.length ||
    block.blockArgTypes.length ||
    !fn.resultTypes.every(scalar) ||
    !fn.params.every((param) => scalar(param.type))
  )
    return;
  return block;
}

// (#9375) Ordinary arithmetic, source bindings and direct calls have no dynamic carrier to lower.
// No instruction below holds a nested buffer, introduces a closure or cell, throws, or calls a helper
// that needs retargeting.
export function hasOnlyScalarOperations(fn: IrFunction): boolean {
  const block = singleScalarBlock(fn);
  if (block?.terminator.kind !== "return") return false;
  for (const instr of block.instrs) {
    if (instr.alloc !== undefined || (instr.resultType && !scalar(instr.resultType))) return false;
    switch (instr.kind) {
      case "binary":
      case "unary":
      case "select":
        break;
      case "const":
        if (instr.value.kind === "null" || instr.value.kind === "undefined") return false;
        break;
      case "global.get":
      case "global.set":
        if (instr.target.binding.kind !== "source") return false;
        break;
      case "call":
        if (instr.target.binding.kind !== "unit") return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

const scalar = (type: IrType): boolean =>
  type.kind === "val" &&
  (type.val.kind === "f64" || type.val.kind === "i32" || type.val.kind === "i64" || type.val.kind === "f32");

/** Whether the dynamic value is named beside the instructions of `fn`, or one of them has one of `flags`. */
function mentions(fn: IrFunction, flags: number): boolean {
  const around = { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: undefined })) };
  if (containsDynamic(around)) return true;
  return readingOf(fn).has(flags);
}

export const functionNamesDynamic = (fn: IrFunction): boolean => mentions(fn, Part.namesDynamic);

/** The JS dialect may appear in purely scalar bodies, for example when a direct call publishes its argument count. */
export const mentionsDynamicDialect = (fn: IrFunction): boolean =>
  mentions(fn, Part.namesDynamic | Part.isDynamicOperation);

export function carrierOf(type: IrType): IrType {
  if (type.kind === "dynamic") return CARRIER;
  // (#7354 L0c) A mutable capture's cell of the dynamic value holds the carrier.
  if (type.kind === "boxed") return containsDynamic(type) ? { kind: "boxed", inner: carrierOf(type.inner) } : type;
  if (type.kind !== "closure" && type.kind !== "callable") return type;
  return containsDynamic(type) ? { kind: type.kind, signature: carrierSignature(type.signature) } : type;
}

function carrierSignature(signature: IrClosureSignature): IrClosureSignature {
  return {
    ...signature,
    params: signature.params.map(carrierOf),
    returnType: signature.returnType && carrierOf(signature.returnType),
  };
}

/** `instr` with its result type, and a closure allocation's signature and captures, in carrier form. */
export function inCarrierForm(instr: IrInstr): IrInstr {
  const typed =
    instr.kind === "closure.new" && containsDynamic([instr.signature, instr.captureFieldTypes])
      ? {
          ...instr,
          signature: carrierSignature(instr.signature),
          captureFieldTypes: instr.captureFieldTypes.map(carrierOf),
        }
      : instr;
  const resultType = typed.resultType && carrierOf(typed.resultType);
  return resultType === typed.resultType ? typed : ({ ...typed, resultType } as IrInstr);
}

/** (#8128) Every instruction of `buffer`, at any depth, in carrier form. */
function deepCarrierForm(buffer: readonly IrInstr[]): readonly IrInstr[] {
  return buffer.map((instr) => mapNestedBuffers(inCarrierForm(instr), deepCarrierForm));
}

/** A lifted closure body's own subtype (its `__self`), in carrier form. */
function carrierClosureSubtype(fn: IrFunction): Pick<IrFunction, "closureSubtype"> {
  if (!fn.closureSubtype) return {};
  const { signature, captureFieldTypes } = fn.closureSubtype;
  return {
    closureSubtype: {
      ...fn.closureSubtype,
      signature: carrierSignature(signature),
      captureFieldTypes: captureFieldTypes.map(carrierOf),
    },
  };
}

/**
 * `fn` with every type it names in carrier form, the instructions of its blocks mapped by `instrs` (by default only
 * re-typed): (#8123) the types the generator producer sees once the legalization has run.
 */
export function inCarrierTypes(
  fn: IrFunction,
  instrs: (buffer: readonly IrInstr[]) => readonly IrInstr[] = deepCarrierForm,
): IrFunction {
  return {
    ...fn,
    params: fn.params.map((param) => ({ ...param, type: carrierOf(param.type) })),
    resultTypes: fn.resultTypes.map(carrierOf),
    blocks: fn.blocks.map((block) => ({
      ...block,
      blockArgTypes: block.blockArgTypes.map(carrierOf),
      instrs: instrs(block.instrs),
    })),
    ...carrierClosureSubtype(fn),
  };
}

/** Re-type the allocation sites of the legalized closures and (#7354 L0c) ref cells with their carrier form. */
export function legalizeDynamicAllocations(functions: readonly IrFunction[], allocations: AllocSiteRegistry): void {
  for (const fn of functions)
    for (const block of fn.blocks)
      for (const root of block.instrs)
        forEachInstrDeep(root, (instr) => {
          if (instr.kind === "closure.new" && instr.alloc !== undefined && instr.resultType?.kind === "closure")
            allocations.retypeToCarrierForm(instr.alloc, instr.resultType);
          if (instr.kind === "refcell.new" && instr.alloc !== undefined && instr.resultType?.kind === "boxed")
            allocations.retypeToCarrierForm(instr.alloc, instr.resultType);
        });
}
