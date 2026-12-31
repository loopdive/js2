// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Build a small core adapter. wasm-tools checks its imports against the actual, optimized program. */
import { VALUE_BRIDGE_PREFIX } from "../../shared/contracts/value-bridge-abi.js";
import type { ClockAdapter } from "./clocks.js";
import { sendChannel } from "./channels.js";
import { hostCalls, dropHandles } from "./imports.js";
import { layout, MAX_FLAT_PARAMS, transfer, tuple, load } from "./layout.js";
import { ARENA, COMPONENT_START, packageCore } from "./memory.js";
import { BRIDGE_IMPORTS, coreImport, ValueCode } from "./values.js";
import type { ComponentWorld } from "./world.js";

const allocate = (size: number) => `(call $alloc (i32.const ${size}) (i32.const 1))`;

export function adapterFor(
  { functions, imports: hosts, resources, guest, owners, jspi }: ComponentWorld,
  clock: ClockAdapter,
  binary: Uint8Array,
) {
  const bind = clock.imports.length > 0 || hosts.length > 0 || resources.some((r) => typeof r !== "string");
  // Direct scalar exports have exactly one flat slot per parameter.
  const memory = clock.date || functions.some((fn) => !fn.direct || fn.params.length > MAX_FLAT_PARAMS);
  const { binary: core, start } = packageCore(binary, memory, bind);
  const values = new ValueCode(guest, jspi);
  const imports = [...clock.imports];
  const host = hostCalls(hosts, values, imports, resources);
  const cleanup = dropHandles(resources, imports, guest, owners);
  const wrappers = [...clock.functions];
  if (start) {
    imports.push(coreImport(COMPONENT_START, "start", 0, false));
    wrappers.push(`(global $started (mut i32) (i32.const 0))
      (func $ensure (if (i32.eqz (global.get $started)) (then (global.set $started (i32.const 1)) (call $start))))`);
  }

  for (const [i, { name, coreName, direct, params, result, async }] of functions.entries()) {
    const types = params.map(({ type }) => type);
    const input = tuple(types);
    const indirect = input.slots.length > MAX_FLAT_PARAMS;

    const output = result && layout(result);
    const single = output?.slots.length === 1 ? output.slots[0] : undefined;
    const task = async && !jspi;
    const endpoint = task && result?.kind === "handle" ? resources[result.id] : undefined;
    const producer = endpoint && typeof endpoint !== "string" ? endpoint : undefined;
    const flatTask = task && output && output.slots.length <= MAX_FLAT_PARAMS;
    const target = direct ? coreName : `${VALUE_BRIDGE_PREFIX}call_any_${coreName}`;
    imports.push(coreImport(target, "fn" + i, params.length + Number(!direct), !direct || !!result));
    const body = start ? ["(call $ensure)"] : [];
    if (indirect) body.push("(local.set $args (local.get 0))");
    else if (!direct && input.size) {
      body.push(`(local.set $args ${allocate(input.size)})`, transfer(types, "spill"));
    }
    const args = params.map(({ type }, j) => {
      const ptr = `(i32.add (local.get $args) (i32.const ${input.offsets[j]}))`;
      if (!direct) return `(call $read${values.id(type)} ${ptr})`;
      const bool = type.kind === "boolean";
      const arg = indirect ? `(${bool ? "i32.load8_u" : "f64.load"} ${ptr})` : `(local.get ${j})`;
      return bool ? `(f64.convert_i32_u ${arg})` : arg;
    });
    if (!direct) args.unshift(`(f64.const ${params.length})`);
    const call = `(call $fn${i} ${args.join(" ")})`;
    const field = name.replace(/^%/, "");
    const external = (guest.size ? "objects#" : "") + field;
    if (direct) body.push(result?.kind === "boolean" ? `(i32.trunc_f64_u ${call})` : call);
    else {
      body.push(`(local.set $v ${call})`);
      body.push("(local.set $failed (call $take_threw))");
      if (async)
        body.push(
          `(if (f64.eq (local.get $failed) (f64.const 0)) (then
            (local.set $v (call $watch_task (local.get $v)))
            (loop $drive (if (f64.eq (call $completed (local.get $v))(f64.const 0))
              (then ${clock.alarm ? "(call $wait)(br $drive)" : "unreachable"})))
            (local.set $v (call $settle (local.get $v)))
            (local.set $failed (call $take_threw))))`,
        );
      const failure =
        result?.kind === "variant" && result.result
          ? `(local.set $v (call $failure (local.get $v) (f64.const ${Number(result.cases[1]?.payload?.kind === "string")})))`
          : "unreachable";
      body.push(`(if (f64.ne (local.get $failed) (f64.const 0)) (then ${failure}))`);
      if (producer) {
        wrappers.push(sendChannel(producer, i, imports, values));
        body.push(`(call $produce${i} (local.get $v))`, "i32.const 0");
      } else if (result && output) {
        body.push(
          `(local.set $out ${allocate(output.size)})`,
          `(call $write${values.id(result)} (local.get $out) (local.get $v))`,
        );
        if (flatTask)
          body.push(
            "(local.set $args (local.get $out))",
            transfer([result], "fill"),
            ...output.slots.map((_, j) => `local.get $s${j}`),
          );
        else
          body.push(
            single
              ? `(${load(single, output.size, result.kind === "numeric" && result.name.startsWith("s"))} (local.get $out))`
              : "(local.get $out)",
          );
      }
      if (task) {
        imports.push(
          `(import "[export]${guest.size ? "objects" : "$root"}" "[task-return]${field}" (func $return${i} ${output ? "(param " + (flatTask ? output.slots.join(" ") : "i32") + ")" : ""}))`,
        );
        if (!producer) body.push(`call $return${i}`, "i32.const 0");
        wrappers.push(
          `(func (export "[callback][async-lift]${external}") (param i32 i32 i32) (result i32) unreachable)`,
        );
      }
      if (cleanup) body.push("(call $cleanup)");
      body.push("(call $release (f64.const 0))");
    }
    if (indirect || !direct) body.push("(global.set $next (i32.const 8))");
    const signature = indirect ? "i32" : input.slots.join(" ");
    wrappers.push(`(func (export "${task ? "[async-lift]" : ""}${external}") (param ${signature})
      ${task ? "(result i32)" : output ? `(result ${single ?? "i32"})` : ""}
      (local $args i32) (local $out i32) (local $v f64) (local $failed f64)
      ${flatTask ? output.slots.map((slot, j) => `(local $s${j} ${slot})`).join(" ") : ""}
      ${body.join("\n")})`);
  }
  if (functions.some((fn) => !fn.direct)) imports.push(BRIDGE_IMPORTS);
  if (memory) imports.push('(import "env" "memory" (memory 1))');
  return {
    core,
    wat: ["(module", ...imports, memory ? ARENA : "", ...values.functions, host, cleanup, ...wrappers, ")"].join("\n"),
  };
}
