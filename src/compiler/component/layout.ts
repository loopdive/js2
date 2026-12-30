// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Canonical ABI, memory32. A variant has one memory layout, but a joined flat signature. */
import type { Value } from "./types.js";

type Core = "i32" | "f64" | "i64" | "f32";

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
    case "char":
      return { size: 4, alignment: 4, slots: ["i32"] };
    case "enum":
      return { size: 1, alignment: 1, slots: ["i32"] };
    case "flags": {
      const count = Math.ceil(type.fields.length / 32);
      const alignment = type.fields.length <= 8 ? 1 : type.fields.length <= 16 ? 2 : 4;
      return { size: count * alignment, alignment, slots: Array<Core>(count).fill("i32") };
    }
    case "numeric": {
      const size = Number(type.name.slice(1)) / 8;
      return { size, alignment: size, slots: [type.name === "f32" ? "f32" : size === 8 ? "i64" : "i32"] };
    }
    case "handle":
      return { size: 4, alignment: 4, slots: ["i32"] };
    case "tuple":
      return tuple(type.items);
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
          slots[i + 1] =
            !previous || previous === slot ? slot : previous.endsWith("32") && slot.endsWith("32") ? "i32" : "i64";
        });
      }
      return { size: alignment + align(size, alignment), alignment, slots };
    }
  }
}

/** Convert the bits of a variant payload to or from the joined slot. */
function cast(expr: string, from: Core, to: Core): string {
  if (from === to) return expr;
  if (from === "f32") return cast(`(i32.reinterpret_f32 ${expr})`, "i32", to);
  if (from === "f64") return cast(`(i64.reinterpret_f64 ${expr})`, "i64", to);
  if (to === "f32") return `(f32.reinterpret_i32 ${cast(expr, from, "i32")})`;
  if (to === "f64") return `(f64.reinterpret_i64 ${cast(expr, from, "i64")})`;
  return `(${to === "i32" ? "i32.wrap_i64" : "i64.extend_i32_u"} ${expr})`;
}

export function load(core: Core, size: number, signed = false) {
  return core + ".load" + (size < 4 ? size * 8 + (signed ? "_s" : "_u") : "");
}
export function store(core: Core, size: number) {
  return core + ".store" + (size < 4 ? size * 8 : "");
}

/** The same walk spills incoming slots to memory and fills outgoing slots from memory. */
export function transfer(types: Value[], direction: "spill" | "fill") {
  const { slots } = tuple(types);
  const fill = direction === "fill";
  function visit(type: Value, offset: number, index: number): string {
    function scalar(core: Core, size: number, i = index, at = offset) {
      const slot = slots[i]!;
      const addr = `offset=${at} (local.get $args)`;
      const signed = type.kind === "numeric" && type.name.startsWith("s");
      return fill
        ? `(local.set $s${i} ${cast(`(${load(core, size, signed)} ${addr})`, core, slot)})`
        : `(${store(core, size)} ${addr} ${cast(`(local.get ${i})`, slot, core)})`;
    }
    switch (type.kind) {
      case "flags":
        return layout(type)
          .slots.map((_, i) => scalar("i32", layout(type).alignment, index + i, offset + 4 * i))
          .join("");
      case "string":
      case "list":
        return scalar("i32", 4) + scalar("i32", 4, index + 1, offset + 4);
      case "tuple":
        return fields(type.items, offset, index);
      case "record":
        return fields(
          type.fields.map((f) => f.type),
          offset,
          index,
        );
      case "option":
      case "variant": {
        const arms = type.kind === "option" ? [undefined, type.some] : type.cases.map((c) => c.payload);
        return (
          scalar("i32", 1) +
          arms
            .map((arm, i) =>
              arm
                ? `(if (i32.eq (i32.load8_u offset=${offset} (local.get $args)) (i32.const ${i}))
          (then ${visit(arm, offset + layout(type).alignment, index + 1)}))`
                : "",
            )
            .join("")
        );
      }
      default:
        return scalar(layout(type).slots[0]!, layout(type).size);
    }
  }
  function fields(items: Value[], base: number, index: number): string {
    const { offsets } = tuple(items);
    return items
      .map((type, i) => {
        const code = visit(type, base + offsets[i]!, index);
        index += layout(type).slots.length;
        return code;
      })
      .join("\n");
  }
  return fields(types, 0, 0);
}
