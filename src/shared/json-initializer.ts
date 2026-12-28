// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Evaluating a literal keeps its elements live until the container is built.
// Charge nested entries to the same budget as the outer array or object.
import { jsonKey, jsonPrimitive } from "./contracts/typed-module.js";

const LIMIT = 256;
type Expression = { text: string; entries: number };
type Part = { call: string; length: number };

// A constant null needs no live temporary. Keep the reservation itself
// bounded too. Beyond this limit, DefineField creates the own data properties
// on the array returned by super in blocks, without invoking inherited setters.
const MAX_NULLS = 16384;
const BLOCK = 32;
const reserveArray = `class __cjs_target { constructor(array) { return array; } }
function __cjs_reserve(length) {
  const out = [];
  for (let n = 0; n < length; n += ${BLOCK}) {
    class Block extends __cjs_target {
      ${Array.from({ length: BLOCK }, (_, i) => `[n + ${i}];`).join(" ")}
    }
    new Block(out);
  }
  out.length = length;
  return out;
}
`;
const copy = `function __cjs_copy(out, start, part) {
  for (let i = 0; i < part.length; i++) out[start + i] = part[i];
}
`;

class Initializer {
  readonly helpers: string[] = [];
  private readonly arrays = new Map<number, string>();

  private helper(body: string, parameter = ""): string {
    const name = "__cjs_part_" + this.helpers.length;
    this.helpers.push(`function ${name}(${parameter}) { ${body} }\n`);
    return `${name}(${parameter})`;
  }

  private call(text: string): string {
    return this.helper(`return ${text};`);
  }

  private empty(length: number): string {
    const known = this.arrays.get(length);
    if (known) return known;
    if (this.arrays.size === 0) this.helpers.push(copy);
    if (length > MAX_NULLS && !this.helpers.includes(reserveArray)) this.helpers.push(reserveArray);
    const make = length > MAX_NULLS ? `__cjs_reserve(${length})` : this.call(`[${"null,".repeat(length)}]`);
    this.arrays.set(length, make);
    return make;
  }

  /** Groups of array writes share one destination, even across several levels. */
  private join(parts: Part[], array: boolean): Expression {
    let length = 0;
    let calls = parts.map((part) => {
      if (!array) return part.call;
      const call = `__cjs_copy(out, ${length}, ${part.call});`;
      length += part.length;
      return call;
    });
    const spread = (group: string[]) => this.call(`{...${group.join(",...")}}`);
    while (calls.length > LIMIT) {
      const next = [];
      for (let i = 0; i < calls.length; i += LIMIT) {
        const group = calls.slice(i, i + LIMIT);
        next.push(array ? this.helper(group.join("\n"), "out") + ";" : spread(group));
      }
      calls = next;
    }
    const text = array
      ? this.helper(`const out = ${this.empty(length)};\n${calls.join("\n")}\nreturn out;`)
      : spread(calls);
    return { text, entries: 0 };
  }

  private literal(value: object, written: ReadonlyMap<object, Expression>): Expression {
    const array = Array.isArray(value);
    const parts: Part[] = [];
    const items: string[] = [];
    const literal = () => (array ? `[${items.join(",")}]` : `{${items.join(",")}}`);
    const save = () => parts.push({ call: this.call(literal()), length: items.length });
    let entries = 0;
    for (const [key, child] of Object.entries(value)) {
      let item = isContainer(child) ? written.get(child)! : { text: jsonPrimitive(child), entries: 0 };
      // A child at the limit needs its own function even as the only item.
      if (item.entries === LIMIT) item = { text: this.call(item.text), entries: 0 };
      if (entries + item.entries + 1 > LIMIT) {
        save();
        items.length = 0;
        entries = 0;
      }
      items.push(array ? item.text : jsonKey(key) + ":" + item.text);
      entries += item.entries + 1;
    }
    if (parts.length === 0) return { text: literal(), entries };
    save();
    return this.join(parts, array);
  }

  /** Emit children first without recursing on the depth of a file. */
  expression(value: unknown): string {
    if (!isContainer(value)) return jsonPrimitive(value);
    const containers = [value];
    for (const parent of containers)
      for (const child of Object.values(parent)) if (isContainer(child)) containers.push(child);
    const written = new Map<object, Expression>();
    for (const node of containers.reverse()) written.set(node, this.literal(node, written));
    return written.get(value)!.text;
  }
}

const isContainer = (value: unknown): value is object => value !== null && typeof value === "object";

/** Serialize the parsed value so duplicate keys cannot hide an oversized literal. Invalid JSON throws at load time. */
export function jsonInitializer(text: string): { helpers: string; value: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { helpers: "", value: `JSON.parse(${JSON.stringify(text)})` };
  }
  const writer = new Initializer();
  const value = writer.expression(data);
  return { helpers: writer.helpers.join(""), value };
}
