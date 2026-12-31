// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9511 — the calls of WASI behind Node's `fs`, in a native program.

import { lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WASI } from "../src/runtime/platform/wasi/system-calls.js";
import { HOST_CALL_PARAMETERS, hostModule, hostParameterType } from "../src/shared/contracts/system-calls.js";
import { assemble, fromRoot, nativeProgram } from "./native-helpers.js";

const RESULT = 512;
const IMPORTS = Object.entries(HOST_CALL_PARAMETERS)
  .filter(([name]) => hostModule(name) === WASI)
  .map(
    ([name, types]) =>
      `(import "${WASI}" "${name}" (func $${name} (param ${types.map(hostParameterType).join(" ")}) (result i32)))`,
  )
  .join("\n");

type Call = readonly [keyof typeof HOST_CALL_PARAMETERS, ...(string | number | bigint)[]];

/** Makes the calls one after the other: the error number of each, and the memory behind `RESULT`. A text is its address and length. */
async function run(calls: readonly Call[]) {
  let end = 1024;
  const data: string[] = [];
  const body = calls.map(([name, ...given]) => {
    const operands = given.flatMap((value) => {
      if (typeof value === "bigint") return [`(i64.const ${value})`];
      if (typeof value === "number") return [`(i32.const ${value})`];
      data.push(`(data (i32.const ${end}) "${value}")`);
      const at = end;
      end += value.length;
      return [`(i32.const ${at})`, `(i32.const ${value.length})`];
    });
    return `(i32.store8 (i32.const 16) (call $${name} ${operands.join(" ")})) (call $say (i32.const 16) (i32.const 1))`;
  });
  // At 256 the list of one part to write, "2345", at 264 that of one with two bytes to read.
  const program = nativeProgram(
    await assemble(`(module ${IMPORTS} (memory (export "memory") 1) ${data.join("\n")}
      (data (i32.const 256) "\\10\\01\\00\\00\\04\\00\\00\\00") (data (i32.const 272) "2345")
      (data (i32.const 264) "\\00\\03\\00\\00\\02\\00\\00\\00")
      (func $say (param $at i32) (param $length i32)
        (i32.store (i32.const 0) (local.get $at)) (i32.store (i32.const 4) (local.get $length))
        (drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12))))
      (func (export "_start") ${body.join("\n")} (call $say (i32.const ${RESULT}) (i32.const 512))))`),
  );
  const { stdout, stderr } = program.run();
  program.remove();
  expect(stderr).toBe("");
  return { answers: [...stdout.subarray(0, calls.length)], memory: stdout.subarray(calls.length) };
}

it("#9511 a native program changes files and directories", { timeout: 120_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "js2-files-"));
  const at = (name: string) => fromRoot(join(folder, name));
  // 3 is the root, 5 the first opened file.
  const { answers, memory } = await run([
    ["path_create_directory", 3, at("d")],
    ["path_create_directory", 3, at("d")],
    ["path_open", 3, 1, at("d/f"), 1, 66n, 0n, 0, RESULT],
    ["fd_pwrite", 5, 256, 1, 2n, RESULT + 4],
    ["fd_pread", 5, 264, 1, 3n, RESULT + 8],
    ["fd_filestat_set_size", 5, 9n],
    ["fd_filestat_set_times", 5, 1_500_000_000n, 2_500_000_000n, 5],
    ["fd_filestat_get", 5, RESULT + 64],
    ["fd_sync", 5],
    ["fd_close", 5],
    ["path_filestat_set_times", 3, 1, at("d"), 0n, 3_000_000_000n, 4],
    ["path_symlink", "f", 3, at("d/s")],
    ["path_readlink", 3, at("d/s"), RESULT + 16, 8, RESULT + 12],
    ["path_link", 3, 0, at("d/f"), 3, at("d/l")],
    ["path_rename", 3, at("d/l"), 3, at("d/m")],
    ["path_remove_directory", 3, at("d")],
    ["path_unlink_file", 3, at("d/none")],
    ["path_open", 3, 1, at("d"), 2, 0n, 0n, 0, RESULT],
    ["fd_readdir", 5, RESULT + 128, 320, 0n, RESULT + 24],
    ["fd_readdir", 5, RESULT + 500, 8, 5n, RESULT + 28],
    ["path_unlink_file", 3, at("d/m")],
  ]);
  const [exists, notEmpty, none] = [20, 55, 44];
  expect(answers).toEqual([0, exists, ...Array(13).fill(0), notEmpty, none, 0, 0, 0, 0]);
  const number = (offset: number) => memory.readUInt32LE(offset);
  expect([number(4), number(8), number(12), String(memory.subarray(16, 17))]).toEqual([4, 2, 1, "f"]);
  expect([memory[64 + 16], number(64 + 32), number(64 + 48)]).toEqual([4, 9, 2_500_000_000]);

  const listed = new Map<string, number>();
  for (let offset = 128; offset < 128 + number(24); offset += 24 + number(offset + 16))
    listed.set(String(memory.subarray(offset + 24, offset + 24 + number(offset + 16))), memory[offset + 20]!);
  expect(Object.fromEntries(listed)).toEqual({ ".": 3, "..": 3, f: 4, m: 4, s: 7 });
  // Behind the last entry there is none.
  expect(number(28)).toBe(0);

  expect(readdirSync(join(folder, "d")).sort()).toEqual(["f", "s"]);
  expect(String(readFileSync(join(folder, "d/f")))).toBe("\0\x002345\0\0\0");
  expect(readlinkSync(join(folder, "d/s"))).toBe("f");
  expect(lstatSync(join(folder, "d/f")).mtimeMs).toBe(2500);
  expect(statSync(join(folder, "d")).isDirectory()).toBe(true);
});
