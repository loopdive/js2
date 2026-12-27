// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2134) The check of a finished schedule. It goes by the pairs of rows and not by what the scheduler did, so that a
 * mistake there cannot hide itself: of two rows that conflict, the first must not run behind the second. If both run at
 * the same place, the tree of the second must consume the first.
 */
import type { PackedFunction } from "../packed/packed-function.js";
import { entryUseCount } from "../packed/regions.js";
import type { RowEffects } from "../packed/row-effects.js";
import { canRunInside, effectsArePure, effectsConflict } from "./effects.js";
import { NEVER, type EmissionSchedule } from "./emission-schedule.js";

/** Two rows of a schedule that run in the wrong order, by their indices in the block. */
export interface EmissionScheduleViolation {
  /** The one that was moved. */
  readonly defIndex: number;
  /** The conflicting one that it crossed. */
  readonly pastIndex: number;
  readonly reason: string;
}

export function verifyEmissionSchedule(
  packed: PackedFunction,
  effects: RowEffects,
  schedule: EmissionSchedule,
): EmissionScheduleViolation[] {
  const { rows, runsAt } = schedule;
  const violations: EmissionScheduleViolation[] = [];
  // What is pure conflicts with nothing, and what never runs neither.
  const effectful: number[] = [];
  rows.forEach((row, index) => {
    if (runsAt[index] !== NEVER && !effectsArePure(effects.of(row))) effectful.push(index);
  });
  if (effectful.length < 2) return violations;

  // (#8962) The earliest place from each of them on: past the last one that runs no later than `first`, every pair
  // keeps its order.
  const earliest = effectful.map((index) => runsAt[index]!);
  for (let at = earliest.length - 2; at >= 0; at--) earliest[at] = Math.min(earliest[at]!, earliest[at + 1]!);

  const nameOf = (index: number): string => `${packed.sources[rows[index]!]!.kind}@${index}`;
  effectful.forEach((first, position) => {
    const at = runsAt[first]!;
    const own = effects.of(rows[first]!);
    for (let later = position + 1; later < effectful.length && earliest[later]! <= at; later++) {
      const second = effectful[later]!;
      const secondAt = runsAt[second]!;
      if (at < secondAt || !effectsConflict(own, effects.of(rows[second]!))) continue;
      if (at !== secondAt) {
        const reason = `deferred ${nameOf(first)} (emits at ${at}) crosses conflicting ${nameOf(second)} (emits at ${secondAt})`;
        violations.push({ defIndex: first, pastIndex: second, reason });
      } else if (!treeConsumes(packed, schedule, second, first) || !canRunInside(own, packed.sources[rows[second]!]!)) {
        const reason = `conflicting ${nameOf(first)} and ${nameOf(second)} emitted in the same tree (idx ${at}) out of program order`;
        violations.push({ defIndex: first, pastIndex: second, reason });
      }
    }
  });
  return violations;
}

/** Whether the tree that the row at `consumer` runs with consumes the value of the row at `operand`. */
function treeConsumes(
  packed: PackedFunction,
  { rows, runsAt }: EmissionSchedule,
  consumer: number,
  operand: number,
): boolean {
  // Between the two, since nothing in front of `operand` can read it.
  const definedAt = new Map<number, number>();
  for (let index = operand; index < consumer; index++) definedAt.set(packed.result[rows[index]!]!, index);
  const seen = new Set<number>();
  const open = [consumer];
  while (open.length > 0) {
    const index = open.pop()!;
    if (index === operand) return true;
    if (seen.has(index)) continue;
    seen.add(index);
    const row = rows[index]!;
    const start = packed.uses[row]!;
    const end = start + entryUseCount(packed, row);
    for (let use = start; use < end; use++) {
      const definition = definedAt.get(packed.operands[use]!);
      if (definition !== undefined && runsAt[definition] !== definition && runsAt[definition] !== NEVER)
        open.push(definition);
    }
  }
  return false;
}
