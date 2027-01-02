// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Methods for byte sequences and shaped views. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { arrayInput, ByteArray, type ByteBuffer, MemoryView, isBuffer, snapshot, unit } from "./buffers.js";
import { byteWidth, pinned } from "./byte-methods.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, placesOf } from "./indices.js";
import { repeated } from "./scalars.js";
import { isItem, isKnownTrue, lengthOf } from "./operators.js";
import { type MethodOf, type Signature, takes } from "./signatures.js";
import { bytes, int, NONE, str, typeName, type Value } from "./values.js";

function separator(run: Evaluator, value: Value, at: Node): string {
  if (value.kind === "instance") {
    const n = lengthOf(run, value, at);
    if (n.kind === "dynamic") return refuse("hex separator needs a known length", at);
    if (n.kind !== "int" || n.value !== 1) return raise("ValueError", "sep must be length 1.", at);
    if (!value.scalarValue) return raise("TypeError", "sep must be str or bytes.", at);
    value = value.scalarValue;
  }
  if (value.kind === "dynamic") return refuse("a separator known only at run time is not supported", at);
  if (value.kind !== "bytes" && value.kind !== "str") {
    if (isBuffer(value) || value.kind === "tuple" || value.kind === "list")
      return raise("TypeError", "sep must be str or bytes.", at);
    return raise("TypeError", `object of type '${typeName(value)}' has no len()`, at);
  }
  if ([...value.value].length !== 1) return raise("ValueError", "sep must be length 1.", at);
  if (value.value.charCodeAt(0) > 127) return raise("ValueError", "sep must be ASCII.", at);
  return value.value;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
export const HEX_METHOD = takes<MethodOf<ByteBuffer>>(
  [0, 2],
  (run, self, args, at, keywords) => {
    for (const [i, key] of ["sep", "bytes_per_sep"].entries())
      if (args[i] && keywords.has(key))
        return raise("TypeError", `argument for hex() given by name ('${key}') and position (${i + 1})`, at);
    const sep = args[0] ?? keywords.get("sep");
    const count = args[1] ?? keywords.get("bytes_per_sep");
    const by = count ? byteWidth(run, count, at, true) : 1;
    const join = sep ? pinned(self, () => separator(run, sep, at)) : "";
    const { value } = snapshot(self, at);
    let result = "";
    for (let i = 0; i < value.length; i++) {
      // Positive group sizes count from the right, negative ones from the left.
      if (join && i && by && (by > 0 ? value.length - i : i) % by === 0) result += join;
      result += HEX[value.charCodeAt(i)];
    }
    return str(result);
  },
  "sep",
  "bytes_per_sep",
);

export const JOIN_METHOD = takes<MethodOf<ByteArray | ReturnType<typeof bytes>>>(1, (run, self, [values], at) => {
  const items = run.iterate(values!, at).map((obj, i) => {
    if (!isBuffer(obj) || (obj.kind === "memoryview" && !obj.check(at).contiguous))
      return raise("TypeError", `sequence item ${i}: expected a bytes-like object, ${typeName(obj)} found`, at);
    return snapshot(obj, at).value;
  });
  const result = bytes(items.join(self.value));
  return self.kind === "bytes" ? result : new ByteArray(result);
});

function search(count: boolean): MethodOf<MemoryView> {
  return (run, self, [wanted, start, stop], at) => {
    if (count) self.iterable(at);
    else if (self.check(at).shape.length === 0) return raise("TypeError", "invalid lookup on 0-dim memory", at);
    else if (self.shape.length !== 1)
      return raise("NotImplementedError", "multi-dimensional lookup is not implemented", at);
    const bound = (v: Value | undefined) => {
      if (!v) return NONE;
      const x = indexOf(run, v, at);
      if (x.kind === "dynamic") return refuse("memoryview.index needs known bounds", at);
      if (x.kind !== "int" && x.kind !== "bool")
        return raise("TypeError", "slice indices must be integers or have an __index__ method", at);
      return x;
    };
    const [first, end] = placesOf(
      { kind: "slice", start: bound(start), stop: bound(stop), step: NONE },
      self.length,
      at,
    );
    let matches = 0;
    for (let i = first; i < end; i++) {
      const n = self.check(at).item(i, at);
      if (isKnownTrue(run, isItem(run, n, wanted!, at), at)) {
        if (!count) return int(i);
        matches++;
      }
    }
    return count ? int(matches) : raise("ValueError", "memoryview.index(x): x not found", at);
  };
}

function removeAt(run: Evaluator, self: ByteArray, i: number, at: Node): Value {
  return self.replace(run, self.value.slice(0, i) + self.value.slice(i + 1), at);
}

export const ARRAY_METHODS: Readonly<Record<string, Signature<MethodOf<ByteArray>>>> = {
  resize: takes(1, (run, self, [size], at) => {
    const n = byteWidth(run, size!, at);
    if (n < 0) return raise("ValueError", `Can only resize to positive sizes, got ${n}`, at);
    return self.replace(run, self.value.slice(0, n) + repeated("\0", n - self.value.length, at), at);
  }),
  extend: takes(1, (run, self, [items], at) => {
    const data = arrayInput(run, items!, true, at);
    return self.replace(run, self.value + data, at);
  }),
  clear: takes(0, (run, self, _, at) => self.replace(run, "", at)),
  copy: takes(0, (_, self) => new ByteArray(bytes(self.value))),
  reverse: takes(0, (run, self, _, at) => self.replace(run, [...self.value].reverse().join(""), at)),
  append: takes(1, (run, self, [value], at) => {
    const data = unit(run, value!, "byte", at);
    return self.replace(run, self.value + data, at);
  }),
  insert: takes(2, (run, self, [index, value], at) => {
    const n = byteWidth(run, index!, at);
    const data = unit(run, value!, "byte", at);
    const i = n < 0 ? Math.max(0, n + self.value.length) : n;
    return self.replace(run, self.value.slice(0, i) + data + self.value.slice(i), at);
  }),
  remove: takes(1, (run, self, [value], at) => {
    const char = unit(run, value!, "byte", at);
    const i = self.value.indexOf(char);
    if (i < 0) return raise("ValueError", "value not found in bytearray", at);
    return removeAt(run, self, i, at);
  }),
  pop: takes([0, 1], (run, self, [index], at) => {
    const n = index ? byteWidth(run, index, at) : -1;
    const i = n < 0 ? n + self.value.length : n;
    if (!self.value.length) return raise("IndexError", "pop from empty bytearray", at);
    if (i < 0 || i >= self.value.length) return raise("IndexError", "pop index out of range", at);
    const value = int(self.value.charCodeAt(i));
    removeAt(run, self, i, at);
    return value;
  }),
};

export const VIEW_METHODS: Readonly<Record<string, Signature<MethodOf<MemoryView>>>> = {
  __enter__: takes(0, (_, self, __, at) => self.check(at)),
  __exit__: takes(3, (run, self) => self.release(run)),
  release: takes(0, (run, self) => self.release(run)),
  cast: takes(
    [0, 2],
    (run, self, args, at, kw) => {
      const format = args[0] ?? kw.get("format");
      if (!format) return raise("TypeError", "cast() missing required argument 'format' (pos 1)", at);
      for (const [i, name] of ["format", "shape"].entries())
        if (args[i] && kw.has(name))
          return raise("TypeError", `argument for cast() given by name ('${name}') and position (${i + 1})`, at);
      return self.cast(format, args[1] ?? kw.get("shape"), at).expose(run);
    },
    "format",
    "shape",
  ),
  toreadonly: takes(0, (run, self, __, at) => self.check(at).copy(true).expose(run)),
  tobytes: takes(
    [0, 1],
    (_, self, [arg], at, kw) => {
      const order = arg ?? kw.get("order");
      if (arg && kw.has("order")) return raise("TypeError", "tobytes() takes at most 1 argument (2 given)", at);
      if (!order || order.kind === "none") return snapshot(self, at);
      if (order.kind === "dynamic") return refuse("memoryview.tobytes needs a known order", at);
      if (order.kind !== "str")
        return raise("TypeError", `tobytes() argument 'order' must be str or None, not ${typeName(order)}`, at);
      if (!["C", "A", "F"].includes(order.value)) return raise("ValueError", "order must be 'C', 'F' or 'A'", at);
      return bytes(self.read(at, order.value === "F"));
    },
    "order",
  ),
  tolist: takes(0, (_, self, __, at) => self.list(at)),
  count: takes(1, search(true)),
  index: takes([1, 3], search(false)),
  hex: HEX_METHOD,
};
