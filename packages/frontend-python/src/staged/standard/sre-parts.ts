// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { execute } from "./sre.js";
import { positional, type Evaluator } from "../evaluator.js";
import { itemOf } from "../items.js";
import { MAX_PASSES } from "../iteration.js";
import { cInteger } from "../indices.js";
import { int, Instance, ListObject, NONE, tuple, type Value, type Arguments } from "../values.js";

/** Like CPython's pattern_subx/split, the builder is private until the last
 * match. Python callbacks can retain matches, mutate bytes or run another
 * regex, so collect each result before searching again. */
export function sreParts(
  run: Evaluator,
  { values: [program, groups, initial, limit, collect, refresh] }: Arguments,
  at: Node,
): Value {
  if (!program || !groups || !initial || !limit || !collect || !refresh)
    return refuse("incomplete regular expression scan", at);
  const max = cInteger(run, limit, at, "ssize_t");
  const commitPass = run.heap.loopHistory();
  const parts: Value[] = [];
  let subject = initial,
    pos = 0,
    advance = 0,
    count = 0;
  const append = (stop: Value) =>
    parts.push(itemOf(run, subject, { kind: "slice", start: int(pos), stop, step: NONE }, at));
  while (!max || count < max) {
    if (count >= MAX_PASSES) return refuse("too many regular expression matches", at);
    const hit = execute(positional(program, groups, subject, int(pos), int(0x7fffffff), int(0), int(advance)), at);
    if (!hit) break;
    append(int(hit.start));
    pos = hit.end;
    advance = Number(pos === hit.start);
    const mark = run.heap.mark();
    const values = run.call(collect, positional(hit.result), at);
    if (values.kind !== "tuple") return refuse("regular expression parts must be a tuple", at);
    for (const part of values.items) parts.push(part);
    if (refresh.kind !== "none") subject = run.call(refresh, positional(), at);
    commitPass(mark);
    count++;
  }
  append(NONE);
  return tuple([new ListObject(parts), int(count)]);
}

/** Initialize the immutable match record before publishing it to Python.
 * A callback can retain any match, so each one gets independent cells. */
export function sreMatch({ values: [cls, pattern, string, pos, endpos, result] }: Arguments, at: Node): Value {
  if (cls?.kind !== "class" || pattern?.kind !== "instance" || !string || !pos || !endpos || result?.kind !== "tuple")
    return refuse("invalid regular expression match", at);
  const [last, regs] = result.items;
  const names = pattern.cells.get("_names");
  const name = last?.kind === "int" && names?.kind === "tuple" ? names.items[last.value] : NONE;
  if (!last || !regs || !name) return refuse("invalid regular expression captures", at);
  const m = new Instance(cls);
  m.cells.set("re", pattern);
  m.cells.set("string", string);
  m.cells.set("pos", pos);
  m.cells.set("endpos", endpos);
  m.cells.set("lastindex", last);
  m.cells.set("regs", regs);
  m.cells.set("lastgroup", name);
  return m;
}
