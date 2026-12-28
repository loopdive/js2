// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Canonical ABI, memory32. A variant has one memory layout, but a joined flat signature. */
import type { Value } from "./world.js";

type Core = "i32" | "f64" | "i64";

interface Layout {
  size: number;
  alignment: number;
  slots: Core[];
}

export const MAX_FLAT_PARAMS = 16;
const align = (n: number, alignment: number) => Math.ceil(n / alignment) * alignment;

export function tuple(types: Value[]) {
  let size = 0;
  let alignment = 1;
  const slots: Core[] = [];
  const offsets = types.map((type) => {
    const member = layout(type);
    const offset = align(size, member.alignment);
    alignment = Math.max(alignment, member.alignment);
    size = offset + member.size;
    // Once indirect, only the size and offsets are needed. Do not expand a shared record graph.
    if (slots.length <= MAX_FLAT_PARAMS) slots.push(...member.slots.slice(0, MAX_FLAT_PARAMS + 1 - slots.length));
    return offset;
  });
  return { size: align(size, alignment), alignment, offsets, slots };
}

const layouts = new WeakMap<Value, Layout>();

export function layout(type: Value): Layout {
  const known = layouts.get(type);
  if (known) return known;
  const result = measure(type);
  if (result.size > 0xffffffff) throw new Error("Canonical ABI value exceeds memory32");
  layouts.set(type, result);
  return result;
}

function measure(type: Value): Layout {
  switch (type.kind) {
    case "number":
      return { size: 8, alignment: 8, slots: ["f64"] };
    case "boolean":
      return { size: 1, alignment: 1, slots: ["i32"] };
    case "string":
    case "list":
      return { size: 8, alignment: 4, slots: ["i32", "i32"] };
    case "option":
      return tuple([{ kind: "boolean" }, type.some]);
    case "record":
      return tuple(type.fields.map(({ type }) => type));
    case "variant": {
      // Up to 256 cases. The discriminant fits one byte.
      const slots: Core[] = ["i32"];
      let alignment = 1;
      let size = 0;
      for (const { payload } of type.cases) {
        if (!payload) continue;
        const member = layout(payload);
        size = Math.max(size, member.size);
        alignment = Math.max(alignment, member.alignment);
        member.slots.forEach((slot, i) => {
          const previous = slots[i + 1];
          slots[i + 1] = !previous || previous === slot ? slot : "i64";
        });
      }
      return { size: alignment + align(size, alignment), alignment, slots };
    }
  }
}

/** Spill flat arguments once, so indirect parameters, list elements and flat values share readers. */
export function spill(types: Value[], slots: Core[]): string {
  function store(type: Value, offset: number, index: number): string {
    function put(core: Core, byte = false, i = index, at = offset) {
      const arg = `(local.get ${i})`;
      const value = slots[i] === core ? arg : `(${core === "i32" ? "i32.wrap_i64" : "f64.reinterpret_i64"} ${arg})`;
      return `(${core}.store${byte ? "8" : ""} offset=${at} (local.get $args) ${value})`;
    }
    switch (type.kind) {
      case "number":
        return put("f64");
      case "boolean":
        return put("i32", true);
      case "string":
      case "list":
        return put("i32") + put("i32", false, index + 1, offset + 4);
      case "record":
        return fields(
          type.fields.map((f) => f.type),
          offset,
          index,
        );
      case "option":
        return put("i32", true) + store(type.some, offset + layout(type.some).alignment, index + 1);
      case "variant": {
        const payloadOffset = offset + layout(type).alignment;
        return (
          put("i32", true) +
          type.cases
            .map(({ payload }, tag) =>
              payload
                ? `(if (i32.eq (i32.load8_u offset=${offset} (local.get $args)) (i32.const ${tag}))
            (then ${store(payload, payloadOffset, index + 1)}))`
                : "",
            )
            .join("\n")
        );
      }
    }
  }
  function fields(types: Value[], base: number, start: number): string {
    const { offsets } = tuple(types);
    let index = start;
    return types
      .map((type, i) => {
        const instruction = store(type, base + offsets[i]!, index);
        index += layout(type).slots.length;
        return instruction;
      })
      .join("\n");
  }
  return fields(types, 0, 0);
}
