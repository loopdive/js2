// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Pack and unpack stage-known buffers. Preserve offsets into exported memoryviews. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { asView } from "../buffers.js";
import { bind } from "../builtins.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { indexOf, ssize } from "../indices.js";
import { takes } from "../signatures.js";
import { bytes, Cells, int, ModuleObject, NONE, str, tuple, type Value } from "../values.js";
import { type Layout, plans, structError } from "./struct-layout.js";

import { packField, unpackField } from "./binary-field.js";

function start(run: Evaluator, value: Value, length: number, size: number, writing: boolean, at: Node): number {
  const idx = indexOf(run, value, at);
  if (idx.kind === "dynamic") return refuse("struct needs a known offset", at);
  if (idx.kind !== "int" && idx.kind !== "bool" && idx.kind !== "wide")
    return raise("TypeError", "offset must be an integer", at);
  const offset = ssize(Number(idx.value), at);
  const fail = structError(run, at);
  if (offset < 0) {
    if (offset + size > 0)
      return fail(`${writing ? "no space to pack" : "not enough data to unpack"} ${size} bytes at offset ${offset}`);
    if (offset + length < 0) return fail(`offset ${offset} out of range for ${length}-byte buffer`);
    return offset + length;
  }
  if (offset + size > length) {
    const op = writing ? "pack" : "unpack";
    return fail(
      `${writing ? "pack_into" : "unpack_from"} requires a buffer of at least ${offset + size} bytes for ${op}ing ${size} bytes at offset ${offset} (actual buffer size is ${length})`,
    );
  }
  return offset;
}

function viewOf(run: Evaluator, input: Value, at: Node) {
  const view = asView(input, at, run);
  if (!view.contiguous) return raise("BufferError", "memoryview: underlying buffer is not C-contiguous", at);
  return view;
}

function unpack(run: Evaluator, plan: Layout, input: Value, offset: Value | undefined, at: Node): Value {
  const view = viewOf(run, input, at);
  if (!offset && view.nbytes !== plan.size)
    return structError(run, at)(`unpack requires a buffer of ${plan.size} bytes`);
  const pos = view.start + (offset ? start(run, offset, view.nbytes, plan.size, false, at) : 0);
  const out: Value[] = [];
  if (plan.items > 1_000_000) return refuse("too many struct fields to evaluate", at);
  const data = view.source.value;
  for (const field of plan.fields) {
    let i = pos + field.offset;
    for (let n = 0; n < field.count; n++, i += field.width)
      out.push(unpackField(data.slice(i, i + field.width), field.code, plan.little, at));
  }
  return tuple(out);
}

function pack(run: Evaluator, plan: Layout, args: Value, at: Node, target?: Value, offset?: Value): Value {
  if (args.kind !== "tuple") return refuse("expected struct argument tuple", at);
  const fail = structError(run, at);
  if (args.items.length !== plan.items)
    return fail(`${target ? "pack_into" : "pack"} expected ${plan.items} items for packing (got ${args.items.length})`);
  const view = target && viewOf(run, target, at);
  if (view?.readOnly) return raise("TypeError", "argument must be read-write bytes-like object", at);
  const pos = view ? view.start + start(run, offset!, view.nbytes, plan.size, true, at) : 0;
  if (plan.size > 16_777_216) return refuse("struct is too large to evaluate", at);
  const source = view?.source;
  if (source && source.kind !== "bytearray") return refuse("expected writable buffer", at);
  let result = "",
    i = 0;
  // CPython clears the destination and leaves earlier fields intact if a later conversion raises.
  const flush = () => {
    if (!source) return;
    const data = source.value;
    source.replace(run, data.slice(0, pos) + result.padEnd(plan.size, "\0") + data.slice(pos + plan.size), at);
  };
  try {
    for (const field of plan.fields) {
      result = result.padEnd(field.offset, "\0");
      for (let n = 0; n < field.count; n++) {
        const arg = args.items[i++]!;
        if (source && (arg === source || arg.kind === "instance")) flush();
        result += packField(run, field, arg, plan.little, at, fail);
      }
    }
  } finally {
    flush();
  }
  return source ? NONE : bytes(result.padEnd(plan.size, "\0"));
}

export function structOps(run: Evaluator): ModuleObject {
  const cache = plans();
  const format = (value: Value, at: Node) => cache.get(run, value, at);
  return new ModuleObject(
    "_struct_ops",
    new Cells(
      bind(() => run, {
        describe: takes(1, (_, [f], at) => {
          const plan = format(f!, at);
          return tuple([str(plan.format), int(plan.size)]);
        }),
        clear: takes(0, () => {
          cache.clear();
          return NONE;
        }),
        pack: takes(2, (_, [f, args], at) => pack(run, format(f!, at), args!, at)),
        pack_into: takes(4, (_, [f, b, pos, args], at) => pack(run, format(f!, at), args!, at, b, pos)),
        unpack: takes([2, 3], (_, [f, b, pos], at) => unpack(run, format(f!, at), b!, pos, at)),
      }),
    ),
    "library",
  );
}
