// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Build a small core adapter. wasm-tools checks its imports against the actual, optimized program. */
import { VALUE_BRIDGE_PREFIX } from "../../shared/contracts/value-bridge-abi.js";
import { layout, MAX_FLAT_PARAMS, spill, tuple } from "./layout.js";
import { ARENA } from "./memory.js";
import { BRIDGE_IMPORTS, coreImport, ValueCode } from "./values.js";
import type { ComponentWorld } from "./world.js";

const allocate = (size: number) => `(call $alloc (i32.const ${size}) (i32.const 1))`;

export function adapterFor({ functions }: ComponentWorld) {
  const values = new ValueCode();
  const imports = [];
  const wrappers = [];
  let memory = false;
  for (const [i, { name, coreName, direct, params, result }] of functions.entries()) {
    const types = params.map(({ type }) => type);
    const input = tuple(types);
    const indirect = input.slots.length > MAX_FLAT_PARAMS;
    memory ||= indirect || !direct;
    const output = result && layout(result);
    const single = output?.slots.length === 1 ? output.slots[0] : undefined;
    const target = direct ? coreName : `${VALUE_BRIDGE_PREFIX}call_any_${coreName}`;
    imports.push(coreImport(target, "fn" + i, params.length + Number(!direct), !direct || !!result));
    const body = [];
    if (indirect) body.push("(local.set $args (local.get 0))");
    else if (!direct && input.size) {
      body.push(`(local.set $args ${allocate(input.size)})`, spill(types, input.slots));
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
    if (direct) body.push(result?.kind === "boolean" ? `(i32.trunc_f64_u ${call})` : call);
    else {
      body.push(`(local.set $v ${call})`, "(if (f64.ne (call $take_threw) (f64.const 0)) (then unreachable))");
      if (result && output) {
        body.push(
          `(local.set $out ${allocate(output.size)})`,
          `(call $write${values.id(result)} (local.get $out) (local.get $v))`,
        );
        body.push(single ? `(${single}.load${output.size === 1 ? "8_u" : ""} (local.get $out))` : "(local.get $out)");
      }
      body.push("(call $release (f64.const 0))");
    }
    if (indirect || !direct) body.push("(global.set $next (i32.const 8))");
    const signature = indirect ? "i32" : input.slots.join(" ");
    wrappers.push(`(func (export "${name.replace(/^%/, "")}") (param ${signature})
      ${output ? `(result ${single ?? "i32"})` : ""}
      (local $args i32) (local $out i32) (local $v f64)
      ${body.join("\n")})`);
  }
  if (functions.some((fn) => !fn.direct)) imports.push(BRIDGE_IMPORTS);
  if (memory) imports.push('(import "env" "memory" (memory 1))');
  return {
    memory,
    wat: ["(module", ...imports, memory ? ARENA : "", ...values.functions, ...wrappers, ")"].join("\n"),
  };
}
