// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10195: the command makes a program for this machine that does what Node does, on Linux, macOS and Windows.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import { PROGRAM_SUFFIX } from "../src/native/clang.js";
import { handedFor } from "../src/native/handed-arguments.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const PROGRAM = `import * as fs from "node:fs";
console.log("héllo wörld", 0.1 + 0.2, Math.sin(1), 2 ** 0.5);
console.log(process.argv.length, process.argv.slice(2).join("|"), process.env.JS2_TEST);
const at = "folder-ü", text = at + "/b.txt";
fs.mkdirSync(at);
fs.writeFileSync(at + "/a.txt", "line one\\nline two ✓\\n");
fs.appendFileSync(at + "/a.txt", "three\\n");
fs.renameSync(at + "/a.txt", text);
console.log(JSON.stringify(fs.readFileSync(text, "utf8")));
fs.writeFileSync(at + "/c.txt", "x");
fs.mkdirSync(at + "/sub");
console.log(fs.readdirSync(at).sort().join());
const status = fs.statSync(text);
console.log(status.size, status.isFile(), status.isDirectory(), Math.abs(Date.now() - status.mtimeMs) < 60000);
for (const wrong of [
  () => fs.readFileSync(at + "/none"),
  () => fs.rmdirSync(at),
  () => fs.unlinkSync(at + "/none"),
  () => fs.readFileSync(at),
  () => fs.mkdirSync(at),
])
  try {
    wrong();
    console.log("no error");
  } catch (error) {
    console.log(error.code);
  }
fs.unlinkSync(text);
fs.unlinkSync(at + "/c.txt");
fs.rmdirSync(at + "/sub");
fs.rmdirSync(at);
console.log(fs.existsSync(at));
const start = Date.now();
setTimeout(() => {
  console.log("later", Date.now() - start >= 49);
  console.error("done");
  process.exitCode = 3;
}, 50);
`;

/** Without blocking, because a build takes longer than vitest waits for a sign of life. */
async function run(cwd: string, file: string, ...args: string[]) {
  const running = spawn(file, args, { cwd, env: { ...process.env, JS2_TEST: "wért" } });
  // Node can drain an unread pipe on exit while the other one is still open.
  const [stdout, stderr, [status]] = await Promise.all([
    text(running.stdout),
    text(running.stderr),
    once(running, "close"),
  ]);
  return { stdout, stderr, status };
}

describe("#10195: a program for this machine", { timeout: 600_000 }, () => {
  it("does with arguments, environment, files and timers what Node does", async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2 native ä-"));
    try {
      writeFileSync(join(folder, "app.mjs"), PROGRAM);
      const command = [
        resolve("src/cli.ts"),
        join(folder, "app.mjs"),
        "--native",
        "--prefer",
        "quick-build",
        "-o",
        folder,
      ];
      const built = await run(process.cwd(), process.execPath, "--import", "tsx", ...command);
      expect(built.status, built.stderr).toBe(0);
      const given = ["ä b", 'say "so"', "back\\slash\\"];
      const own = await run(folder, join(folder, `app${PROGRAM_SUFFIX}`), ...given);
      expect(own).toEqual(await run(folder, process.execPath, "app.mjs", ...given));
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("#10195: whoever reads the output of a program goes away", { timeout: 120_000 }, () => {
  const started = async (body: string) => {
    const program = nativeProgram(
      await assemble(`(module
        (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
        (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
        (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
        (memory (export "memory") 1) (data (i32.const 4) "\\00\\10")
        (func (export "_start") (local $error i32) ${body}))`),
    );
    const running = spawn(program.file);
    return { running, ended: once(running, "close").finally(program.remove) };
  };

  it("and a later write answers an error", async () => {
    const { running, ended } = await started(`
      (loop $again
        (local.set $error (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12)))
        (br_if $again (i32.eqz (local.get $error))))
      (call $exit (local.get $error))`);
    running.stdout.once("data", () => running.stdout.destroy());
    // Node's pipes are sockets on Linux and macOS, which say ECONNRESET or ENOTCONN.
    expect([15, 53, 64]).toContain((await ended)[0]);
  });

  it("and a trap still ends the program", async () => {
    const { running, ended } = await started(`
      (drop (call $read (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 12))) (unreachable)`);
    running.stderr.destroy();
    running.stdin.end();
    expect((await ended)[0]).toBe(134);
  });
});

describe("Apple ARM64 tail calls between unlike signatures", () => {
  const apple = "arm64-apple-darwin24";
  it("counts independent general and SIMD banks and leaves ordinary signatures alone", () => {
    const wide = {
      params: [...Array(7).fill("i32"), "funcref", ...Array(8).fill("f64"), "v128", "i64", "i32", "exnref"],
      results: [],
      key: "wide",
    };
    expect([...handedFor(apple, () => true)(wide)]).toEqual([7, 16, 18, 19]);
    expect([...handedFor(apple, () => false)(wide)]).toEqual([]);
    expect([...handedFor("aarch64-linux-gnu", () => true)(wide)]).toEqual([]);
  });

  it("stores overflow arguments per thread and reads them before another call", async () => {
    const binary = await assemble(`(module (memory 1)
      (func $f (param i32 i32 i32 i32 i32 i32 i32 i32 i64) (return_call $g (local.get 8)))
      (func $g (param i64))
      (func (export "_start") (call $f ${"(i32.const 1) ".repeat(8)}(i64.const 42))))`);
    const text = moduleToLlvm(binary, { names: ["_start"] }, apple);
    expect(text).toContain("@handed8_i64 = internal thread_local global i64 0");
    expect(text).toContain("store i64 42, ptr @handed8_i64");
    expect(text).toContain("%p8 = load i64, ptr @handed8_i64");
    expect(moduleToLlvm(binary)).not.toContain("@handed");
  });

  it.runIf(process.platform === "darwin" && process.arch === "arm64")(
    "passes independent overflow arguments through a tail call on concurrent threads",
    async () => {
      const binary = await assemble(`(module (memory 1)
        (func (export "enter") (param i32) (result i32)
          (return_call $wide ${"(i32.const 0) ".repeat(8)}(local.get 0)))
        (func $wide (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32)
          (return_call $small (local.get 8)))
        (func $small (param i32) (result i32) (local.get 0)))`);
      const program = nativeProgram(
        binary,
        { optimize: false },
        {
          entries: { names: ["enter"] },
          text: `
#include <pthread.h>
u32 js2_enter(u32);
static void *check_wide(void *arg) {
  u32 base = *(u32 *)arg;
  for (u32 i = 0; i < 100000; ++i)
    if (js2_enter(base+i) != base+i) return arg;
  return 0;
}
int main(int argc, char **argv) {
  js2_prepare(argc,argv);
  pthread_t threads[4];
  u32 bases[4] = {0, 100000, 200000, 300000};
  for (int i = 0; i < 4; ++i)
    if (pthread_create(&threads[i],0,check_wide,&bases[i])) return 2;
  for (int i = 0; i < 4; ++i) {
    void *result;
    if (pthread_join(threads[i],&result) || result) return 1;
  }
  return 0;
}`,
        },
      );
      try {
        expect(program.run()).toMatchObject({ status: 0, stderr: "" });
      } finally {
        program.remove();
      }
    },
  );
});

describe("#10195: arguments that Windows cannot take along in a tail call", () => {
  const signature = (...params: ("i32" | "v128" | "funcref")[]) => ({ params, results: [], key: params.join() });

  it("are handed over in variables", () => {
    const windows = handedFor("x86_64-pc-windows-msvc", ({ params }) => params.length > 1);
    expect([...windows(signature("i32", "i32", "v128", "i32", "i32", "i32"))]).toEqual([2, 5]);
    expect([...windows(signature("v128"))]).toEqual([0]);
    // One takes two registers.
    expect([...windows(signature("funcref", "i32", "funcref", "i32"))]).toEqual([2]);
    for (const system of ["x86_64-pc-linux-gnu", "arm64-apple-darwin24", "aarch64-pc-windows-msvc"])
      expect([...handedFor(system, () => true)(signature("i32", "i32", "v128", "i32", "i32", "i32"))]).toEqual([]);
  });

  it("are written by the caller and read at the start of the function", async () => {
    const binary = await assemble(`(module (memory 1)
      (func $f (param i32 i32 i32 i32 i64) (return_call $g))
      (func $g)
      (func (export "_start") (call $f (i32.const 1) (i32.const 2) (i32.const 3) (i32.const 4) (i64.const 5))))`);
    const text = moduleToLlvm(binary, { names: ["_start"] }, "x86_64-w64-windows-gnu");
    expect(text).toMatch(
      /store i64 5, ptr @handed4_i64\n\s*call tailcc void @fn\w*(\.\d+)?\(i32 1, i32 2, i32 3, i32 4\)/,
    );
    expect(text).toMatch(
      /\(i32 %p0, i32 %p1, i32 %p2, i32 %p3\) nounwind \{\nentry:\n {2}%p4 = load i64, ptr @handed4_i64/,
    );
    expect(moduleToLlvm(binary)).not.toContain("@handed");
  });
});
