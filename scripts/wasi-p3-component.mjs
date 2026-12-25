#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9442) Makes a program compiled with `--target wasi` a component of WASI 0.3, the release whose streams, futures and
// `async func` are part of the Component Model. The program itself stays as it is: its calls of
// `wasi_snapshot_preview1` are linked to `wasi-p3/calls.wat`, which answers them with the 0.3 interfaces. The
// component asks its host for WASI 0.3 only, and only for the interfaces the program can use.
//
//   node scripts/wasi-p3-component.mjs <program.wasm> [-o program.p3.wasm]
//   wasmtime run -W gc=y,function-references=y,tail-call=y,exceptions=y program.p3.wasm

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveJco } from "./lib/jco.mjs";
import { BUILTINS, INTERFACES } from "./wasi-p3/interfaces.mjs";

const PREVIEW1 = "wasi_snapshot_preview1";
const CALLS_WAT = join(dirname(fileURLToPath(import.meta.url)), "wasi-p3", "calls.wat");

/** The calls `calls.wat` answers, in the order of its table. */
const CALLS = {
  fd_read: "(param i32 i32 i32 i32) (result i32)",
  fd_write: "(param i32 i32 i32 i32) (result i32)",
  fd_close: "(param i32) (result i32)",
  fd_fdstat_set_flags: "(param i32 i32) (result i32)",
  path_open: "(param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)",
  poll_oneoff: "(param i32 i32 i32 i32) (result i32)",
  clock_time_get: "(param i32 i64 i32) (result i32)",
  random_get: "(param i32 i32) (result i32)",
  environ_sizes_get: "(param i32 i32) (result i32)",
  environ_get: "(param i32 i32) (result i32)",
  proc_exit: "(param i32)",
  args_sizes_get: "(param i32 i32) (result i32)",
  args_get: "(param i32 i32) (result i32)",
  fd_prestat_get: "(param i32 i32) (result i32)",
  fd_prestat_dir_name: "(param i32 i32 i32) (result i32)",
  path_filestat_get: "(param i32 i32 i32 i32 i32) (result i32)",
};

/** @param {Uint8Array} program a WASI command: exports `_start` and `memory`, imports `wasi_snapshot_preview1` only */
export async function toPreview3Component(program, jco = resolveJco()) {
  if (!jco) throw new Error("@bytecodealliance/jco is not installed (pnpm install)");
  const { parse } = await import(pathToFileURL(jco.api).href);
  const component = await parse(componentText(importedCalls(program), readFileSync(CALLS_WAT, "utf8")));
  return withProgram(component, program);
}

function importedCalls(program) {
  const module = new WebAssembly.Module(program);
  const exported = new Set(WebAssembly.Module.exports(module).map(({ name }) => name));
  for (const name of ["_start", "memory"])
    if (!exported.has(name)) throw new Error(`not a WASI command: the program does not export \`${name}\``);
  return WebAssembly.Module.imports(module).map(({ module: from, name }) => {
    if (from !== PREVIEW1 || !(name in CALLS)) throw new Error(`no WASI 0.3 answer for the import ${from}.${name}`);
    return name;
  });
}

function componentText(calls, callsWat) {
  const isNeeded = ({ neededBy }) => neededBy.some((name) => calls.includes(name));
  const needed = INTERFACES.filter(isNeeded);
  const absent = INTERFACES.filter((entry) => !isNeeded(entry)).flatMap(({ functions }) => Object.entries(functions));
  const provided = [
    ...Object.entries(BUILTINS),
    ...needed.flatMap(({ functions }) => Object.entries(functions).map(([name, { canon }]) => [name, canon])),
  ];
  const names = Object.keys(CALLS);
  return `(component
  ${needed.map(({ imports }) => imports).join("")}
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
    ${names.map((name, index) => lateCall(name, CALLS[name], index)).join("\n    ")})
  (core instance $late (instantiate $late-calls))

  (core module $program
    ${calls.map((name) => `(import "${PREVIEW1}" "${name}" (func ${CALLS[name]}))`).join("\n    ")}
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

  (core module $calls ${callsWat.slice(callsWat.indexOf("(module") + "(module".length)}
  (core instance $calls-instance (instantiate $calls
    (with "host" (instance
      ${[...provided, ...absent].map(([name]) => `(export "${name}" (func $host:${name}))`).join("\n      ")}))
    (with "own" (instance $own-instance))
    (with "program" (instance $program-instance))
    (with "calls" (instance $late))))

  (func $run async (result (result)) (canon lift (core func $calls-instance "run")))
  (instance $run-instance (export "run" (func $run)))
  (export "wasi:cli/run@0.3.0" (instance $run-instance)))`;
}

function lateCall(name, type, index) {
  const parameters = type.match(/\bi(32|64)\b/g).length - (type.includes("result") ? 1 : 0);
  const passed = Array.from({ length: parameters }, (_, at) => `(local.get ${at})`).join(" ");
  return `(func (export "${name}") ${type} (call_indirect ${type} ${passed} (i32.const ${index})))`;
}

/** Puts `program` in the place of the component's third module, which stands in for it with the same imports. */
function withProgram(component, program) {
  const CORE_MODULE = 1;
  const PROGRAM = 2;
  let at = 8;
  for (let modules = 0; at < component.length; ) {
    const id = component[at];
    const [size, body] = readUnsigned(component, at + 1);
    if (id === CORE_MODULE && modules++ === PROGRAM)
      return Buffer.concat([
        component.subarray(0, at + 1),
        unsigned(program.length),
        program,
        component.subarray(body + size),
      ]);
    at = body + size;
  }
  throw new Error("the component has no place for the program");
}

/** An unsigned LEB128 number, and where it ends. */
function readUnsigned(bytes, at) {
  let value = 0;
  for (let factor = 1; ; factor *= 128) {
    const byte = bytes[at++];
    value += (byte & 127) * factor;
    if (byte < 128) return [value, at];
  }
}

function unsigned(value) {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Uint8Array.from([...bytes, value]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf("-o");
  const [input] = args.filter((_, index) => outAt < 0 || (index !== outAt && index !== outAt + 1));
  if (!input) {
    console.error("usage: node scripts/wasi-p3-component.mjs <program.wasm> [-o program.p3.wasm]");
    process.exit(2);
  }
  const out = outAt < 0 ? input.replace(/(\.wasm)?$/, ".p3.wasm") : args[outAt + 1];
  writeFileSync(out, await toPreview3Component(readFileSync(input)));
  console.log(`wrote ${out}`);
}
