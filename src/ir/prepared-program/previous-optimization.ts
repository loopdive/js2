// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Remember one optimization of a closed command in a watch process or CLI store. Only the
// immutable IR and allocation records belong here. The runtime manifest, physical
// reservations, literal interning and emission must all see the new text.

import { observingBound, type Bound } from "../analysis/observed-bound.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { watchSession } from "../../shared/contracts/watch-session.js";
import { classifyLiteral } from "../analysis/encoding.js";
import { mapArray, mapNestedBuffers, type IrInstr, type IrFunction, type IrInstrStringConst } from "../core/nodes.js";
import { IR_CLASS_SHAPE_CELL } from "../core/types.js";
import { invocation, readOptimization, type SavedOptimization } from "./optimization-store.js";
import type { PreparedIrProgramProducerInput } from "../program/prepared-contracts.js";
import { optimizePreparedIrProgramIr } from "./program-middleend-ir.js";
import { sameInput } from "./same-input.js";
import { isolated, outputTexts, withText, type OutputText } from "./output-text.js";

type Outputs = Map<number, { index: number; text: OutputText }>;

interface Revision extends SavedOptimization {
  readonly texts: Outputs;
}

const previous = new WeakMap<object, Revision>();

// Derive the index again from the saved input. Only the producer decides which
// instructions can be rebound. The disk format needs no map or instruction index.
function reopen(saved: ReturnType<typeof readOptimization>): Revision | undefined {
  if (!saved?.input) return;
  const texts = outputs(saved.input.ir.functions, !!saved.bound);
  return texts && { ...saved, texts };
}

function outputs(functions: readonly IrFunction[], hasBound: boolean) {
  // Many tiny module initializers can be cheaper than one large body.
  let left = 32_768 - functions.length;
  const texts: Outputs = new Map();
  for (const [index, fn] of functions.entries()) {
    left -= fn.valueCount;
    if (left < 0 || fn.asyncPlan) return;
    for (const text of outputTexts(fn)) {
      // console.log appends this separator even for a purely numeric command.
      // It cannot justify remembering an entire optimization on its own.
      if (text.literal.value === "\n") continue;
      const id = text.literal.alloc!;
      if (texts.has(id) || texts.size >= 256) return;
      texts.set(id, { index, text });
    }
  }
  return texts.size || hasBound ? texts : undefined;
}

// Folding a terminal newline keeps the allocation of the concatenation. Follow
// the exact conversion and operands so an unrelated equal string cannot match.
function foldedLine(fn: IrFunction, { position, literal }: OutputText) {
  const body = fn.blocks[0]!.instrs;
  const box = body[position + 1],
    string = body[position + 2],
    newline = body[position + 3],
    join = body[position + 4];
  if (
    box?.kind === "coerce.to_externref" &&
    box.value === literal.result &&
    string?.kind === "intrinsic" &&
    string.id === "js.value.as_string" &&
    string.args[0] === box.result &&
    newline?.kind === "string.const" &&
    newline.value === "\n" &&
    join?.kind === "string.concat" &&
    join.lhs === string.result &&
    join.rhs === newline.result &&
    join.concatMode === "immutable"
  )
    return join.alloc;
}

function reuse(last: Revision, texts: Outputs, input: PreparedIrProgramProducerInput, question: unknown) {
  if (last.texts.size !== texts.size) return;
  const before = input.ir.functions.slice();
  const functions = last.result.ir.functions.slice();
  const inputs = new Set<IrInstrStringConst>();
  const outputs = new Set<IrInstrStringConst>();
  const words = new Set<string>();
  for (const [id, { index, text }] of texts) {
    const old = last.texts.get(id);
    if (!old || old.index !== index || old.text.position !== text.position) return;
    const from = old.text.literal.value;
    const to = text.literal.value;
    if (from === to) continue;
    if (from.length !== to.length || classifyLiteral(from) !== classifyLiteral(to) || words.has(from) || words.has(to))
      return;
    words.add(from);
    words.add(to);
    const original = before[index]!;
    const i = functions.findIndex((fn) => fn.unitId === original.unitId);
    if (i < 0) return;
    const fn = functions[i]!;
    const literals = outputTexts(fn);
    let output = literals.find((text) => text.literal.alloc === id);
    let replacement = to;
    if (!output) {
      const joined = foldedLine(original, text);
      if (joined === undefined || words.has(from + "\n") || words.has(to + "\n")) return;
      output = literals.find((text) => text.literal.alloc === joined);
      if (!output || output.literal.value !== from + "\n") return;
      replacement = to + "\n";
      words.add(from + "\n");
      words.add(replacement);
    } else if (output.literal.value !== from) return;
    inputs.add(text.literal);
    outputs.add(output.literal);
    // Compare the entire input under the old spellings. Only the private output list
    // receives the new ones. Neither list is published when any comparison fails.
    before[index] = withText(original, text, from);
    functions[i] = withText(fn, output, replacement);
  }
  if (
    !words.size ||
    !sameInput(last.input, { question, ir: { ...input.ir, functions: before } }) ||
    !isolated(input.ir.functions, inputs, words) ||
    !isolated(last.result.ir.functions, outputs, words)
  )
    return;
  return { ...last.result, ir: { ...last.result.ir, functions } };
}

// The store preserves sharing with the input through inlining. A frozen
// constant can occur in more than one body. Replace only that object.
function replaceBound(functions: readonly IrFunction[], from: Bound, to: Bound) {
  function replace(body: readonly IrInstr[]): readonly IrInstr[] {
    return mapArray(body, (instr) =>
      instr.kind === "const" && instr.value === from ? { ...instr, value: to } : mapNestedBuffers(instr, replace),
    );
  }
  return mapArray(functions, (fn) => {
    const blocks = mapArray(fn.blocks, (block) => {
      const instrs = replace(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return blocks === fn.blocks ? fn : { ...fn, blocks };
  });
}

function reuseBound(last: Revision, current: Bound, input: PreparedIrProgramProducerInput, question: unknown) {
  if (!last.bound || last.bound.excluded.includes(current.value)) return;
  const { literal } = last.bound;
  const before = replaceBound(input.ir.functions, current, literal);
  if (before === input.ir.functions || !sameInput(last.input, { question, ir: { ...input.ir, functions: before } }))
    return;
  const functions = replaceBound(last.result.ir.functions, literal, current);
  return { ...last.result, ir: { ...last.result.ir, functions } };
}

/** Only the owner of the draft may retire its inputs. Calls with a profile, an
 * observable intermediate step or multiple projections need the full transaction. */
export function optimizeDraft(ownsDraft: boolean, ...args: Parameters<typeof optimizePreparedIrProgramIr>) {
  const [input, allocations, controls, counters, policies, heat, adopt, observe] = args;
  const watch = watchSession();
  const disk = !watch && !preparedValidationEnabled() ? invocation : undefined;
  const run = () => ({ optimized: optimizePreparedIrProgramIr(...args), allocations });
  if (
    !ownsDraft ||
    (!watch && !disk) ||
    !adopt ||
    heat ||
    observe ||
    policies?.length !== 1 ||
    controls.verifyIntermediateAllocations ||
    controls.verifyDominanceNaive ||
    controls.checkProofs ||
    controls.threads ||
    input.wholeRuntime ||
    allocations.size > 32768 ||
    input.policy.target !== "standalone" ||
    input.policy.backend !== "linear"
  )
    return run();
  const bound = disk?.bound;
  const texts = outputs(input.ir.functions, !!bound);
  if (!texts) return run();
  const { ir, abi, ...facts } = input;
  const question = { ...facts, abi: abi.entries?.(), controls, sites: allocations.snapshot() };
  const last = disk ? reopen(readOptimization(disk, IR_CLASS_SHAPE_CELL)) : previous.get(watch!);
  const optimized = last && (bound ? reuseBound(last, bound, input, question) : reuse(last, texts, input, question));
  if (optimized) {
    disk?.preparePasses?.();
    adopt(optimized.ir.functions);
    counters.functions += last.counted.functions;
    counters.merged += last.counted.merged;
    counters.poisoned += last.counted.poisoned;
    return { optimized, allocations: allocations.afterPass(last.allocations) };
  }
  const key = { question, ir: { ...ir } };
  const start = { ...counters };
  const observed = observingBound(bound, () => optimizePreparedIrProgramIr(...args));
  const result = observed.result;
  if (observed.bound || disk?.source?.site) disk?.preparePasses?.();
  if (!texts.size && !observed.bound) return { optimized: result, allocations };
  const counted = {
    functions: counters.functions - start.functions,
    merged: counters.merged - start.merged,
    poisoned: counters.poisoned - start.poisoned,
  };
  const revision = {
    input: key,
    result,
    allocations: allocations.snapshot(),
    counted,
    ...(observed.bound ? { bound: observed.bound } : {}),
  };
  if (watch) previous.set(watch, { ...revision, texts });
  else if (disk) disk.pending = () => disk.store.write(IR_CLASS_SHAPE_CELL, { ...revision, source: disk.source });
  return { optimized: result, allocations };
}
