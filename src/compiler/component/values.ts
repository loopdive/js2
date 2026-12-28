// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Canonical memory ↔ the IR value bridge's numeric handles. No host calls. */
import { VALUE_BRIDGE_PREFIX as B, VALUE_KIND, VALUES_END } from "../../shared/contracts/value-bridge-abi.js";
import { layout, tuple, load, store } from "./layout.js";
import { UTF8 } from "./utf8.js";
import type { Value } from "./types.js";

export function coreImport(name: string, local: string, count: number, result = true): string {
  return `(import "__main_module__" "${name}" (func $${local} (param ${"f64 ".repeat(count)}) ${result ? "(result f64)" : ""}))`;
}

// wit-component drops unreferenced imports and helpers when linking the adapter.
export const BRIDGE_IMPORTS = [
  ...["from_null", "from_undefined", "array", "object", "text_end", "take_threw"].map((n) => coreImport(B + n, n, 0)),
  ...["from_boolean", "from_number", "kind", "number", "count", "text_open", "text_unit"].map((n) =>
    coreImport(B + n, n, 1),
  ),
  ...["get", "at"].map((n) => coreImport(B + n, n, 2)),
  ...["low", "high", "watch_task", "completed", "settle", "next_item", "char", "codepoint"].map((n) =>
    coreImport(B + n, n, 1),
  ),
  coreImport(B + "wide", "wide", 2),
  coreImport(B + "failure", "failure", 2),
  coreImport(B + "acquire", "acquire", 3),
  coreImport(B + "transfer", "transfer", 3),
  coreImport(B + "publish", "publish", 1),
  coreImport(B + "lookup", "lookup", 1),
  coreImport(B + "destroy", "destroy", 1, false),
  coreImport(B + "mark", "mark", 0),
  coreImport(B + "remaining", "remaining", 0),
  coreImport(VALUES_END, "release", 1, false),
  coreImport(B + "text_start", "text_start", 1, false),
  coreImport(B + "text_put", "text_put", 2, false),
  coreImport(B + "push", "push", 2, false),
  coreImport(B + "set", "set", 3, false),
].join("\n");

const at = (offset: number) => `(i32.add (local.get $p) (i32.const ${offset}))`;
const index = "(f64.convert_i32_u (local.get $i))";
const each = (body: string) => `
  (local.set $i (i32.const 0))
  (block $end (loop $more
    (br_if $end (i32.ge_u (local.get $i) (local.get $n)))
    ${body}
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br $more)))`;

function bridgeKind(type: Value) {
  switch (type.kind) {
    case "char":
    case "enum":
      return "string";
    case "numeric":
      return type.name.endsWith("64") ? "bigint" : "number";
    case "tuple":
    case "list":
      return "array";
    case "handle":
    case "flags":
    case "record":
    case "variant":
      return "object";
    default:
      return type.kind;
  }
}

/** One reader and writer per value shape. A list invokes the element functions in a loop. */
export class ValueCode {
  constructor(
    private readonly guest: ReadonlySet<string>,
    private readonly utf8: boolean,
  ) {}
  readonly functions: string[] = [];
  private readonly names = new Map<Value | string, number>();

  private key(key: string) {
    const name = "key:" + key;
    let id = this.names.get(name);
    if (id === undefined) {
      id = this.names.size;
      this.names.set(name, id);
      const put = key.split("").map((c, i) => `(call $text_put (f64.const ${i}) (f64.const ${c.charCodeAt(0)}))`);
      this.functions.push(`(func $key${id} (result f64)
        (call $text_start (f64.const ${key.length})) ${put.join(" ")} (call $text_end))`);
    }
    return `(call $key${id})`;
  }

  id(type: Value): number {
    const known = this.names.get(type);
    if (known !== undefined) return known;
    const id = this.names.size;
    this.names.set(type, id);
    const [read, write] = this.bodies(type);
    const kind = bridgeKind(type);
    const check =
      kind === "option"
        ? ""
        : `(if (f64.ne (call $kind (local.get $v)) (f64.const ${VALUE_KIND[kind]})) (then unreachable))`;
    const locals = "(local $i i32) (local $n i32) (local $data i32)";
    this.functions.push(`
      (func $read${id} (param $p i32) (result f64) (local $v f64) ${locals} ${read})
      (func $write${id} (param $p i32) (param $v f64) ${locals} ${check} ${write})`);
    return id;
  }

  private bodies(type: Value): [string, string] {
    switch (type.kind) {
      case "char":
        return [
          "(call $char (f64.convert_i32_u (i32.load (local.get $p))))",
          "(i32.store (local.get $p) (i32.trunc_f64_u (call $codepoint (local.get $v))))",
        ];
      case "flags": {
        const read = ["(local.set $v (call $object))"];
        const write = [`(memory.fill (local.get $p) (i32.const 0) (i32.const ${layout(type).size}))`];
        for (const [i, field] of type.fields.entries()) {
          const ptr = at(Math.floor(i / 8));
          const mask = 1 << (i % 8);
          const key = this.key(field.key);
          const byte = `(i32.load8_u ${ptr})`;
          read.push(
            `(call $set (local.get $v) ${key} (call $from_boolean (f64.convert_i32_u (i32.and ${byte} (i32.const ${mask})))))`,
          );
          const bit = `(call $number (call $get (local.get $v) ${key}))`;
          write.push(
            `(i32.store8 ${ptr} (i32.or ${byte} (select (i32.const ${mask})(i32.const 0)(f64.eq ${bit} (f64.const 1)))))`,
          );
        }
        return [read.join(" ") + " (local.get $v)", write.join(" ")];
      }
      case "numeric": {
        const { size, slots } = layout(type);
        const signed = type.name.startsWith("s");
        const core = slots[0]!;
        if (core === "i64")
          return [
            `(call $wide (f64.convert_i32_${signed ? "s" : "u"} (i32.load offset=4 (local.get $p))) (f64.convert_i32_u (i32.load (local.get $p))))`,
            `(i32.store (local.get $p) (i32.trunc_f64_u (call $low (local.get $v))))
           (i32.store offset=4 (local.get $p) (i32.trunc_f64_u (call $high (local.get $v))))`,
          ];
        const lift = core === "f32" ? "f64.promote_f32" : signed ? "f64.convert_i32_s" : "f64.convert_i32_u";
        const lower = core === "f32" ? "f32.demote_f64" : signed ? "i32.trunc_f64_s" : "i32.trunc_f64_u";
        return [
          `(call $from_number (${lift} (${load(core, size, signed)} (local.get $p))))`,
          `(${store(core, size)} (local.get $p) (${lower} (call $number (local.get $v))))`,
        ];
      }
      case "handle": {
        if (this.guest.has(type.name)) {
          const handle = "(i32.load (local.get $p))";
          const rep = type.borrow ? handle : `(call $rep${type.id} ${handle})`;
          return [
            `(call $lookup (f64.convert_i32_u ${rep})) ${type.borrow ? "" : "(call $drop" + type.id + " " + handle + ")"}`,
            `(i32.store (local.get $p) (call $newResource${type.id} (i32.trunc_f64_u (call $publish (local.get $v)))))`,
          ];
        }
        const id = `(f64.const ${type.id})`,
          borrow = `(f64.const ${Number(type.borrow)})`;
        return [
          `(call $acquire ${id} (f64.convert_i32_u (i32.load (local.get $p))) ${borrow})`,
          `(i32.store (local.get $p) (i32.trunc_f64_u (call $transfer (local.get $v) ${id} ${borrow})))`,
        ];
      }
      case "tuple": {
        const { offsets } = tuple(type.items);
        const read = ["(local.set $v (call $array))"];
        const write = [
          `(if (f64.ne (call $count (local.get $v)) (f64.const ${type.items.length})) (then unreachable))`,
        ];
        type.items.forEach((item, i) => {
          const ptr = at(offsets[i]!);
          const id = this.id(item);
          read.push(`(call $push (local.get $v) (call $read${id} ${ptr}))`);
          write.push(`(call $write${id} ${ptr} (call $at (local.get $v) (f64.const ${i})))`);
        });
        return [read.join(" ") + " (local.get $v)", write.join(" ")];
      }

      case "number":
        return [
          "(call $from_number (f64.load (local.get $p)))",
          "(f64.store (local.get $p) (call $number (local.get $v)))",
        ];
      case "boolean":
        return [
          "(call $from_boolean (f64.convert_i32_u (i32.load8_u (local.get $p))))",
          "(i32.store8 (local.get $p) (i32.trunc_f64_u (call $number (local.get $v))))",
        ];
      case "option": {
        const id = this.id(type.some);
        const payload = at(layout(type.some).alignment);
        return [
          `(if (result f64) (i32.load8_u (local.get $p))
            (then (call $read${id} ${payload})) (else (call $from_${type.none})))`,
          `(if (f64.eq (call $kind (local.get $v)) (f64.const ${VALUE_KIND[type.none]}))
            (then (i32.store8 (local.get $p) (i32.const 0)))
            (else (i32.store8 (local.get $p) (i32.const 1)) (call $write${id} ${payload} (local.get $v))))`,
        ];
      }
      case "enum":
      case "variant": {
        const payload = at(layout(type).alignment);
        const enumeration = type.kind === "enum";
        const tagKey = enumeration ? "" : this.key("tag");
        const valKey = enumeration ? "" : this.key("val");
        const read = enumeration ? [] : ["(local.set $v (call $object))"];
        const tag = enumeration ? "(local.get $v)" : `(call $get (local.get $v) ${tagKey})`;
        const write = [`(local.set $n (i32.trunc_f64_u (call $text_open ${tag})))`];
        for (const [i, arm] of type.cases.entries()) {
          const id = arm.payload && this.id(arm.payload);
          if (enumeration)
            read.push(
              `(if (i32.eq (i32.load8_u (local.get $p)) (i32.const ${i})) (then (return ${this.key(arm.tag)})))`,
            );
          else
            read.push(`(if (i32.eq (i32.load8_u (local.get $p)) (i32.const ${i})) (then
            (call $set (local.get $v) ${tagKey} ${this.key(arm.tag)})
            ${id === undefined ? "" : `(call $set (local.get $v) ${valKey} (call $read${id} ${payload}))`}
            (return (local.get $v))))`);
          const match = arm.tag
            .split("")
            .reduce(
              (test, c, j) =>
                `(i32.and ${test} (f64.eq (call $text_unit (f64.const ${j})) (f64.const ${c.charCodeAt(0)})))`,
              `(i32.eq (local.get $n) (i32.const ${arm.tag.length}))`,
            );
          write.push(`(if ${match} (then
            (i32.store8 (local.get $p) (i32.const ${i}))
            ${id === undefined ? "" : `(call $write${id} ${payload} (call $get (local.get $v) ${valKey}))`}
            (return)))`);
        }
        return [read.join("\n") + " unreachable", write.join("\n") + " unreachable"];
      }
      case "record": {
        const { offsets } = tuple(type.fields.map((field) => field.type));
        const read = ["(local.set $v (call $object))"];
        const write = [];
        for (const [i, field] of type.fields.entries()) {
          const key = this.key(field.key);
          const id = this.id(field.type);
          const ptr = at(offsets[i]!);
          read.push(`(call $set (local.get $v) ${key} (call $read${id} ${ptr}))`);
          write.push(`(call $write${id} ${ptr} (call $get (local.get $v) ${key}))`);
        }
        return [read.join("\n") + " (local.get $v)", write.join("\n")];
      }
      case "list":
      case "string": {
        if (type.kind === "string" && this.utf8) {
          if (!this.functions.includes(UTF8)) this.functions.push(UTF8);
          return ["(call $decode (local.get $p))", "(call $encode (local.get $p) (local.get $v))"];
        }
        // Canonical UTF-16 counts code units, exactly what text_start and text_open use.
        const string = type.kind === "string";
        const stride = string ? 2 : layout(type.element).size;
        const id = string ? undefined : this.id(type.element);
        const ptr = `(i32.add (local.get $data) (i32.mul (local.get $i) (i32.const ${stride})))`;
        const from = string
          ? `(call $text_put ${index} (f64.convert_i32_u (i32.load16_u ${ptr})))`
          : `(call $push (local.get $v) (call $read${id} ${ptr}))`;
        const to = string
          ? `(i32.store16 ${ptr} (i32.trunc_f64_u (call $text_unit ${index})))`
          : `(call $write${id} ${ptr} (call $at (local.get $v) ${index}))`;
        return [
          `(local.set $data (i32.load (local.get $p)))
          (local.set $n (i32.load offset=4 (local.get $p)))
          ${string ? "(call $text_start (f64.convert_i32_u (local.get $n)))" : "(local.set $v (call $array))"}
          ${each(from)}
          ${string ? "(call $text_end)" : "(local.get $v)"}`,
          `(local.set $n (i32.trunc_f64_u (call $${string ? "text_open" : "count"} (local.get $v))))
          (local.set $data (call $alloc (local.get $n) (i32.const ${stride})))
          (i32.store (local.get $p) (local.get $data))
          (i32.store offset=4 (local.get $p) (local.get $n))
          ${each(to)}`,
        ];
      }
    }
  }
}
