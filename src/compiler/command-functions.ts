// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A command keeps its start for the host. Find what can run without executing it, after the last
// whole-program rewrite and before the linear backend plans its memory and function table.

import { walkInstructionDag } from "../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
import { isScalar, numericSignature } from "../wasm/physical/numeric-signatures.js";
import { indexPhysicalTypes, physicalFunctionSignatures } from "../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import type { NeutralProgram } from "./library-bodies.js";

type Call = Extract<NeutralInstr, { op: "call" }>;

/** Keep every runtime entry: host adapters can still name one of them when the command is made. */
function callsIn(program: NeutralProgram) {
  const live = new Set<number>();
  const pinned = new Set<number>();
  const position = (handle: number) => physicalFunctionIndex(program, handle);
  const pin = (index: number) => {
    live.add(index);
    pinned.add(index);
  };
  const keep = (handle: number) => pin(position(handle));
  const visit = (op: NeutralInstr) => {
    if (op.op === "call") {
      const index = position(op.funcIdx);
      // A second direct use, or a call to a root, must keep its own body.
      if (live.has(index)) pinned.add(index);
      live.add(index);
    } else if (op.op === "return_call") keep(op.funcIdx);
    else if (op.op === "function.value") keep(op.function);
    else if (op.op === "record.new") {
      if (op.sourceClosure) keep(op.sourceClosure.target);
      if (op.factory) {
        keep(op.factory.initialize);
        keep(op.factory.createWithPrototype);
      }
    }
  };
  for (const [index, fn] of program.functions.entries())
    if (!fn.ofProgram || fn.exported || fn.runsLoopPasses) pin(index);
  if (program.startFuncIdx !== undefined) keep(program.startFuncIdx);
  if (program.stackOverflow !== undefined) keep(program.stackOverflow);
  for (const { desc } of program.exports) if (desc.kind === "func") keep(desc.index);
  for (const { funcIndices } of program.elements) funcIndices.forEach(keep);
  program.declaredFuncRefs.forEach(keep);
  for (const { init } of program.globals) walkInstructionDag(init, visit);
  // Set iteration includes every newly discovered callee. Each function is walked once.
  for (const index of live) walkInstructionDag(program.functions[index]!.body, visit);
  return { live, pinned, position };
}

interface Part {
  readonly next?: Call;
  readonly operations: readonly NeutralInstr[];
}

/**
 * The caller already put the arguments on the stack, in order. The parameter reads at the head
 * of this body reproduce exactly that stack, and a final return leaves the result on it. Between
 * them allow a direct call followed by scalar arithmetic. No local or control label needs moving.
 */
function part(body: readonly NeutralInstr[], arity: number): Part | undefined {
  if (body.at(-1)?.op !== "return") return undefined;
  for (let i = 0; i < arity; i++) {
    const read = body[i];
    if (read?.op !== "local.get" || read.index !== i) return undefined;
  }
  const first = body[arity];
  const next = first?.op === "call" ? first : undefined;
  const start = arity + (next ? 1 : 0);
  for (let i = start; i < body.length - 1; i++) {
    const { op } = body[i]!;
    if (op !== "i32.const" && op !== "i64.const" && op !== "f32.const" && op !== "f64.const" && !numericSignature(op))
      return undefined;
  }
  return { next, operations: body.slice(start, -1) };
}

/** Bound the expression depth presented to a later optimizer. Leave longer chains to it intact. */
const MAX_OPERATIONS = 4096;

/**
 * Combine a chain of private single-use arithmetic bodies once, from the inside out. Otherwise
 * wasm-opt can repeatedly optimize a growing copy. Only replace top-level calls, never a shared
 * nested instruction list. Unused bodies keep their signatures and indices.
 */
export function simplifyCommandFunctions(program: NeutralProgram): NeutralProgram {
  if (program.imports.length || program.functions.some((fn) => fn.code)) return program;
  const { live, pinned, position } = callsIn(program);
  const signature = physicalFunctionSignatures(indexPhysicalTypes(program.types).entries, "invalid command signature");
  const parts = new Map<number, Part>();
  for (const index of live) {
    const fn = program.functions[index]!;
    if (pinned.has(index) || fn.locals.length) continue;
    const { params, results } = signature(fn.typeIdx);
    if (!params.every(isScalar) || !results.every(isScalar)) continue;
    const piece = part(fn.body, params.length);
    if (piece) parts.set(index, piece);
  }
  if (!parts.size && live.size === program.functions.length) return program;
  const functions = [...program.functions];
  const drop = (index: number) => {
    functions[index] = { ...functions[index]!, locals: [], body: [{ op: "unreachable" }] };
  };
  const chainOf = (call: Call): NeutralInstr[] | undefined => {
    const chain: number[] = [];
    let size = 0;
    // A cycle would have a second incoming call at its entry, which pins that entry.
    for (let next: Call | undefined = call; next; ) {
      const index = position(next.funcIdx);
      const piece = parts.get(index);
      if (!piece) return undefined;
      size += piece.operations.length;
      if (size > MAX_OPERATIONS) return undefined;
      chain.push(index);
      next = piece.next;
    }
    const result: NeutralInstr[] = [];
    for (const index of chain.reverse()) {
      result.push(...parts.get(index)!.operations);
      drop(index);
    }
    return result;
  };
  for (const [index, fn] of program.functions.entries()) {
    if (!live.has(index)) drop(index);
    else if (parts.size && !parts.has(index)) {
      let body: NeutralInstr[] | undefined;
      for (const [at, op] of fn.body.entries()) {
        const replacement = op.op === "call" && chainOf(op);
        if (replacement) (body ??= fn.body.slice(0, at)).push(...replacement);
        else body?.push(op);
      }
      if (body) functions[index] = { ...fn, body };
    }
  }
  return { ...program, functions };
}
