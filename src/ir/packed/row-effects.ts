// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { addEffects, ownEffectsOf, type IrEffects } from "../analysis/effects.js";
import { NONE, type PackedFunction } from "./packed-function.js";

/**
 * (#9958) What an instruction does, those inside of it included, as `effectsOf` tells it for objects. The caller's `cache`
 * remembers the answers by row; who changes what is inside of an instruction takes it out.
 */
export function effectsIn(packed: PackedFunction, instr: number, cache: Map<number, IrEffects>): IrEffects {
  const known = cache.get(instr);
  if (known) return known;
  const effects = ownEffectsOf(packed.sources[instr]!);
  const start = packed.buffers[instr]!;
  const end = start + packed.bufferCount[instr]!;
  for (let buffer = start; buffer < end; buffer++)
    for (let inner = packed.firsts[buffer]!; inner !== NONE; inner = packed.next[inner]!)
      addEffects(effects, effectsIn(packed, inner, cache));
  cache.set(instr, effects);
  return effects;
}
