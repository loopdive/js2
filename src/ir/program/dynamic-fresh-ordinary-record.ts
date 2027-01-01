// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../shared/contracts/ordinary-record-layout.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrDefinitions as Definitions } from "../analysis/value-ranges.js";
import { effectsArePure, effectsOf } from "../analysis/effects.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { literalEdits } from "./literal-edits.js";
import { constantKeyOf } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { statementIf } from "./dynamic-value-types.js";
import { freshOrdinaryRecordSlots } from "./fresh-ordinary-record-plan.js";

type Write = Extract<IrInstr, { kind: "dyn.member_set" }>;

/** A literal value's existing definition, underneath its optional boxing. */
function literalValue(value: IrValueId, definitions: Definitions): IrValueId | undefined {
  const boxed = definitions.get(value);
  const raw = boxed?.kind === "box" ? boxed.value : value;
  const def = definitions.get(raw);
  if (def?.kind === "string.const") return raw;
  if (def?.kind === "const" && ["f64", "bool", "null"].includes(def.value.kind)) return raw;
  if (def?.kind === "unary" && def.op === "f64.neg") {
    const operand = definitions.get(def.rand);
    if (operand?.kind === "const" && operand.value.kind === "f64") return raw;
  }
  return undefined;
}

function sameReceiver(first: Write, later: Write, definitions: Definitions): boolean {
  if (first.recv === later.recv) return true;
  const left = definitions.get(first.recv);
  const right = definitions.get(later.recv);
  return left?.kind === "dyn.current_this" && right?.kind === "dyn.current_this" && left.strict === right.strict;
}

interface WriteGroup {
  readonly initializer: FreshRecordInitializer;
  readonly end: number;
  readonly writes: readonly Write[];
  readonly prelude: readonly IrInstr[];
  readonly slots: number;
}

/** The miss runs the original setters after this prelude. Never move a throw ahead of them.
 * Keep allocating calls in place so a later group cannot split an earlier fill. A fixed
 * vector is made from evaluated elements, without a call, and reused on either path. */
function canPrepare(instr: IrInstr, shared: boolean, definitions: Definitions): boolean {
  if (instr.kind === "string.const" || instr.kind === "const") return true;
  if (instr.kind === "box")
    return !shared || (instr.result !== null && literalValue(instr.result, definitions) !== undefined);
  if (shared) return false;
  const effects = effectsOf(instr);
  return effectsArePure(effects) && (!effects.creates || instr.kind === "vec.new_fixed");
}

function selectWriteGroup(
  buffer: readonly IrInstr[],
  start: number,
  first: Write,
  definitions: Definitions,
  initializer: FreshRecordInitializer,
): WriteGroup | undefined {
  const value = literalValue(first.value, definitions);
  const shared = initializer === SHARED_RECORD_INITIALIZER;
  const width = FRESH_RECORD_VALUES[initializer].length;
  if (shared && value === undefined) return undefined;
  const writes: Write[] = [];
  const prelude: IrInstr[] = [];
  const keys: string[] = [];
  // Allow a literal and box for each key and each value between the writes.
  const end = Math.min(buffer.length, start + 5 * width);
  for (let i = start; i < end; i++) {
    const instr = buffer[i]!;
    if (instr.kind === "dyn.member_set") {
      if (instr.result != null || !sameReceiver(first, instr, definitions)) return undefined;
      if (shared && literalValue(instr.value, definitions) !== value) return undefined;
      const key = constantKeyOf(definitions, instr.key);
      if (key === undefined) return undefined;
      keys.push(key);
      writes.push(instr);
      if (writes.length === width) {
        // Uniform literal chains remain the responsibility of the shared-value form.
        if (!shared && value !== undefined && writes.every((w) => literalValue(w.value, definitions) === value))
          return undefined;
        const slots = freshOrdinaryRecordSlots(keys, initializer);
        return slots === undefined ? undefined : { initializer, end: i + 1, writes, prelude, slots };
      }
    } else if (canPrepare(instr, shared, definitions)) prelude.push(instr);
    else return undefined;
  }
  return undefined;
}

/**
 * The guard can run once every pure operand is ready. On a miss, run the original ordered writes. `lowerRun` lowers a
 * run of instructions between groups, so a caller's own multi-instruction groups never straddle a record initializer.
 */
export function legalizeFreshOrdinaryRecordWrites(
  buffer: readonly IrInstr[],
  definitions: Definitions,
  fresh: () => IrValueId,
  lowerRun: (run: readonly IrInstr[]) => IrInstr[],
  foldEdits = false,
): IrInstr[] {
  // Parts, not one array spread into: a run can be longer than an argument list may be.
  const parts: IrInstr[][] = [];
  let runStart = 0;
  for (let i = 0; i < buffer.length; ) {
    const first = buffer[i]!;
    if (foldEdits && first.result !== null && calledIntrinsic(first) === "js.object.create-default") {
      const edited = literalEdits(buffer, i, first.result, definitions);
      if (edited) {
        parts.push(lowerRun(buffer.slice(runStart, i)), lowerRun(edited.run));
        i = runStart = edited.end;
        continue;
      }
    }
    const group =
      first.kind === "dyn.member_set"
        ? (selectWriteGroup(buffer, i, first, definitions, SHARED_RECORD_INITIALIZER) ??
          selectWriteGroup(buffer, i, first, definitions, DISTINCT_RECORD_INITIALIZER))
        : undefined;
    if (group === undefined || first.kind !== "dyn.member_set") {
      i++;
      continue;
    }
    if (forcesMiss()) {
      parts.push(...[buffer.slice(runStart, i), group.prelude, group.writes].map(lowerRun));
      i = runStart = group.end;
      continue;
    }
    const slots = fresh();
    const succeeded = fresh();
    parts.push(lowerRun(buffer.slice(runStart, i)), lowerRun(group.prelude), [
      {
        kind: "const",
        value: { kind: "i32", value: group.slots },
        result: slots,
        resultType: { kind: "val", val: { kind: "i32" } },
      },
      realmCall(
        group.initializer,
        [
          first.recv,
          ...group.writes.map((write) => write.key),
          ...(group.initializer === SHARED_RECORD_INITIALIZER
            ? [first.value]
            : group.writes.map((write) => write.value)),
          slots,
        ],
        succeeded,
      ),
      statementIf(succeeded, [], lowerRun(group.writes)),
    ]);
    i = runStart = group.end;
  }
  if (!parts.length) return lowerRun(buffer);
  parts.push(lowerRun(buffer.slice(runStart)));
  return parts.flat();
}
