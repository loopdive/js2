// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9835) A private version of a string builder for a caller that only reads the result's length. */
import { NATIVE_STRING_MAX_LENGTH, STRING_TOO_LONG } from "../../shared/contracts/longest-string.js";
import { rangeError } from "../program/dynamic-realm-calls.js";
import { CARRIER, STRING, booleanOf } from "../program/dynamic-value-types.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { stateSlotsOf } from "../analysis/effects.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import {
  calledIntrinsic,
  immutableConcat,
  intrinsicInput as intrinsic,
  isEmptyString,
  isPlainCarrier,
  suspendsFunction,
} from "../core/node-questions.js";
import {
  directUses,
  forEachNestedBuffer,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../nodes.js";
import type { IrUnitId } from "../identity.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { copiedBlocks, fitsValueBudget } from "./copy-function.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { F64, NewValues } from "./new-values.js";
import { joinedKeyText, privateKeyJoin, projectKeyJoin } from "./project-key-joins.js";
import { rewriteBlocks } from "./rewriting.js";

/** A nullable string would use the concat helper's spelling of undefined. Require actual text on every arm. */
function knownTexts(defs: IrDefinitions): Set<IrValueId> {
  const texts = new Set<IrValueId>();
  for (const [value, i] of defs) {
    // as_string is a checked projection of a primitive string. A known kind
    // (for example a for-in key) needs no explicit type test around it.
    if (
      i.kind === "string.const" ||
      calledIntrinsic(i) === IR_ASYNC_NUMBER_TO_STRING_FN ||
      intrinsic(i, "js.value.as_string") !== undefined ||
      (i.kind === "if" && texts.has(i.thenValue) && texts.has(i.elseValue))
    )
      texts.add(value);
  }
  return texts;
}

/** Start with a dominating empty string. No implicit state, read or conditional assignment may precede it. */
function startsEmpty(fn: IrFunction, slot: number, defs: IrDefinitions) {
  for (const root of fn.blocks[0]!.instrs) {
    if (root.kind === "slot.write" && root.slotIndex === slot) {
      const init = defs.get(root.value);
      if (init?.kind === "intrinsic" && !init.provider && init.id === "js.value.undefined") continue;
      return isEmptyString(init, defs);
    }
    let touches = false;
    forEachInstrDeep(root, (i) => {
      if ((i.kind === "slot.read" || i.kind === "slot.write") && i.slotIndex === slot) touches = true;
    });
    if (touches) return false;
  }
  return false;
}

/** Track every SSA use, including both values of a short-circuit expression. Any observation of content vetoes the copy. */
function projection(fn: IrFunction, slot: number, defs: IrDefinitions) {
  const texts = knownTexts(defs);
  const unused = new Set<IrValueId>();
  const counts = useCountsOf(fn);
  const lengths = new Set<IrValueId>();
  const aliases = new Map<IrValueId, IrValueId>();
  const joins = new Set<IrValueId>();
  let appends = 0;
  let started = false;
  let safe = true;
  const visit = (i: IrInstr) => {
    if (!safe) return;
    if (i.kind === "for.loop" && i.joinsTruthyKeys && privateKeyJoin(fn, i, slot)) joins.add(i.condValue);
    if (i.kind === "early.return" || i.kind === "raw.wasm" || stateSlotsOf(i).includes(slot)) {
      safe = false;
      return;
    }
    if (i.kind === "slot.read" && i.slotIndex === slot) {
      lengths.add(i.result!);
      return;
    }
    if (i.kind === "slot.write" && i.slotIndex === slot) {
      if (!started) {
        started = isEmptyString(defs.get(i.value), defs);
        return;
      }
      safe = lengths.has(i.value) || isEmptyString(defs.get(i.value), defs);
      return;
    }
    if (!directUses(i).some((v) => lengths.has(v))) return;
    const from = i.kind === "coerce.to_externref" ? i.value : intrinsic(i, "js.value.as_string");
    if (from !== undefined && i.alloc === undefined) {
      lengths.add(i.result!);
      aliases.set(i.result!, aliases.get(from) ?? from);
      return;
    }
    if (immutableConcat(i) && lengths.has(i.lhs) && !lengths.has(i.rhs) && texts.has(i.rhs)) {
      appends++;
      lengths.add(i.result!);
      return;
    }
    if (i.kind === "if" && !lengths.has(i.cond) && !counts[i.result!] && i.alloc === undefined) {
      unused.add(i.result!);
      return;
    }
    if (i.kind === "if" && lengths.has(i.thenValue) && lengths.has(i.elseValue) && !lengths.has(i.cond)) {
      lengths.add(i.result!);
      return;
    }
    safe = i.alloc === undefined && intrinsic(i, "js.value.to_boolean") !== undefined;
  };
  // Visit arm results before their join. A loop carrying an SSA value uses that value and is refused.
  const scan = (buffer: readonly IrInstr[]) => {
    for (const i of buffer) {
      forEachNestedBuffer(i, scan);
      visit(i);
    }
  };
  scan(fn.blocks[0]!.instrs);
  return safe && started && appends ? { lengths, aliases, unused, joins, counts } : undefined;
}

/** An append can throw before the next value is produced, even if nobody reads a character. */
function checkLength(size: IrValueId, fresh: NewValues, registry: AllocSiteRegistry, siteOf: IrInstr, out: IrInstr[]) {
  const limit = fresh.constantNumber(NATIVE_STRING_MAX_LENGTH, siteOf, out);
  const cond = fresh.next();
  const then = rangeError(
    {
      fresh: () => fresh.next(),
      carrier: CARRIER,
      text: (value, result, message) => ({
        kind: "string.const",
        value,
        result,
        message,
        resultType: STRING,
        alloc: registry.fresh("string", STRING),
      }),
    },
    STRING_TOO_LONG,
  );
  out.push(booleanOf("f64.lt", limit, size, cond), {
    kind: "if.stmt",
    cond,
    then,
    else: [],
    rare: "then",
    site: siteOf.site,
    result: null,
    resultType: null,
  });
}

/** Both plans require one return value. Each also checks for early exits while walking the body. */
export function soleResult(fn: IrFunction) {
  const term = fn.blocks[0]?.terminator;
  if (
    fn.blocks.length === 1 &&
    term?.kind === "return" &&
    term.values.length === 1 &&
    !fn.closureSubtype &&
    !fn.asyncRuntime &&
    !fn.properTail &&
    fn.realmOfParameter === undefined &&
    !suspendsFunction(fn) &&
    !hasCountedStringAppend(fn)
  )
    return term.values[0];
}

/** Plan before copying. A failed arm of a type dispatch must not leave new allocation sites or private functions. */
export function lengthVersion(
  fn: IrFunction,
  unitId: IrUnitId,
  registry: AllocSiteRegistry,
  returned: IrValueId,
  limit: number,
) {
  const builder = stringBuilder(fn, returned);
  if (!builder || !fitsValueBudget(fn, limit + builder.plan.aliases.size)) return;
  return () => emitLengthVersion(fn, unitId, registry, builder.plan, builder.slot);
}

export function projectKeyText(fn: IrFunction) {
  const returned = soleResult(fn);
  if (returned === undefined) return fn;
  const builder = stringBuilder(fn, returned);
  if (!builder?.plan.joins.size) return fn;
  return joinedKeyText(fn, builder.slot, builder.plan);
}

function stringBuilder(fn: IrFunction, returned: IrValueId) {
  const locals = fn.slots;
  if (!locals?.length) return;
  const defs = definitionsOf(fn);
  // A sealed text result may have a final cast of the same accumulator.
  const value = intrinsic(defs.get(returned), "js.value.as_string") ?? returned;
  const result = defs.get(value);
  if (result?.kind !== "slot.read") return;
  const slot = result.slotIndex;
  const local = locals.find((s) => s.index === slot);
  if (
    local?.type.kind !== "externref" ||
    local.typeRef ||
    locals.some((s) => s.stringBuilder) ||
    !isPlainCarrier(result.resultType) ||
    !startsEmpty(fn, slot, defs)
  )
    return;
  const plan = projection(fn, slot, defs);
  if (plan) return { slot, plan };
}

function emitLengthVersion(
  fn: IrFunction,
  unitId: IrUnitId,
  registry: AllocSiteRegistry,
  plan: NonNullable<ReturnType<typeof projection>>,
  slot: number,
): IrFunction {
  const { lengths, aliases, unused } = plan;
  const copy = {
    ...fn,
    unitId,
    name: fn.name + "$length",
    exported: false,
    blocks: copiedBlocks(fn, unitId, registry),
  };
  const fresh = new NewValues(fn.valueCount);
  const rewritten = rewriteBlocks(copy, (original, out) => {
    if (original.result !== null && aliases.has(original.result)) return;
    const i = renameDirectOperands(original, aliases);
    if (
      i.kind === "for.loop" &&
      i.joinsTruthyKeys?.length === 1 &&
      plan.joins.has(i.condValue) &&
      projectKeyJoin(plan.counts, i, slot, fresh, out)
    )
      return;
    if (i.kind === "if" && unused.has(i.result!)) {
      out.push({
        kind: "if.stmt",
        cond: i.cond,
        then: i.then,
        else: i.else,
        rare: i.rare,
        result: null,
        resultType: null,
        site: i.site,
      });
      return;
    }
    // The only non-projected writes are empty resets and the unobserved undefined initializer.
    if (i.kind === "slot.write" && i.slotIndex === slot && !lengths.has(i.value)) {
      out.push({ ...i, value: fresh.constantNumber(0, i, out) });
      return;
    }
    if (i.kind === "intrinsic" && i.id === "js.value.to_boolean" && lengths.has(i.args[0]!)) {
      out.push({
        kind: "binary",
        op: "f64.ne",
        lhs: i.args[0]!,
        rhs: fresh.constantNumber(0, i, out),
        result: i.result,
        resultType: i.resultType,
        site: i.site,
      });
      return;
    }
    if (i.result === null || !lengths.has(i.result)) {
      out.push(i);
      return;
    }
    if (i.kind === "string.concat") {
      retireAllocsIn(i, registry);
      const rhs = fresh.next();
      out.push(
        { kind: "string.len", value: i.rhs, result: rhs, resultType: F64, site: i.site },
        { kind: "binary", op: "f64.add", lhs: i.lhs, rhs, result: i.result, resultType: F64, site: i.site },
      );
      checkLength(i.result, fresh, registry, i, out);
    } else out.push({ ...i, resultType: F64 });
  });
  const blocks = rewritten.map((block) => ({
    ...block,
    terminator: renameTerminatorOperands(block.terminator, aliases),
  }));
  const slots = fn.slots!.map((s) => (s.index === slot ? { ...s, type: { kind: "f64" as const } } : s));
  return { ...copy, blocks, slots, resultTypes: [F64], valueCount: fresh.valueCount };
}
