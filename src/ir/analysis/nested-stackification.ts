// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  canRunInside,
  effectsArePure,
  effectsConflict,
  effectsOf,
  isSideEffecting,
  type IrEffects,
} from "./effects.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";

interface LexicalPoint {
  readonly region: number;
  readonly index: number;
}

interface LexicalUsePoint extends LexicalPoint {
  readonly consumer?: IrInstr;
}

export interface NestedStackificationInput {
  readonly crossBlock: Set<IrValueId>;
  readonly needsLocal: Set<IrValueId>;
  readonly anchorEager: ReadonlySet<IrValueId>;
  readonly totalUses: ReadonlyMap<IrValueId, number>;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  readonly definitionPoints: ReadonlyMap<IrValueId, LexicalPoint>;
  readonly usePoints: ReadonlyMap<IrValueId, readonly LexicalUsePoint[]>;
  readonly instructionsByRegion: ReadonlyMap<number, readonly IrInstr[]>;
  readonly effects: Map<IrInstr, IrEffects>;
}

type TreeInput = Pick<NestedStackificationInput, "crossBlock" | "needsLocal" | "anchorEager" | "definitions">;

export interface NestedPlacementInput {
  readonly crossBlock: Set<IrValueId>;
  readonly needsLocal: Set<IrValueId>;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  /** The lexical region of each definition: a block's id, or a negative id for a nested buffer. */
  readonly defRegions: ReadonlyMap<IrValueId, number>;
  readonly useRegions: ReadonlyMap<IrValueId, ReadonlySet<number>>;
  readonly useCounts: ReadonlyMap<IrValueId, number>;
  readonly effects: Map<IrInstr, IrEffects>;
}

/**
 * Where a value defined in a nested buffer is emitted. The synthetic `-1` use accounting materializes every value a
 * buffer reads, and so every buffer-internal temporary too; a pure one defined and used once in the same buffer stays
 * a Wasm stack tree, since moving a pure node to its sole consumer reorders nothing. A non-pure one used at the top
 * level of its block (a binding a `try` body initializes, read after the `try`) is materialized where it is defined:
 * the block's emission schedule orders only its top-level instructions, so emitting the value's tree at that use
 * would move its reads and effects out of the buffer, past the writes that follow them there.
 */
export function placeNestedValues(input: NestedPlacementInput): void {
  const { crossBlock, needsLocal, definitions, defRegions, useRegions, useCounts, effects } = input;
  for (const [value, defRegion] of defRegions) {
    const regions = useRegions.get(value);
    if (defRegion >= 0 || !regions) continue;
    if (effectsArePure(effectsOf(definitions.get(value)!, effects))) {
      if (regions.size !== 1 || !regions.has(defRegion) || useCounts.get(value) !== 1) continue;
      crossBlock.delete(value);
      needsLocal.delete(value);
    } else if ([...regions].some((region) => region >= 0)) {
      crossBlock.add(value);
      needsLocal.add(value);
    }
  }
}

/** Keep eligible single-use values in nested buffers on the Wasm stack. */
export function stackifyMovableNestedValues(input: NestedStackificationInput): void {
  const {
    crossBlock,
    needsLocal,
    anchorEager,
    totalUses,
    definitions,
    definitionPoints,
    usePoints,
    instructionsByRegion,
    effects,
  } = input;
  for (const value of [...crossBlock]) {
    const defPoint = definitionPoints.get(value);
    const uses = usePoints.get(value);
    const def = definitions.get(value);
    const usePoint = uses?.length === 1 ? uses[0] : undefined;
    const consumer = usePoint?.consumer;
    if (
      !defPoint ||
      defPoint.region >= 0 ||
      !def ||
      effectsArePure(effectsOf(def, effects)) ||
      !usePoint ||
      usePoint.region !== defPoint.region ||
      usePoint.index <= defPoint.index ||
      !consumer
    ) {
      continue;
    }
    const regionInstrs = instructionsByRegion.get(defPoint.region);
    if (!regionInstrs) continue;
    let terminalConsumer = consumer;
    let terminalIndex = usePoint.index;
    const movableStringSlotRead = def.kind === "slot.read" && def.resultType?.kind === "string";
    const blocksMotion = (between: IrInstr): boolean => {
      const betweenEffects = effectsOf(between, effects);
      if (effectsArePure(betweenEffects)) return false;
      return (
        !movableStringSlotRead ||
        between.kind !== "slot.read" ||
        effectsConflict(effectsOf(def, effects), betweenEffects)
      );
    };
    let terminalAtRegionEnd = false;
    const isInPlace = (candidate: IrInstr): boolean =>
      candidate.result === null ||
      crossBlock.has(candidate.result) ||
      anchorEager.has(candidate.result) ||
      ((totalUses.get(candidate.result) ?? 0) === 0 && isSideEffecting(candidate, effects));
    while (!isInPlace(terminalConsumer)) {
      if (terminalConsumer.result === null || !effectsArePure(effectsOf(terminalConsumer, effects))) break;
      const nextUses = usePoints.get(terminalConsumer.result);
      const next = nextUses?.length === 1 ? nextUses[0] : undefined;
      if (
        !next ||
        next.region !== defPoint.region ||
        next.index <= terminalIndex ||
        regionInstrs.slice(terminalIndex + 1, next.index).some(blocksMotion)
      ) {
        break;
      }
      terminalIndex = next.index;
      if (!next.consumer) {
        terminalAtRegionEnd = movableStringSlotRead && next.index === regionInstrs.length;
        break;
      }
      terminalConsumer = next.consumer;
    }
    if (!terminalAtRegionEnd && !isInPlace(terminalConsumer)) continue;
    if (regionInstrs.slice(defPoint.index + 1, terminalIndex).some(blocksMotion)) continue;
    if (!canRunInside(effectsOf(def, effects), terminalConsumer)) continue;
    crossBlock.delete(value);
    needsLocal.delete(value);
  }
}

const MAX_TREE_DEPTH = 500;

/**
 * Stores a value where it is defined once the tree that its use would emit gets too deep: the emission recurses, and a
 * long row of `s = s + x` is one tree (#9053). That is between the value's operands and its use, so it reorders nothing.
 */
export function splitDeepTrees(
  { crossBlock, needsLocal, anchorEager, definitions }: TreeInput,
  usesOf: (instr: IrInstr) => readonly IrValueId[],
): void {
  const depths = new Map<IrValueId, number>();
  for (const [value, def] of definitions) {
    if (crossBlock.has(value) || anchorEager.has(value)) continue;
    const depth = 1 + usesOf(def).reduce((deepest, use) => Math.max(deepest, depths.get(use) ?? 0), 0);
    if (depth < MAX_TREE_DEPTH) {
      depths.set(value, depth);
      continue;
    }
    crossBlock.add(value);
    needsLocal.add(value);
  }
}
