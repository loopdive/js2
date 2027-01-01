// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Iterator adapters must consume their sources lazily and respect speculative rollback. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise, Raised } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { MAX_SSIZE, requireIndex } from "../indices.js";
import { iteratorOf, MAX_PASSES } from "../iteration.js";
import { type Arguments, Cells, int, IteratorObject, NONE, tuple, type Value } from "../values.js";

export function zipLongest(run: Evaluator, { values, keywords }: Arguments, at: Node): Value {
  if (keywords.size && (keywords.size !== 1 || !keywords.has("fillvalue")))
    return raise("TypeError", "zip_longest() got an unexpected keyword argument", at);
  const fill = keywords.get("fillvalue") ?? NONE;
  const count = values.length;
  const state = new Cells(values.map((value, i) => [String(i), iteratorOf(run, value, at)]));
  const next = (node: Node) => {
    if (!state.size) return;
    const row: Value[] = [];
    for (let i = 0; i < count; i++) {
      const key = String(i);
      const source = state.get(key) as IteratorObject | undefined;
      if (!source) {
        row.push(fill);
        continue;
      }
      let item: Value | undefined;
      try {
        item = source.next(node);
      } catch (e) {
        if (e instanceof Raised) for (const k of state.keys()) run.heap.delete(state, k, false);
        throw e;
      }
      if (!item) {
        run.heap.delete(state, key, false);
        if (!state.size) return;
      }
      row.push(item ?? fill);
    }
    return tuple(row);
  };
  return new IteratorObject("zip_longest", next, undefined, undefined, () => tuple([fill, ...state.values()]));
}

const LIMIT = " must be None or an integer: 0 <= x <= sys.maxsize.";
export function islice(run: Evaluator, { values, keywords }: Arguments, at: Node): Value {
  if (keywords.size) return raise("TypeError", "islice() takes no keyword arguments", at);
  if (values.length < 2 || values.length > 4)
    return raise(
      "TypeError",
      `islice expected at ${values.length < 2 ? "least 2" : "most 4"} arguments, got ${values.length}`,
      at,
    );
  function bound(v: Value | undefined, fallback: number, message: string) {
    if (!v || v.kind === "none") return fallback;
    try {
      const n = requireIndex(run, v, at);
      if (n.kind === "dynamic") return refuse("islice bounds must be known", at);
      const value = Number(n.value);
      if (value >= 0 && value <= MAX_SSIZE) return value;
    } catch (e) {
      if (!(e instanceof Raised)) throw e;
    }
    return raise("ValueError", message, at);
  }
  const short = values.length === 2;
  const first = short ? 0 : bound(values[1], 0, "Indices for islice()" + LIMIT);
  const stop = bound(values[short ? 1 : 2], Infinity, "Stop argument for islice()" + LIMIT);
  const invalidStep = "Step for islice() must be a positive integer or None.";
  const step = bound(values[3], 1, invalidStep);
  if (step === 0) return raise("ValueError", invalidStep, at);
  const source = iteratorOf(run, values[0]!, at);
  const state = new Cells([["position", int(0)]]);
  const next = (node: Node) => {
    const pos = state.get("position");
    if (pos === NONE) return;
    if (pos?.kind !== "int") return refuse("islice position must be known", node);
    let i = pos.value;
    const wanted = i === 0 ? first : Math.min(i - 1 + step, stop);
    try {
      for (; i < wanted; i++) {
        if (!run.live && i - pos.value >= MAX_PASSES) refuse("islice exceeds the iteration limit", node);
        if (!source.next(node)) break;
      }
      if (i === wanted && i < stop) {
        const item = source.next(node);
        if (item) {
          run.heap.set(state, "position", int(i + 1));
          return item;
        }
      }
    } catch (e) {
      if (e instanceof Raised) run.heap.set(state, "position", NONE);
      throw e;
    }
    run.heap.set(state, "position", NONE);
    return;
  };
  return new IteratorObject("islice", next, undefined, undefined, () =>
    state.get("position") === NONE ? undefined : source,
  );
}
