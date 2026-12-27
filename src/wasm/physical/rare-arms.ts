// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9407) The WasmGC form of a block that ends in an `if` with a rare arm.
 *
 * V8 places a rare arm behind the function and keeps its register traffic out of the frequent path, but only where it knows
 * which arm is rare. A hint in a custom section tells newer engines. Every V8 with GC takes a null as unlikely in
 * `br_on_non_null`, so the condition becomes a reference that is null where the rare arm runs:
 *
 *     block                      block
 *       condition                  block $frequent (result eqref)
 *       if                           condition; if ref.i31 0 else ref.null end; br_on_non_null $frequent
 *         frequent arm      =>       rare arm
 *       else                         br 1
 *         rare arm                 end; drop
 *       end                        frequent arm
 *     end                        end
 *
 * Each arm keeps a block around it, for the branches that end the arm.
 */
import { oneBlockDeeper } from "../model/branch-targets.js";
import type { BlockType } from "../model/instructions.js";
import type { Conditional, LoweredInstr } from "../model/neutral-instructions.js";

const REFERENCE: BlockType = { kind: "val", type: { kind: "eqref" } };
const PRESENT: LoweredInstr[] = [{ op: "i32.const", value: 0 }, { op: "ref.i31" }];
const ABSENT: LoweredInstr[] = [{ op: "ref.null.eq" }];

/** What a block holds instead of `condition` and an `if` that gives the block's result. */
export function rareArmApart(
  condition: readonly LoweredInstr[],
  { blockType, then, else: otherwise = [], rare }: Conditional<LoweredInstr>,
): LoweredInstr[] {
  const isElse = rare === "else";
  const [frequent, seldom] = isElse ? [then, otherwise] : [otherwise, then];
  const [whenTrue, whenFalse] = isElse ? [PRESENT, ABSENT] : [ABSENT, PRESENT];
  const reference: LoweredInstr = { op: "if", blockType: REFERENCE, then: whenTrue, else: whenFalse };
  const leave: LoweredInstr = { op: "br_on_non_null", depth: 0 };
  const block = (body: LoweredInstr[], type = blockType): LoweredInstr => ({ op: "block", blockType: type, body });
  const rarely = [block(oneBlockDeeper(seldom, 1)), { op: "br", depth: 1 } as const];
  const body = [...oneBlockDeeper(condition), reference, leave, ...rarely];
  return [block(body, REFERENCE), { op: "drop" }, ...(frequent.length === 0 ? [] : [block(frequent)])];
}
