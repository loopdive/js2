// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Link a Preview 1 command to the async WASI 0.3 interfaces it uses. */
import { WasmEncoder } from "../../../emit/encoder.js";
import { readU32 } from "../../../emit/wasm-sections.js";
import { HOST_CALL_PARAMETERS, hostParameterType } from "../../../shared/contracts/system-calls.js";
import type { Preview3Version } from "../../../shared/contracts/wasi-version.js";
import { CALLS_WAT } from "./calls.js";
import { BUILTINS, INTERFACES, type Interface } from "./interfaces.js";

const PREVIEW1 = "wasi_snapshot_preview1";

/** Only the calls implemented by the adapter. Use the same parameter types as the command emitter. */
const CALLS = {
  fd_read: HOST_CALL_PARAMETERS.fd_read,
  fd_write: HOST_CALL_PARAMETERS.fd_write,
  fd_pread: HOST_CALL_PARAMETERS.fd_pread,
  fd_pwrite: HOST_CALL_PARAMETERS.fd_pwrite,
  fd_close: HOST_CALL_PARAMETERS.fd_close,
  fd_fdstat_set_flags: ["i32", "i32"],
  path_open: HOST_CALL_PARAMETERS.path_open,
  poll_oneoff: HOST_CALL_PARAMETERS.poll_oneoff,
  clock_time_get: ["i32", "i64", "i32"],
  random_get: ["i32", "i32"],
  environ_sizes_get: HOST_CALL_PARAMETERS.environ_sizes_get,
  environ_get: HOST_CALL_PARAMETERS.environ_get,
  proc_exit: ["i32"],
  args_sizes_get: HOST_CALL_PARAMETERS.args_sizes_get,
  args_get: HOST_CALL_PARAMETERS.args_get,
  fd_prestat_get: HOST_CALL_PARAMETERS.fd_prestat_get,
  fd_prestat_dir_name: HOST_CALL_PARAMETERS.fd_prestat_dir_name,
  path_filestat_get: HOST_CALL_PARAMETERS.path_filestat_get,
} as const;

type Call = keyof typeof CALLS;
const signature = (name: Call) =>
  `(param ${CALLS[name].map(hostParameterType).join(" ")})${name === "proc_exit" ? "" : " (result i32)"}`;

export async function preview3Command(
  program: Uint8Array,
  parse: typeof import("@bytecodealliance/jco").parse,
  version: Preview3Version,
) {
  const component = await parse(componentText(importedCalls(program), version));
  return withProgram(component, program);
}

function importedCalls(program: Uint8Array) {
  const module = new WebAssembly.Module(program as BufferSource);
  const exported = new Set(WebAssembly.Module.exports(module).map(({ name }) => name));
  for (const name of ["_start", "memory"])
    if (!exported.has(name)) throw new Error(`not a WASI command: the program does not export \`${name}\``);
  return WebAssembly.Module.imports(module).map(({ module: from, name, kind }) => {
    if (from !== PREVIEW1 || kind !== "function" || !Object.hasOwn(CALLS, name))
      throw new Error(`no WASI 0.3 answer for the import ${from}.${name}`);
    return name as Call;
  });
}

function componentText(calls: Call[], version: Preview3Version) {
  const names = [...new Set(calls)];
  const isNeeded = ({ neededBy }: Interface) => names.some((name) => neededBy.includes(name));
  const needed = INTERFACES.filter(isNeeded);
  const absent = INTERFACES.filter((entry) => !isNeeded(entry)).flatMap(({ functions }) => Object.entries(functions));
  const provided = [
    ...Object.entries(BUILTINS),
    ...needed.flatMap(({ functions }) => Object.entries(functions).map(([name, { canon }]) => [name, canon])),
  ];
  return `(component
  ${needed
    .map(({ imports }) => imports)
    .join("")
    .replaceAll("@VERSION", "@" + version)}
  (type $bytes (stream u8))

  (core module $own-memory
    (memory $own (export "memory") 3)
    (global $end (mut i32) (i32.const 131072))
    ;; What came before the last \`keep\` stays.
    (global $kept (mut i32) (i32.const 131072))
    (func (export "keep") (global.set $kept (global.get $end)))
    (func (export "free") (global.set $end (global.get $kept)))
    ;; Only ever asked for something new.
    (func (export "realloc") (param $old i32) (param $old-size i32) (param $align i32) (param $size i32) (result i32)
      (local $at i32)
      (local.set $at
        (i32.and (i32.add (global.get $end) (i32.sub (local.get $align) (i32.const 1)))
          (i32.sub (i32.const 0) (local.get $align))))
      (global.set $end (i32.add (local.get $at) (local.get $size)))
      (block $fits
        (br_if $fits (i32.le_u (global.get $end) (i32.shl (memory.size) (i32.const 16))))
        (br_if $fits
          (i32.ne (i32.const -1)
            (memory.grow
              (i32.sub (i32.shr_u (i32.add (global.get $end) (i32.const 65535)) (i32.const 16)) (memory.size)))))
        (unreachable))
      (local.get $at)))
  (core instance $own-instance (instantiate $own-memory))
  (alias core export $own-instance "memory" (core memory $own))
  (alias core export $own-instance "realloc" (core func $realloc))

  ;; The program needs its calls before its memory exists, and the calls need that memory: they go through a table.
  (core module $late-calls
    (table (export "table") ${names.length} funcref)
    ${names.map(lateCall).join("\n    ")})
  (core instance $late (instantiate $late-calls))

  (core module $program
    ${calls.map((name) => `(import "${PREVIEW1}" "${name}" (func ${signature(name)}))`).join("\n    ")}
    (memory (export "memory") 0)
    (func (export "_start")))
  (core instance $program-instance (instantiate $program (with "${PREVIEW1}" (instance $late))))
  (alias core export $program-instance "memory" (core memory $program-memory))

  ${provided.map(([name, canon]) => `(core func $host:${name} (canon ${canon}))`).join("\n  ")}
  ;; What this program cannot ask for.
  (core module $absent
    ${absent.map(([name, { type }]) => `(func (export "${name}") ${type} unreachable)`).join("\n    ")})
  (core instance $absent-instance (instantiate $absent))
  ${absent.map(([name]) => `(alias core export $absent-instance "${name}" (core func $host:${name}))`).join("\n  ")}

  (core module $calls
    (import "calls" "table" (table ${names.length} funcref))
    ${CALLS_WAT}
    (elem (i32.const 0) func ${names.map((name) => "$" + name).join(" ")}))
  (core instance $calls-instance (instantiate $calls
    (with "host" (instance
      ${[...provided, ...absent].map(([name]) => `(export "${name}" (func $host:${name}))`).join("\n      ")}))
    (with "own" (instance $own-instance))
    (with "program" (instance $program-instance))
    (with "calls" (instance $late))))

  (func $run async (result (result)) (canon lift (core func $calls-instance "run")))
  (instance $run-instance (export "run" (func $run)))
  (export "wasi:cli/run@${version}" (instance $run-instance)))`;
}

function lateCall(name: Call, index: number) {
  const type = signature(name);
  const passed = CALLS[name].map((_, at) => `(local.get ${at})`).join(" ");
  return `(func (export "${name}") ${type} (call_indirect ${type} ${passed} (i32.const ${index})))`;
}

/** Puts `program` in the place of the component's third module, which stands in for it with the same imports. */
function withProgram(component: Uint8Array, program: Uint8Array) {
  const CORE_MODULE = 1;
  const PROGRAM = 2;
  let at = 8;
  for (let modules = 0; at < component.length; ) {
    const id = component[at];
    const { value: size, next: body } = readU32(component, at + 1, "component section");
    if (id === CORE_MODULE && modules++ === PROGRAM) {
      const out = new WasmEncoder();
      out.bytes(component.subarray(0, at + 1));
      out.u32(program.length);
      out.bytes(program);
      out.bytes(component.subarray(body + size));
      return out.finish();
    }
    at = body + size;
  }
  throw new Error("the component has no place for the program");
}
