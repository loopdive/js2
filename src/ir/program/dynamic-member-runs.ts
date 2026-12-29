// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10308) With a single use like [a, b, c][key], keep the evaluated elements
 * and make the array only if the read may need a receiver or its prototype. */
import { fixedMemberPairs, literalChoice, type KeyChoice, type AllocateReadSlot } from "./fixed-member-pairs.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { suspendsFunction } from "../core/node-questions.js";
import { lowerOwnDataGroups } from "./dynamic-own-data-groups.js";
import { legalizeFreshOrdinaryRecordWrites } from "./dynamic-fresh-ordinary-record.js";
import { loopReadPairs } from "./loop-read-pairs.js";
import { joinsTruthyKeys } from "./joined-keys.js";
import { indexedWord } from "./indexed-word.js";
import { guardedStringScan } from "./guarded-string-scans.js";
import { atPlaceOf } from "./expansion-places.js";
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { dynamicArrayLiteral } from "./dynamic-array-constructors.js";
import { numberOrNaN } from "./dynamic-index-operations.js";
import { dynamicMemberRead, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { ARRAY_LITERAL_HELPER, isRuntimeCall } from "./dynamic-realm-calls.js";
import { booleanOf, CARRIER, carried } from "./dynamic-value-types.js";

type Read = Extract<IrInstr, { kind: "dyn.member_get" }>;
type Lower = (run: readonly IrInstr[]) => IrInstr[];

/** A literal's arguments after its length are the (index, value) pairs of the present elements only.
 * A hole misses just like an out-of-range key. Limit the number of comparisons on a miss. */
function readFrom(
  b: MemberAccessBuilders,
  literal: IrInstrCall,
  read: Read,
  choices: Map<IrValueId, KeyChoice>,
): IrInstr[] {
  const index = b.fresh();
  const choice = literalChoice(b, literal, index);
  if (choice) choices.set(read.result!, choice);
  const element = (at: number, result: IrValueId): IrInstr[] => {
    if (at >= literal.args.length)
      return [...dynamicArrayLiteral(literal, b.definitions), ...dynamicMemberRead(b, read, result)];
    const matches = b.fresh();
    return [
      booleanOf("f64.eq", index, literal.args[at]!, matches),
      b.branch(
        matches,
        (r) => [carried(literal.args[at + 1]!, r)],
        (r) => element(at + 2, r),
        result,
        CARRIER,
      ),
    ];
  };
  return [...numberOrNaN(b, read, read.key, index), ...element(1, read.result!)];
}

function literalArrayReads(
  b: MemberAccessBuilders,
  choices: Map<IrValueId, KeyChoice>,
  uses: ReadonlyMap<IrValueId, number>,
  isCallee: (value: IrValueId) => boolean,
  lower: Lower,
): Lower {
  return (run) => {
    let parts: (readonly IrInstr[])[] | undefined;
    let start = 0;
    for (let i = 0; i < run.length; i++) {
      const literal = run[i]!;
      if (
        !isRuntimeCall(literal, ARRAY_LITERAL_HELPER) ||
        literal.args.length < 3 ||
        literal.args.length > 9 ||
        uses.get(literal.result!) !== 1
      )
        continue;
      // Look only nearby in the same list. A single textual use in a loop could read the same array many times.
      for (let j = i + 1; j < run.length && j <= i + 32; j++) {
        const read = run[j]!;
        if (read.kind !== "dyn.member_get" || read.recv !== literal.result) continue;
        if (read.result === null || isCallee(read.result) || !b.kindsOf(read.key).includes("number") || forcesMiss())
          break;
        parts ??= [];
        parts.push(
          lower(run.slice(start, i)),
          lower(run.slice(i + 1, j)),
          atPlaceOf(read, readFrom(b, literal, read, choices)),
        );
        start = j + 1;
        i = j;
        break;
      }
    }
    if (!parts) return lower(run);
    parts.push(lower(run.slice(start)));
    return parts.flat();
  };
}

/** Record initializers delimit runs. Within a run, isolate single-use literals before grouping adjacent ordinary accesses. */
export function memberBuffers(
  fn: IrFunction,
  b: MemberAccessBuilders & { readonly foldLiteralEdits: boolean },
  lower: (instr: IrInstr) => IrInstr[],
  group: boolean | undefined,
  {
    useCounts,
    isLoopIndex,
    readsLiteral,
    loopReads,
  }: {
    readonly useCounts: ReadonlyMap<IrValueId, number>;
    readonly isLoopIndex: (key: IrValueId) => boolean;
    readonly readsLiteral: boolean;
    readonly loopReads: ReadonlySet<IrValueId>;
  },
  isCallee: (value: IrValueId) => boolean,
  slot: AllocateReadSlot,
): Lower {
  const parameters = new Set(fn.params.filter((p) => p.type.kind === "dynamic").map((p) => p.value));
  const synchronous = !suspendsFunction(fn);
  const inLoops = synchronous && !b.guardsKeys && loopReads.size > 0;
  const expand = inLoops ? loopReadPairs(b, isLoopIndex, lower) : lower;
  const one = (instr: IrInstr): IrInstr[] => {
    const ordinary = expand(instr);
    if (!synchronous || instr.kind !== "for.loop") return ordinary;
    if (inLoops && ordinary.length === 1 && ordinary[0]?.kind === "for.loop") {
      const separator = joinsTruthyKeys(instr, b.definitions);
      if (separator !== undefined && !forcesMiss()) return [{ ...ordinary[0], joinsTruthyKeys: separator }];
    }
    return (
      indexedWord(fn, instr, b, ordinary) ?? guardedStringScan(instr, b, parameters, useCounts, ordinary) ?? ordinary
    );
  };
  const ordinary: Lower = (run) =>
    group ? lowerOwnDataGroups(run, b, one, useCounts, parameters, isLoopIndex, isCallee) : run.flatMap(one);
  const choices = new Map<IrValueId, KeyChoice>();
  const pairs =
    inLoops && b.objects.mayFixNestedData
      ? fixedMemberPairs(b, choices, loopReads, useCounts, isCallee, slot, ordinary)
      : ordinary;
  const lowerRun = readsLiteral && synchronous ? literalArrayReads(b, choices, useCounts, isCallee, pairs) : pairs;
  return (buffer) =>
    legalizeFreshOrdinaryRecordWrites(buffer, b.definitions, b.fresh, lowerRun, synchronous && b.foldLiteralEdits);
}
