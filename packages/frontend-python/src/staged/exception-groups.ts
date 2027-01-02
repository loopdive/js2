// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** except* visits all matching subgroups. Exceptions raised by a handler are
 * held separately, so a later handler sees only the unhandled original leaves. */
import { refuse } from "../diagnostics.js";
import type { Node, StatementOf } from "../syntax.js";
import { attributeOf, isInstanceOf } from "./attributes.js";
import { Raised, raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { exceptionOf, handle, handlerTypes, isException, whileHandling } from "./exceptions.js";
import { evaluate } from "./expressions.js";
import type { Scope } from "./scope.js";
import { textOf } from "./text.js";
import { type Instance, ListObject, NONE, str, type Value } from "./values.js";

export function handleGroups(run: Evaluator, scope: Scope, at: StatementOf<"try">, original: Raised): void {
  const group = run.builtins.get("BaseExceptionGroup")!;
  const isGroup = (v: Value) => isInstanceOf(run, v, group, at);
  const wrap = (items: Instance[]) =>
    instance(run, run.call(group, { values: [str(""), new ListObject(items)], keywords: new Map() }, at), at);
  const asError = (e: Instance) => new Raised(e.type.name, "", at, e, undefined, () => textOf(run, e, at));
  const root = exceptionOf(run, original);
  let rest: Instance | undefined = root;
  const raised: Raised[] = [];
  const repeated: Instance[] = [];
  for (const handler of at.handlers) {
    const type = whileHandling(run, original, () => {
      const target = evaluate(run, scope, handler.type!);
      for (const entry of handlerTypes(run, target, handler)) {
        if (group.kind === "class" && entry.order.includes(group))
          raise("TypeError", "catching ExceptionGroup with except* is not allowed. Use except instead.", handler);
      }
      return target;
    });
    if (!rest) continue;
    let selected: Instance;
    if (isGroup(rest)) {
      const pair = run.callMethod(rest, "split", [type], handler);
      if (pair.kind !== "tuple" || pair.items.length !== 2)
        raise("TypeError", "split() must return a 2-tuple", handler);
      rest = pair.items[1] === NONE ? undefined : instance(run, pair.items[1]!, handler);
      if (pair.items[0] === NONE) continue;
      selected = instance(run, pair.items[0]!, handler);
    } else {
      if (!isInstanceOf(run, rest, type, handler)) continue;
      selected = wrap([rest]);
      rest = undefined;
    }
    const current = asError(selected);
    try {
      if (handle(run, scope, handler, current, selected))
        refuse("control flow out of except* is not supported", handler);
    } catch (error) {
      if (!(error instanceof Raised)) throw error;
      if (error === current) repeated.push(selected);
      else {
        const value = exceptionOf(run, error);
        if (value !== selected) run.heap.set(value.cells, "__context__", selected);
        raised.push(new Raised(error.exception, error.text, error.at, value, error.args, error.describe));
      }
    }
  }
  if (repeated.length) {
    if (rest) repeated.push(rest);
    rest = isGroup(root) ? rejoin(run, root, repeated, isGroup, at) : repeated[0];
  }
  if (rest) raised.push(rest === root ? original : asError(rest));
  if (raised.length === 1) throw raised[0];
  if (raised.length) throw asError(wrap(raised.map((error) => exceptionOf(run, error))));
}

function instance(run: Evaluator, value: Value, at: Node): Instance {
  return value.kind === "instance" && isException(run, value.type)
    ? value
    : raise("TypeError", "expected an exception", at);
}

/** Bare reraises retain the shape and order of the original tree. */
function rejoin(run: Evaluator, root: Instance, parts: Instance[], group: (v: Value) => boolean, at: Node) {
  const keep = new Set<Instance>();
  function children(value: Instance) {
    const items = attributeOf(run, value, "exceptions", at);
    return run.iterate(items, at).map((item) => instance(run, item, at));
  }
  function collect(value: Instance): void {
    if (group(value)) children(value).forEach(collect);
    else keep.add(value);
  }
  parts.forEach(collect);
  function visit(value: Instance): Instance | undefined {
    if (!group(value)) return keep.has(value) ? value : undefined;
    const items = children(value)
      .map(visit)
      .filter((v) => v !== undefined);
    return items.length ? instance(run, run.callMethod(value, "_portion", [new ListObject(items)], at), at) : undefined;
  }
  return visit(root);
}
