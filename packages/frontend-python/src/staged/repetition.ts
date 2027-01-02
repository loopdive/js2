// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Sequence repetition and Python's explicit sequence wrappers. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { type Binary, binaryResult } from "./byte-methods.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { lettersOf, MAX_SSIZE, numericIndex } from "./indices.js";
import { itemsOf, type Sequence } from "./lists.js";
import { setItem, deleteItem } from "./items.js";
import { repeated } from "./scalars.js";
import { NONE, ListObject, str, tuple, typeName, type Value } from "./values.js";

type Repeatable = Sequence | Binary | Extract<Value, { kind: "str" }>;
export function repeatable(v: Value): v is Repeatable {
  return v.kind === "list" || v.kind === "tuple" || v.kind === "str" || v.kind === "bytes" || v.kind === "bytearray";
}

// Numeric slots get first refusal, even for list *= count. Explicit
// sequence wrappers skip this step and always ask for an index.
export function multiplySequence(
  run: Evaluator,
  seq: Repeatable,
  count: Value,
  at: Node,
  mode: "forward" | "reverse" | "inplace" = "forward",
): Value {
  if (count.kind === "instance" || count.kind === "class") {
    const custom = run.special(count, mode === "reverse" ? "__mul__" : "__rmul__", [seq], at);
    if (custom && custom.kind !== "NotImplementedType") return custom;
  }
  return repeat(run, seq, count, at, mode === "inplace", true);
}

function repeat(run: Evaluator, seq: Repeatable, count: Value, at: Node, inplace: boolean, operator = false): Value {
  // Conversion can mutate the sequence. Read its content only afterwards.
  const known = count.kind === "int" || count.kind === "bool";
  const error = !known && operator ? "can't multiply sequence by non-int of type '" + typeName(count) + "'" : undefined;
  const times = known ? Number(count.value) : numericIndex(run, count, at, error, "a repetition count");
  if (times > MAX_SSIZE || times < -MAX_SSIZE - 1)
    return raise("OverflowError", "cannot fit '" + typeName(count) + "' into an index-sized integer", at);
  const n = Math.max(0, times);
  if (seq.kind === "str") {
    if (seq.value.length * n > MAX_SSIZE && lettersOf(seq).length * n > MAX_SSIZE)
      return raise("OverflowError", "repeated string is too long", at);
    return n === 1 ? seq : str(repeated(seq.value, n, at));
  }
  if (seq.kind === "bytes" || seq.kind === "bytearray") {
    if (n * seq.value.length > MAX_SSIZE)
      return seq.kind === "bytes"
        ? raise("OverflowError", "repeated bytes are too long", at)
        : raise("MemoryError", "", at);
    const data = repeated(seq.value, n, at);
    if (!inplace || seq.kind === "bytes") return binaryResult(seq, data, n === 1 || !seq.value);
    seq.replace(run, data, at);
    return seq;
  }
  const source = itemsOf(seq, at);
  if (seq.kind === "tuple" && (n === 1 || !source.length)) return seq;
  const length = source.length * n;
  // Each element needs a four-byte reference on the WASI target.
  if (length * 4 > MAX_SSIZE) return raise("MemoryError", "", at);
  // Bound host allocation even for a count that fits in Py_ssize_t.
  if (length > 16_777_216) return refuse("the repeated sequence is too large to evaluate", at);
  const items = new Array<Value>(length);
  for (let i = 0; i < length; i++) items[i] = source[i % source.length]!;
  if (seq.kind === "tuple") return tuple(items);
  if (!inplace) return new ListObject(items);
  run.heap.set(seq.cells, "items", tuple(items));
  return seq;
}

function acceptsSlot(kind: string, name: string): boolean {
  if (kind === "list" || kind === "bytearray") return true;
  if (name === "__imul__") return false;
  if (name === "__setitem__" || name === "__delitem__") return kind === "dict" || kind === "memoryview";
  return kind === "tuple" || kind === "bytes" || kind === "str";
}

export function sequenceWrapper(run: Evaluator, object: Value, name: string): Value | undefined {
  const bound = object.kind !== "builtin";
  if (!bound && run.builtins.get(object.name) !== object) return;
  const kind = bound ? object.kind : object.name;
  if (!acceptsSlot(kind, name)) return;
  const write = name === "__setitem__";
  return {
    kind: "builtin",
    name,
    self: bound ? object : undefined,
    call: ({ values, keywords }, node) => {
      const receiver = bound ? object : values[0];
      const seq = receiver?.kind === "instance" ? (receiver.container ?? receiver.sequenceValue ?? receiver) : receiver;
      if (!seq) return raise("TypeError", "descriptor '" + name + "' of '" + kind + "' object needs an argument", node);
      if (seq.kind !== kind)
        return raise(
          "TypeError",
          "descriptor '" + name + "' requires a '" + kind + "' object but received a '" + typeName(receiver!) + "'",
          node,
        );
      if (keywords.size) return raise("TypeError", "wrapper " + name + "() takes no keyword arguments", node);
      const first = bound ? 0 : 1;
      const arity = values.length - first;
      const expected = write ? 2 : 1;
      if (arity !== expected)
        return raise(
          "TypeError",
          (write ? "__setitem__ expected 2 arguments" : "expected 1 argument") + ", got " + arity,
          node,
        );
      if (write || name === "__delitem__") {
        if (write) setItem(run, seq, values[first]!, values[first + 1]!, node);
        else deleteItem(run, seq, values[first]!, node);
        return NONE;
      }
      if (!repeatable(seq)) return refuse("unsupported sequence wrapper", node);
      const result = repeat(run, seq, values[first]!, node, name === "__imul__");
      return name === "__imul__" ? receiver! : result;
    },
  };
}
