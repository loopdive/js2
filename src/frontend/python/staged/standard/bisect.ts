// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The original _bisectmodule.c loops over evaluator-owned Python objects. */
import { BISECT_DATA, BISECT_DOCS } from "../../../../stdlib/generated/python-bisect.js";
import { refuse } from "../../diagnostics.js";
import { keyExpression } from "../sorting.js";
import { isSequence, knownItems, madeLater, readExpression, type Sequence } from "../lists.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import { type Evaluator, positional } from "../evaluator.js";
import { compared } from "../scalars.js";
import { MAX_SSIZE, numericIndex, requireIndex, ssize } from "../indices.js";
import { itemOf } from "../items.js";
import { isCallable } from "../iteration.js";
import { comparison, isKnownTrue, lengthOf } from "../operators.js";
import {
  type Arguments,
  type Dynamic,
  extensionModule,
  int,
  isScalar,
  NONE,
  type Scalar,
  str,
  typeName,
  type Value,
} from "../values.js";
import { kernelModule } from "./standalone-kernel.js";

const compiled = kernelModule(BISECT_DATA);
const parameters = ["a", "x", "lo", "hi", "key"];

function unpack(name: string, { values, keywords }: Arguments, at: Node) {
  const count = values.length + keywords.size;
  if (count > 5) return raise("TypeError", name + "() takes at most 5 arguments (" + count + " given)", at);
  if (values.length > 4)
    return raise("TypeError", name + "() takes at most 4 positional arguments (" + values.length + " given)", at);
  const args = [...values];
  for (const [k, v] of keywords) {
    const i = parameters.indexOf(k);
    if (i < 0) continue;
    if (i < values.length)
      return raise(
        "TypeError",
        "argument for " + name + "() given by name ('" + k + "') and position (" + (i + 1) + ")",
        at,
      );
    args[i] = v;
  }
  for (let i = 0; i < 2; i++)
    if (!args[i])
      return raise(
        "TypeError",
        name + "() missing required argument '" + parameters[i] + "' (pos " + (i + 1) + ")",
        at,
      );
  for (const k of keywords.keys())
    if (!parameters.includes(k))
      return raise("TypeError", name + "() got an unexpected keyword argument '" + k + "'", at);
  return args;
}

function checkSequence(value: Value, at: Node) {
  switch (value.kind) {
    case "list":
    case "tuple":
    case "range":
    case "str":
    case "bytes":
    case "bytearray":
    case "memoryview":
      return;
    case "instance":
      if (value.sequenceValue || value.type.find("__getitem__")) return;
      break;
    case "dict":
      return raise("TypeError", "dict is not a sequence", at);
  }
  return raise("TypeError", "'" + typeName(value) + "' object does not support indexing", at);
}

type Bound = number | Dynamic;
function bound(run: Evaluator, value: Value | undefined, optional: boolean, at: Node): Bound {
  if (!value || (optional && value.kind === "none")) return optional ? -1 : 0;
  const n = requireIndex(
    run,
    value,
    at,
    optional ? "argument should be integer or None, not '" + typeName(value) + "'" : undefined,
  );
  const message = optional
    ? "cannot fit '" + typeName(value) + "' into an index-sized integer"
    : "Python int too large to convert to C ssize_t";
  if (n.kind !== "dynamic") return ssize(Number(n.value), at, message);
  for (const [op, limit] of [
    [">=", -MAX_SSIZE - 1],
    ["<=", MAX_SSIZE],
  ] as const)
    run.assert(compared(run.residual, op, n, int(limit))!, "OverflowError", str(message), at);
  return n;
}

/** For scalar lists whose ordering is only available to the emitted program,
 * specialize the typed frontend's original Lib/bisect.py with the validated
 * C arguments. In particular an explicit hi=-1 is the extension's sentinel. */
function runtimeCall(run: Evaluator, name: string, a: Sequence, x: Scalar, lo: Bound, hi: Bound, key: Value, at: Node) {
  const { residual } = run;
  const insert = name.startsWith("insort");
  const arg = insert && a.kind === "list" ? residual.of(madeLater(run, a, at)) : readExpression(run, a, at);
  const start = typeof lo === "number" ? int(lo) : lo;
  run.assert(compared(residual, ">=", start, int(0))!, "ValueError", str("lo must be non-negative"), at);
  const values = [arg, residual.of(x), residual.of(start)];
  if (typeof hi !== "number") {
    const condition = residual.of(compared(residual, "==", hi, int(-1))!);
    values.push(
      residual.make({
        kind: "conditional",
        condition,
        whenTrue: residual.call("len", [arg]),
        whenFalse: residual.of(hi),
      }),
    );
  } else if (hi !== -1) values.push(residual.of(int(hi)));
  const keywords = [];
  if (key.kind !== "none") {
    const value = keyExpression(run, key, a, at);
    if (!value) return refuse("a key for items known only at run time is not supported", at);
    keywords.push({ name: "key", value });
  }
  const call = residual.callOf("bisect", name, values, keywords);
  if (!insert) return residual.hold("int", call);
  residual.emit({ kind: "expression", value: call });
  return NONE;
}

interface Frame {
  at: Node;
  objects: Value[];
}

export function bisectModule(run: Evaluator) {
  // Heap.change installs a new array on mutation. A search over the same
  // snapshot must not rescan every item for each binary lookup.
  const dynamic = new WeakMap<readonly Value[], boolean>();
  function hasDynamic(items: readonly Value[]): boolean {
    let found = dynamic.get(items);
    if (found === undefined) {
      found = items.some((v) => v.kind === "dynamic");
      dynamic.set(items, found);
    }
    return found;
  }
  const module = extensionModule("_bisect", BISECT_DOCS.module);
  // One kernel per module. Key, comparison and insert methods can call
  // bisect again. Only the active invocation can resolve its handles.
  let frame: Frame;
  const object = (handle: number) => frame.objects[handle - 1]!;
  const python = {
    size(a: number) {
      const n = ssize(numericIndex(run, lengthOf(run, object(a), frame.at), frame.at), frame.at);
      return n < 0 ? raise("ValueError", "__len__() should return >= 0", frame.at) : n;
    },
    sequence(a: number) {
      checkSequence(object(a), frame.at);
    },
    item(a: number, i: number) {
      return frame.objects.push(itemOf(run, object(a), int(i), frame.at));
    },
    apply(k: number, v: number) {
      const key = object(k);
      if (!isCallable(key)) return raise("TypeError", "'" + typeName(key) + "' object is not callable", frame.at);
      return frame.objects.push(run.call(key, positional(object(v)), frame.at));
    },
    less(a: number, b: number) {
      return Number(isKnownTrue(run, comparison(run, "<", object(a), object(b), frame.at), frame.at));
    },
    exactList(a: number) {
      return Number(object(a).kind === "list");
    },
    insert(a: number, i: number, x: number) {
      run.callMethod(object(a), "insert", [int(i), object(x)], frame.at);
      return 0;
    },
  };
  const { invoke } = new WebAssembly.Instance(compiled(), { python }).exports as {
    invoke: (left: number, insert: number, lo: number, hi: number, keyed: number) => number;
  };
  for (const [name, doc] of Object.entries(BISECT_DOCS)) {
    if (name === "module") continue;
    const insert = name.startsWith("insort");
    module.cells.set(name, {
      kind: "builtin",
      name,
      doc,
      self: module,
      call(args, at) {
        const [a, x, lower, upper, key = NONE] = unpack(name, args, at);
        const lo = bound(run, lower, false, at);
        const hi = bound(run, upper, true, at);
        if (a && isSequence(a) && x && isScalar(x) && (!insert || a.kind === "list")) {
          const items = knownItems(a);
          if (
            typeof lo !== "number" ||
            typeof hi !== "number" ||
            !items ||
            (lo >= 0 && items.length && (x.kind === "dynamic" || hasDynamic(items)))
          )
            return runtimeCall(run, name, a, x, lo, hi, key, at);
        }
        if (typeof lo !== "number" || typeof hi !== "number")
          return refuse("runtime bisect bounds require a scalar sequence", at);
        const previous = frame;
        frame = { at, objects: [NONE, a!, x!, key] };
        try {
          const index = invoke(Number(name.endsWith("_left")), Number(insert), lo, hi, Number(key.kind !== "none"));
          if (index < 0) return raise("ValueError", "lo must be non-negative", at);
          return insert ? NONE : int(index);
        } finally {
          frame = previous;
        }
      },
    });
  }
  return module;
}
