// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Adapt the embedder's millisecond clocks and alarm to WASI Preview 2. */
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../shared/contracts/host-time.js";
import { RESUME } from "../../shared/contracts/value-bridge-abi.js";
import { coreImport } from "./values.js";

const poll = "wasi:io/poll@0.2.0";
const mono = "wasi:clocks/monotonic-clock@0.2.0";
const wall = "wasi:clocks/wall-clock@0.2.0";
const clocks = [EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_CLOCK, EMBEDDER_WAKE];

export function isClock(module: string, name: string) {
  return clocks.some((clock) => clock.module === module && clock.name === name);
}

export function clockAdapter(names: Set<string>) {
  const alarm = names.has(EMBEDDER_WAKE.name);
  const monotonic = alarm || names.has(EMBEDDER_MONOTONIC_CLOCK.name);
  const date = names.has(EMBEDDER_CLOCK.name);
  const imports: string[] = [];
  const functions: string[] = [];
  const interfaces: string[] = [];
  const deps: string[] = [];
  if (monotonic) {
    interfaces.push(mono);
    deps.push(`interface monotonic-clock {
      ${
        alarm
          ? `use ${poll}.{pollable};
      subscribe-instant: func(when: u64) -> pollable;`
          : ""
      }
      now: func() -> u64;
    }`);
    imports.push(`(import "${mono}" "now" (func $now (result i64)))`);
    functions.push(`(func (export "${EMBEDDER_MONOTONIC_CLOCK.name}") (result f64)
      (f64.div (f64.convert_i64_u (call $now)) (f64.const 1000000)))`);
  }
  if (date) {
    interfaces.push(wall);
    deps.push(`interface wall-clock {
      record datetime { seconds: u64, nanoseconds: u32 }
      now: func() -> datetime;
    }`);
    imports.push(`(import "${wall}" "now" (func $wall (param i32)))`);
    functions.push(`(func (export "${EMBEDDER_CLOCK.name}") (result f64) (local $mark i32)(local $p i32)
      (local.set $mark (global.get $next))
      (call $wall (local.tee $p (call $alloc (i32.const 16)(i32.const 1))))
      (global.set $next (local.get $mark))
      (f64.add (f64.mul (f64.convert_i64_u (i64.load (local.get $p))) (f64.const 1000))
        (f64.div (f64.convert_i32_u (i32.load offset=8 (local.get $p))) (f64.const 1000000))))`);
  }
  if (alarm) {
    interfaces.unshift(poll);
    imports.push(
      `(import "${mono}" "subscribe-instant" (func $subscribe (param i64)(result i32)))
      (import "${poll}" "[method]pollable.block" (func $block (param i32)))
      (import "${poll}" "[resource-drop]pollable" (func $dispose (param i32)))`,
      coreImport(RESUME, "resume", 0, false),
    );
    // The realm replaces its alarm on every rest, including Infinity to cancel.
    // Wait outside the GC module and drop the pollable before running user code.
    functions.push(`(global $deadline (mut i64) (i64.const -1))
      (func (export "${EMBEDDER_WAKE.name}") (param $ms f64)
        (global.set $deadline (if (result i64) (f64.lt (local.get $ms)(f64.const inf))
          (then (i64.add (call $now) (i64.trunc_sat_f64_u (f64.ceil (f64.mul (local.get $ms)(f64.const 1000000))))))
          (else (i64.const -1)))))
      (func $wait (local $p i32)
        (if (i64.eq (global.get $deadline)(i64.const -1)) (then unreachable))
        (local.set $p (call $subscribe (global.get $deadline)))
        (global.set $deadline (i64.const -1))
        (call $block (local.get $p))
        (call $dispose (local.get $p))
        (call $resume))`);
  }
  function wit(source: string) {
    if (!interfaces.length) return source;
    const uses = interfaces.map((i) => "  import " + i + ";").join("\n");
    return (
      source.replace("{\n", "{\n" + uses + "\n") +
      "\npackage wasi:clocks@0.2.0 {\n  " +
      deps.join("\n  ") +
      "\n}\n" +
      (alarm ? "\npackage wasi:io@0.2.0 {\n  interface poll { resource pollable { block: func(); } }\n}\n" : "")
    );
  }
  return { wit, alarm, date, imports, functions };
}
export type ClockAdapter = ReturnType<typeof clockAdapter>;

/** A linked application and its providers share the same WASI clocks, including
 * the pollable resource identity. Forward only the interfaces actually used.
 */
export function forwardClocks(worlds: string[], declarations: string[], args: string[]) {
  const used = (name: string) => worlds.some((w) => w.includes("import " + name + ";"));
  function forward(name: string, id: string, fields: string) {
    declarations.push(`(import "${name}" (instance $clock${id} ${fields}))`);
    args.push(`(with "${name}" (instance $clock${id}))`);
  }
  if (used(mono)) {
    let subscription = "";
    if (used(poll)) {
      forward(
        poll,
        "Poll",
        `(export "pollable" (type (sub resource)))
        (type (borrow 0)) (type (func (param "self" 1)))
        (export "[method]pollable.block" (func (type 2)))`,
      );
      declarations.push('(alias export $clockPoll "pollable" (type $pollable))');
      subscription = `(alias outer 1 $pollable (type))
        (export "pollable" (type (eq 0))) (type (own 1))
        (type (func (param "when" u64) (result 2)))
        (export "subscribe-instant" (func (type 3)))`;
    }
    forward(
      mono,
      "Mono",
      `${subscription}
      (type $now (func (result u64))) (export "now" (func (type $now)))`,
    );
  }
  if (used(wall))
    forward(
      wall,
      "Wall",
      `(type (record (field "seconds" u64) (field "nanoseconds" u32)))
    (export "datetime" (type (eq 0)))
    (type (func (result 1))) (export "now" (func (type 2)))`,
    );
}
