// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Canonical readable ends. A single item at a time bounds scratch space and honours backpressure. */
import { layout } from "./layout.js";
import type { ValueCode } from "./values.js";
import type { Channel } from "./types.js";

export function channelImport(c: Channel, op: string, local: string, signature: string) {
  return `(import "${c.module}" "[${c.kind}-${op}-${c.suffix}" (func $${local} ${signature}))`;
}

export function readChannel(c: Channel, i: number, imports: string[], values: ValueCode) {
  const stream = c.kind === "stream";
  imports.push(channelImport(c, "read", "readEnd" + i, `(param i32 i32 ${stream ? "i32" : ""})(result i32)`));
  // A read can deliver its last item and report closure together. Encode the final
  // handle as -2-h. Reserve -1 for a closed endpoint without a value.
  const read = `(call $read${values.id(c.element)} (local.get $p))`;
  return `(func $receive${i} (param $end i32)(result f64) (local $p i32) (local $status i32) (local $mark i32)
    (local.set $mark (global.get $next))
    (local.set $p (call $alloc (i32.const ${layout(c.element).size})(i32.const 1)))
    (local.set $status (call $readEnd${i} (local.get $end)(local.get $p)${stream ? "(i32.const 1)" : ""}))
    (global.set $next (local.get $mark))
    (if (i32.eq (local.get $status)(i32.const 1)) (then (return (f64.const -1))))
    (if ${stream ? "(i32.ne (i32.shr_u (local.get $status) (i32.const 4)) (i32.const 1))" : "(local.get $status)"} (then unreachable))
    (if (result f64) ${stream ? "(i32.eq (local.get $status) (i32.const 16))" : "(i32.const 0)"}
      (then ${read})(else (f64.sub (f64.const -2) ${read}))))`;
}

/** Return the readable end before the first blocking write so the caller can start reading. */
export function sendChannel(c: Channel, i: number, imports: string[], values: ValueCode) {
  const stream = c.kind === "stream";
  imports.push(
    channelImport(c, "new", "new" + i, "(result i64)"),
    channelImport(c, "write", "writeEnd" + i, `(param i32 i32 ${stream ? "i32" : ""})(result i32)`),
    channelImport(c, "drop-writable", "close" + i, "(param i32)"),
  );
  return `(func $produce${i} (param $source f64) (local $pair i64) (local $writer i32) (local $p i32)
    (local $saved f64)(local $item f64)(local $mark i32)(local $status i32)
    (local.set $pair (call $new${i}))
    (local.set $writer (i32.wrap_i64 (i64.shr_u (local.get $pair)(i64.const 32))))
    (call $return${i} (i32.wrap_i64 (local.get $pair)))
    (local.set $mark (global.get $next))
    (local.set $saved (call $mark))
    (block $done (loop $more
      (local.set $item (call $next_item (local.get $source)))
      ${stream ? "(br_if $done (f64.eq (call $kind (local.get $item)) (f64.const 0)))" : ""}
      (local.set $p (call $alloc (i32.const ${layout(c.element).size})(i32.const 1)))
      (call $write${values.id(c.element)} (local.get $p)(local.get $item))
      (local.set $status (call $writeEnd${i} (local.get $writer)(local.get $p)${stream ? "(i32.const 1)" : ""}))
      (call $release (local.get $saved))
      (global.set $next (local.get $mark))
      ${stream ? "(br_if $more (i32.eq (local.get $status)(i32.const 16)))" : ""}))
    (call $close${i} (local.get $writer)))`;
}
