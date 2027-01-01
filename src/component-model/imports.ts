// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Lower typed imports. A multi-slot return goes to the last argument supplied by the caller. */
import { layout, MAX_FLAT_PARAMS, store, transfer, tuple } from "./layout.js";
import type { ValueCode } from "./values.js";
import { readChannel, channelImport } from "./channels.js";
import type { BoundaryFunction, ComponentWorld } from "./world.js";

export function hostCalls(
  hosts: BoundaryFunction[],
  values: ValueCode,
  imports: string[],
  resources: ComponentWorld["resources"],
) {
  const dispatch: string[] = [];
  const readers = resources.map((r, i) => {
    if (typeof r === "string") return "";
    dispatch.push(
      `(if (f64.eq (local.get 0) (f64.const ${-1 - i})) (then (return (call $receive${i} (i32.trunc_f64_u (local.get 1))))))`,
    );
    return readChannel(r, i, imports, values);
  });
  if (!hosts.length && !dispatch.length) return "";
  const calls = hosts.map(({ name, params, group, result }, i) => {
    const types = params.map((p) => p.type);
    const input = tuple(types);
    const indirect = input.slots.length > MAX_FLAT_PARAMS;
    const output = result && layout(result);
    const single = output?.slots.length === 1 ? output.slots[0] : undefined;
    const slots = indirect ? ["i32"] : input.slots;
    const signature = [...slots, ...(output && !single ? ["i32"] : [])].join(" ");
    imports.push(
      `(import "${group?.replace(/^%/, "") ?? "$root"}" "${name.replace(/^%/, "")}" (func $import${i} (param ${signature}) ${single ? "(result " + single + ")" : ""}))`,
    );
    const args = indirect ? "(local.get $args)" : slots.map((_, j) => `(local.get $s${j})`).join(" ");
    const call = `(call $import${i} ${args} ${output && !single ? "(local.get $out)" : ""})`;
    const body = [
      "(local.set $mark (global.get $next))",
      `(local.set $args (call $alloc (i32.const ${input.size}) (i32.const 1)))`,
      ...types.map(
        (type, j) => `(call $write${values.id(type)} (i32.add (local.get $args) (i32.const ${input.offsets[j]}))
        (call $at (local.get $list) (f64.const ${j})))`,
      ),
      indirect ? "" : transfer(types, "fill"),
      output ? `(local.set $out (call $alloc (i32.const ${output.size}) (i32.const 1)))` : "",
      output && single ? `(${store(single, output.size)} (local.get $out) ${call})` : call,
      result ? `(call $read${values.id(result)} (local.get $out))` : "(call $from_undefined)",
      "(global.set $next (local.get $mark))",
    ];
    dispatch.push(`(if (f64.eq (local.get 0) (f64.const ${i})) (then (return (call $host${i} (local.get 1)))))`);
    return `(func $host${i} (param $list f64) (result f64) (local $mark i32) (local $args i32) (local $out i32)
      ${slots.map((s, j) => `(local $s${j} ${s})`).join(" ")}
      ${body.join("\n")})`;
  });
  return (
    readers.join("") +
    calls.join("\n") +
    `(func (export "invoke") (param f64 f64) (result f64) ${dispatch.join("\n")} unreachable)`
  );
}

export function dropHandles(
  resources: ComponentWorld["resources"],
  imports: string[],
  guest: ReadonlySet<string>,
  owners: ReadonlyMap<string, string>,
) {
  if (!resources.length) return "";
  const destructors: string[] = [];
  const drops = resources.map((name, i) => {
    if (typeof name !== "string") imports.push(channelImport(name, "drop-readable", "drop" + i, "(param i32)"));
    else if (guest.has(name)) {
      const key = name.replace(/^%/, "");
      imports.push(`(import "[export]objects" "[resource-new]${key}" (func $newResource${i} (param i32)(result i32)))
        (import "[export]objects" "[resource-rep]${key}" (func $rep${i} (param i32)(result i32)))
        (import "[export]objects" "[resource-drop]${key}" (func $drop${i} (param i32)))`);
      destructors.push(
        `(func (export "objects#[dtor]${key}")(param i32)(call $destroy (f64.convert_i32_u (local.get 0))))`,
      );
      return "";
    } else
      imports.push(
        `(import "${owners.get(name)?.replace(/^%/, "") ?? "$root"}" "[resource-drop]${name.replace(/^%/, "")}" (func $drop${i} (param i32)))`,
      );
    return `(if (i64.eq (i64.shr_u (local.get $token) (i64.const 32)) (i64.const ${i}))
      (then (call $drop${i} (i32.wrap_i64 (local.get $token)))))`;
  });
  return (
    destructors.join("\n") +
    `(func $cleanup (local $token i64) (loop $more
    (local.set $token (i64.trunc_f64_s (call $remaining)))
    (if (i64.lt_s (local.get $token) (i64.const 0)) (then return))
    ${drops.join("\n")} (br $more)))`
  );
}
