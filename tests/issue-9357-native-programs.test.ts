// #9357: control flow, memories, exceptions, system calls and errors of native programs.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExecutable } from "../src/native/build-executable.js";
import { NativeBuildError } from "../src/native/clang.js";
import { NativeUnsupportedError } from "../src/native/decode-module.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble, type Finished, fromRoot, nativeProgram, writtenInV8 } from "./native-helpers.js";

/** `$check` writes a byte: `y` for the number it expects, `n` for any other. */
const CHECKS = `
  (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "args_sizes_get" (func $arguments (param i32 i32) (result i32)))
  (memory (export "memory") 1 3)
  (func $check (param $is i32) (param $expected i32)
    (i32.store (i32.const 0) (i32.const 8)) (i32.store (i32.const 4) (i32.const 1))
    (i32.store8 (i32.const 8) (select (i32.const 121) (i32.const 110) (i32.eq (local.get $is) (local.get $expected))))
    (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12))))
  (func $count (result i32)
    (drop (call $arguments (i32.const 16) (i32.const 20)))
    (i32.sub (i32.load (i32.const 16)) (i32.const 1)))`;

async function build(rest: string) {
  // Imports stand in front of everything else in a module.
  const imports = rest.split("\n").filter((line) => line.trim().startsWith("(import"));
  return nativeProgram(
    await assemble(
      `(module ${imports.join("\n")} ${CHECKS} ${imports.reduce((text, line) => text.replace(line, ""), rest)})`,
    ),
  );
}
async function runOnce(rest: string): Promise<Finished> {
  const program = await build(rest);
  const finished = program.run();
  program.remove();
  return finished;
}

describe("#9357: native programs", { timeout: 120_000 }, () => {
  // (#9485) Loading it costs 0.3 MB. The oldest x64 processors round by a call of the library.
  it.runIf(process.platform === "linux" && process.arch === "x64")(
    "loads the mathematics library only where it is called",
    async () => {
      const loads = async (body: string) => {
        const text = `(module (memory (export "memory") 1) (func (export "_start") ${body}))`;
        const program = nativeProgram(await assemble(text), { cpu: "x86-64" });
        const { status } = program.run();
        const library = readFileSync(program.file).includes("libm.so");
        program.remove();
        return { status, library };
      };
      const load = "(f64.load (i32.const 0))";
      expect(await loads(`(f64.store (i32.const 0) ${load})`)).toEqual({ status: 0, library: false });
      expect(await loads(`(f64.store (i32.const 0) (f64.floor ${load}))`)).toEqual({ status: 0, library: true });
    },
  );

  it("branches with values, through blocks, loops, ifs and tables", async () => {
    const text = `(module ${CHECKS.replace(/\(import "wasi_snapshot_preview1" "args[^\n]*/, "").replace(/\(func \$count[\s\S]*$/, "")}
      (func $sum (param $n i32) (result i32)
        (i32.const 0) (local.get $n)
        (loop $again (param i32 i32) (result i32)
          (local.set $n) (i32.add (local.get $n))
          (local.tee $n (i32.sub (local.get $n) (i32.const 1)))
          (br_if $again (i32.gt_s (local.get $n) (i32.const 0)))
          (drop)))
      (func $pick (param $n i32) (result i32)
        (block $c (result i32) (block $b (result i32) (block $a (result i32)
          (br_table $a $b $a $c $b (i32.const 10) (local.get $n)))
          (br $c (i32.add (i32.const 1)))) (i32.add (i32.const 2))))
      (func $two (param $n i32) (result i32 i32)
        (if (result i32 i32) (local.get $n)
          (then (return (i32.const 1) (local.get $n)))
          (else (i32.const 2) (i32.const 3))))
      (func $given (param $n i32) (result i32)
        (local.get $n) (if (param i32) (result i32) (local.get $n) (then (i32.add (i32.const 5)))))
      (func $dead (result i32) (block (result i32) (return (i32.const 4)) (drop) (i32.const 1)))
      (func $both (param $n i32) (result i32) (call $two (local.get $n)) (i32.mul (i32.const 10)) (i32.add))
      (func (export "_start") (local $i i32)
        (call $check (call $sum (i32.const 10)) (i32.const 55))
        (call $check (call $pick (i32.const 0)) (i32.const 11)) (call $check (call $pick (i32.const 1)) (i32.const 12))
        (call $check (call $pick (i32.const 2)) (i32.const 11)) (call $check (call $pick (i32.const 3)) (i32.const 10))
        (call $check (call $pick (i32.const 9)) (i32.const 12))
        (call $check (call $both (i32.const 7)) (i32.const 71)) (call $check (call $both (i32.const 0)) (i32.const 32))
        (call $check (call $given (i32.const 3)) (i32.const 8)) (call $check (call $given (i32.const 0)) (i32.const 0))
        (call $check (call $dead) (i32.const 4))))`;
    const binary = await assemble(text);
    const program = nativeProgram(binary);
    const { stdout, stderr } = program.run();
    program.remove();
    expect(stderr).toBe("");
    expect(String(stdout)).toBe(String(writtenInV8(binary)));
    expect(String(stdout)).toBe("y".repeat(11));
  });

  it("reads and writes parts of numbers, copies, fills and grows", async () => {
    const { stdout, stderr } = await runOnce(`
      (data $later "abcdef")
      (data (i32.const 100) "\\80\\ff\\01\\02\\03\\04\\05\\86")
      (func (export "_start")
        (call $check (i32.load8_s (i32.const 100)) (i32.const -128)) (call $check (i32.load8_u (i32.const 100)) (i32.const 128))
        (call $check (i32.load16_s offset=1 (i32.const 99)) (i32.const -128)) (call $check (i32.load16_u (i32.const 100)) (i32.const 65408))
        (call $check (i32.wrap_i64 (i64.shr_u (i64.load32_s offset=4 (i32.const 100)) (i64.const 32))) (i32.const -1))
        (call $check (i32.wrap_i64 (i64.shr_u (i64.load32_u offset=4 (i32.const 100)) (i64.const 32))) (i32.const 0))
        (i64.store16 (i32.const 200) (i64.const -2)) (call $check (i32.load (i32.const 200)) (i32.const 65534))
        (memory.copy (i32.const 101) (i32.const 100) (i32.const 6)) (call $check (i32.load (i32.const 103)) (i32.const 0x04030201))
        (memory.fill (i32.const 200) (i32.const 0x1ff) (i32.const 3)) (call $check (i32.load (i32.const 200)) (i32.const 0xffffff))
        (memory.init $later (i32.const 300) (i32.const 1) (i32.const 4)) (call $check (i32.load (i32.const 300)) (i32.const 0x65646362))
        (data.drop $later) (memory.init $later (i32.const 300) (i32.const 0) (i32.const 0))
        (call $check (memory.grow (i32.const 2)) (i32.const 1)) (call $check (memory.size) (i32.const 3))
        (call $check (i32.load (i32.const 196604)) (i32.const 0))
        (call $check (memory.grow (i32.const 1)) (i32.const -1)))`);
    expect(stderr).toBe("");
    expect(String(stdout)).toBe("y".repeat(14));
  });

  it("calls through tables and references, and as tail calls between any signatures", async () => {
    const { stdout, stderr } = await runOnce(`
      (type $unary (func (param i32) (result i32))) (type $wide (func (param i32 i64 i64 i64 i64 i64 i64 i64 i64) (result i32)))
      (table $t 4 funcref) (elem (i32.const 1) $double $half) (elem declare func $double)
      (func $double (type $unary) (i32.mul (local.get 0) (i32.const 2)))
      (func $half (type $unary) (i32.div_u (local.get 0) (i32.const 2)))
      (func $down (param i32) (result i32)
        (if (i32.eqz (local.get 0)) (then (return (i32.const 77))))
        (return_call $across (i32.sub (local.get 0) (i32.const 1)) (i64.const 1) (i64.const 2) (i64.const 3) (i64.const 4) (i64.const 5) (i64.const 6) (i64.const 7) (i64.const 8)))
      (func $across (type $wide) (return_call $down (local.get 0)))
      (func (export "_start")
        (call $check (call_indirect $t (type $unary) (i32.const 8) (i32.const 1)) (i32.const 16))
        (call $check (call_indirect $t (type $unary) (i32.const 8) (i32.const 2)) (i32.const 4))
        (call $check (ref.is_null (table.get $t (i32.const 3))) (i32.const 1))
        (table.set $t (i32.const 3) (ref.func $double))
        (call $check (call_indirect $t (type $unary) (i32.const 5) (i32.const 3)) (i32.const 10))
        (call $check (table.size $t) (i32.const 4))
        (call $check (call $down (i32.const 3000000)) (i32.const 77)))`);
    expect(stderr).toBe("");
    expect(String(stdout)).toBe("y".repeat(6));
  });

  it("throws, catches and throws again", async () => {
    const { stdout, stderr } = await runOnce(`
      (tag $number (param i32)) (tag $pair (param f64 i64)) (tag $empty)
      (func $throw (param $n i32) (result i32)
        (if (i32.eq (local.get $n) (i32.const 1)) (then (throw $number (i32.const 42))))
        (if (i32.eq (local.get $n) (i32.const 2)) (then (throw $pair (f64.const 1.5) (i64.const 6))))
        (if (i32.eq (local.get $n) (i32.const 3)) (then (throw $empty)))
        (i32.const 9))
      (func $catch (param $n i32) (result i32)
        (block $all
          (block $pair (result f64 i64)
            (block $number (result i32)
              (return (try_table (result i32) (catch $number $number) (catch $pair $pair) (catch_all $all)
                (i32.add (call $throw (local.get $n)) (i32.const 1)))))
            (return))
          (i32.wrap_i64) (local.set $n) (i32.trunc_f64_s (f64.mul (f64.const 10)))
          (return (i32.add (local.get $n))))
        (i32.const 33))
      (func $again (param $n i32) (result i32) (local $seen i32)
        (block $outer (result i32)
          (try_table (catch $number $outer)
            (block $inner (result exnref)
              (try_table (catch_all_ref $inner) (drop (call $throw (local.get $n))))
              (return (i32.const 5)))
            (local.set $seen (i32.const 100))
            (throw_ref))
          (unreachable))
        (i32.add (local.get $seen)))
      (func (export "_start")
        (call $check (call $catch (i32.const 0)) (i32.const 10)) (call $check (call $catch (i32.const 1)) (i32.const 42))
        (call $check (call $catch (i32.const 2)) (i32.const 21)) (call $check (call $catch (i32.const 3)) (i32.const 33))
        (call $check (call $again (i32.const 0)) (i32.const 5)) (call $check (call $again (i32.const 1)) (i32.const 142)))`);
    expect(stderr).toBe("");
    expect(String(stdout)).toBe("y".repeat(6));
  });

  it("keeps several memories apart", async () => {
    const program = await build(`
      (memory $other 1)
      (func (export "_start")
        (i32.store $other (i32.const 500) (i32.const 7)) (i32.store (i32.const 500) (i32.const 8))
        (call $check (i32.load $other (i32.const 500)) (i32.const 7))
        (memory.copy $other 0 (i32.const 600) (i32.const 500) (i32.const 4))
        (call $check (i32.load $other (i32.const 600)) (i32.const 8)) (call $check (i32.load (i32.const 600)) (i32.const 0))
        (call $check (memory.grow $other (i32.const 1)) (i32.const 1)) (call $check (memory.size) (i32.const 1))
        (if (i32.eq (call $count) (i32.const 1)) (then (call $check (i32.load $other (i32.const 131072)) (i32.const 0))))
        (if (i32.eq (call $count) (i32.const 2)) (then (call $check (i32.load offset=4294967295 (i32.const -1)) (i32.const 0)))))`);
    const [whole, outside, furthest] = [[], ["1"], ["1", "2"]].map((args) => program.run(args));
    program.remove();
    expect(String(whole!.stdout)).toBe("yyyyy");
    for (const { stderr, status } of [outside!, furthest!]) {
      expect(stderr).toBe("js2: the program stopped: memory access out of bounds\n");
      expect(status).toBe(134);
    }
  });

  it("stops with the reason where WebAssembly traps", async () => {
    const traps: readonly (readonly [string, string])[] = [
      ["(unreachable)", "unreachable"],
      ["(drop (i32.div_s (local.get $n) (local.get $zero)))", "integer divide by zero"],
      ["(drop (i64.rem_u (i64.const 1) (i64.extend_i32_u (local.get $zero))))", "integer divide by zero"],
      [
        "(global.set $g (i32.div_s (i32.const 0x80000000) (i32.sub (local.get $zero) (i32.const 1))))",
        "integer overflow",
      ],
      ["(global.set $g (i32.trunc_f64_s (f64.const 1e10)))", "integer overflow"],
      ["(global.set $g (i32.trunc_f32_u (f32.const nan)))", "invalid conversion to integer"],
      ["(global.set $g (i32.load (i32.const 65533)))", "memory access out of bounds"],
      ["(memory.fill (i32.const 65530) (i32.const 0) (i32.const 7))", "memory access out of bounds"],
      ["(call_indirect (type $none) (i32.const 0))", "call of a null function or of one with another signature"],
      ["(call_indirect (type $none) (i32.const 1))", "call of a null function or of one with another signature"],
      ["(call_indirect (type $none) (i32.const 2))", "table access out of bounds"],
      ["(global.set $g (call $deep (local.get $n)))", "call stack exhausted"],
      ["(throw $error)", "uncaught exception"],
    ];
    const program = await build(`
      (type $none (func)) (table 2 funcref) (elem (i32.const 1) $deep) (tag $error) (global $g (mut i32) (i32.const 0))
      (func $deep (param i32) (result i32) (if (i32.eqz (local.get 0)) (then (return (i32.const 0)))) (i32.add (call $deep (i32.add (local.get 0) (i32.const 1))) (call $deep (i32.const 1))))
      (func (export "_start") (local $n i32) (local $zero i32)
        (local.set $n (call $count))
        ${traps.map(([code], i) => `(if (i32.eq (local.get $n) (i32.const ${i})) (then ${code}))`).join("\n")}
        (call $check (global.get $g) (i32.const 0)))`);
    const finished = traps.map((_, i) => program.run(Array.from({ length: i }, String)));
    program.remove();
    expect(finished.map(({ stderr }) => stderr)).toEqual(
      traps.map(([, reason]) => `js2: the program stopped: ${reason}\n`),
    );
    expect(finished.every(({ status }) => status === 134)).toBe(true);
  });

  it("opens files by whole and by relative paths", async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-native-test-"));
    writeFileSync(join(folder, "text"), "from a file");
    const path = fromRoot(join(folder, "text"));
    const program = await build(`
      (import "wasi_snapshot_preview1" "fd_prestat_get" (func $granted (param i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "path_filestat_get" (func $status (param i32 i32 i32 i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "path_open" (func $open (param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)))
      (data (i32.const 1000) "${path}") (data (i32.const 2000) "nothing here")
      (func (export "_start")
        (call $check (call $granted (i32.const 3) (i32.const 64)) (i32.const 0))
        (call $check (call $granted (i32.const 4) (i32.const 64)) (i32.const 0))
        (call $check (call $granted (i32.const 5) (i32.const 64)) (i32.const 8))
        (call $check (call $status (i32.const 3) (i32.const 1) (i32.const 1000) (i32.const ${path.length}) (i32.const 128)) (i32.const 0))
        (call $check (i32.load8_u (i32.const 144)) (i32.const 4)) (call $check (i32.load (i32.const 160)) (i32.const 11))
        (call $check (call $status (i32.const 4) (i32.const 1) (i32.const 2000) (i32.const 12) (i32.const 128)) (i32.const 44))
        (call $check (call $open (i32.const 3) (i32.const 1) (i32.const 1000) (i32.const ${path.length}) (i32.const 0) (i64.const 2) (i64.const 2) (i32.const 0) (i32.const 32)) (i32.const 0))
        (i32.store (i32.const 40) (i32.const 3000)) (i32.store (i32.const 44) (i32.const 100))
        (call $check (call $read (i32.load (i32.const 32)) (i32.const 40) (i32.const 1) (i32.const 48)) (i32.const 0))
        (i32.store (i32.const 44) (i32.load (i32.const 48)))
        (drop (call $write (i32.const 1) (i32.const 40) (i32.const 1) (i32.const 48)))
        (call $check (call $open (i32.const 4) (i32.const 1) (i32.const 2000) (i32.const 12) (i32.const 0) (i64.const 2) (i64.const 2) (i32.const 0) (i32.const 32)) (i32.const 44)))`);
    const { stdout, stderr } = program.run();
    program.remove();
    rmSync(folder, { recursive: true });
    expect(stderr).toBe("");
    expect(String(stdout)).toBe(`${"y".repeat(9)}from a filey`);
  });

  it("answers system calls that a program makes wrongly or in unusual ways", async () => {
    const folder = fromRoot(tmpdir());
    const { stdout, stderr } = await runOnce(`
      (import "wasi_snapshot_preview1" "path_open" (func $open (param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "poll_oneoff" (func $wait (param i32 i32 i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "fd_write" (func $again (param i32 i32 i32 i32) (result i32)))
      (memory $huge 65536)
      (data $tmp (i32.const 1000) "${folder}")
      (func (export "_start")
        (call $check (call $open (i32.const 3) (i32.const 1) (i32.const 1000) (i32.const 0) (i32.const 0) (i64.const 2) (i64.const 2) (i32.const 0) (i32.const 32)) (i32.const 44))
        (call $check (call $open (i32.const 3) (i32.const 1) (i32.const 1000) (i32.const 5000) (i32.const 0) (i64.const 2) (i64.const 2) (i32.const 0) (i32.const 32)) (i32.const 37))
        (call $check (call $open (i32.const 3) (i32.const 1) (i32.const 1000) (i32.const ${folder.length}) (i32.const 2) (i64.const 2) (i64.const 2) (i32.const 0) (i32.const 32)) (i32.const 0))
        (call $check (i32.gt_u (i32.load (i32.const 32)) (i32.const 4)) (i32.const 1))
        (i64.store (i32.const 2000) (i64.const 7)) (i32.store (i32.const 2016) (i32.const 1)) (i64.store (i32.const 2024) (i64.const 1000000))
        (i64.store (i32.const 2048) (i64.const 8)) (i32.store (i32.const 2064) (i32.const 1)) (i64.store (i32.const 2072) (i64.const -1))
        (call $check (call $wait (i32.const 2000) (i32.const 2000) (i32.const 2) (i32.const 36)) (i32.const 0))
        (call $check (i32.load (i32.const 36)) (i32.const 1)) (call $check (i32.load (i32.const 2000)) (i32.const 7))
        (memory.init $tmp (i32.const 0) (i32.const 0) (i32.const 0)) (data.drop $tmp))`);
    expect(stderr).toBe("");
    expect(String(stdout)).toBe("y".repeat(7));
  });

  it("does not take a function for one whose parameters are other references", async () => {
    // Neither text format at hand writes these types without garbage collection.
    const section = (id: number, ...content: number[]) => [id, content.length, ...content];
    const binary = Uint8Array.from([
      ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
      // () -> (), (i32) -> (), (ref null 0) -> (), (ref null 1) -> ()
      ...section(1, 4, 0x60, 0, 0, 0x60, 1, 0x7f, 0, 0x60, 1, 0x63, 0, 0, 0x60, 1, 0x63, 1, 0),
      ...section(3, 2, 2, 0),
      ...section(4, 1, 0x70, 0, 1),
      ...section(7, 1, 6, ...Buffer.from("_start"), 0, 1),
      ...section(9, 1, 0, 0x41, 0, 0x0b, 1, 0),
      // The table holds a function of type 2: ref.null 1, i32.const 0, call_indirect 3 0
      ...section(10, 2, 2, 0, 0x0b, 9, 0, 0xd0, 1, 0x41, 0, 0x11, 3, 0, 0x0b),
    ]);
    new WebAssembly.Module(binary);
    const program = nativeProgram(binary);
    const { stderr } = program.run();
    program.remove();
    expect(stderr).toBe("js2: the program stopped: call of a null function or of one with another signature\n");
  });

  it("refuses what it does not know, and names what is missing", async () => {
    const translate = async (text: string) => moduleToLlvm(await assemble(text));
    await expect(translate(`(module (import "env" "f" (func)) (func (export "_start")))`)).rejects.toThrow(
      new NativeUnsupportedError("the import env.f"),
    );
    await expect(translate("(module)")).rejects.toThrow("a program without the export _start");
    await expect(translate(`(module (func (export "_start") (param i32)))`)).rejects.toThrow("a _start that takes");
    await expect(
      translate(
        `(module (import "wasi_snapshot_preview1" "fd_close" (func (param i64) (result i32))) (memory (export "memory") 1))`,
      ),
    ).rejects.toThrow("the import wasi_snapshot_preview1.fd_close with other parameters");
    const four = "(result i32 i32 i32 i32)";
    await expect(translate(`(module (func $f ${four} (return_call $f)) (func (export "_start")))`)).rejects.toThrow(
      "a tail call with more than three results",
    );
    const folder = mkdtempSync(join(tmpdir(), "js2-native-test-"));
    const binary = await assemble(`(module (func (export "_start")))`);
    expect(() => buildExecutable(binary, folder)).toThrow("is a directory");
    const path = process.env.PATH;
    process.env.PATH = folder;
    try {
      expect(() => buildExecutable(binary, join(folder, "program"))).toThrow(NativeBuildError);
      expect(existsSync(join(folder, "program"))).toBe(false);
    } finally {
      process.env.PATH = path;
      rmSync(folder, { recursive: true });
    }
  });

  it("say which processor clang does not know", async () => {
    const binary = await assemble(`(module (func (export "_start")))`);
    expect(() => nativeProgram(binary, { cpu: "abacus" })).toThrow("abacus");
  });

  // Windows has no signals to send.
  it.runIf(process.platform !== "win32")("say that the processor lacks an instruction", async () => {
    const program = nativeProgram(
      await assemble(`(module
      (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
      (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
      (memory (export "memory") 1)
      (func (export "_start")
        (i32.store (i32.const 0) (i32.const 8)) (i32.store (i32.const 4) (i32.const 1))
        (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12)))
        (drop (call $read (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 12)))))`),
    );
    // No processor lacks an instruction for certain, so the signal comes from outside.
    const running = spawn(program.file);
    running.stdout.once("data", () => running.kill("SIGILL"));
    let errors = "";
    running.stderr.on("data", (text) => (errors += text));
    const status = await new Promise((resolve) => running.on("close", resolve));
    program.remove();
    expect({ status, errors }).toEqual({ status: 134, errors: expect.stringContaining("--native-cpu") });
  });
});

const packedActions = [
  ["copy", "(memory.copy (i32.const 66) (local.get $high) (local.get $count))", "ababcdeh"],
  [
    "init",
    "(memory.init $data (i32.const 66) (i32.sub (local.get $high) (i32.const 64)) (local.get $count))",
    "abABCDEh",
  ],
  ["fill", "(memory.fill (i32.const 66) (local.get $high) (local.get $count))", "ab@@@@@h"],
] as const;

// Both halves of the i64 stay live. The upper half is a source address or a byte, never part of the length.
function packed(action: string) {
  return assemble(String.raw`(module
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (memory (export "memory") 1)
    (data (i32.const 0) "\40\00\00\00\08\00\00\00")
    (data (i32.const 16) "\05\00\00\00\40\00\00\00")
    (data (i32.const 64) "abcdefgh")
    (data $data "ABCDEFGH")
    (func (export "_start") (local $pair i64) (local $high i32) (local $count i32)
      (local.set $pair (i64.load (i32.const 16)))
      (local.set $count (i32.wrap_i64 (local.get $pair)))
      (local.set $high (i32.wrap_i64 (i64.shr_u (local.get $pair) (i64.const 32))))
      ${action}
      (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12)))))`);
}

describe("#10408 byte counts at the native memory boundary", { timeout: 120_000 }, () => {
  for (const [name, action, expected] of packedActions) {
    it(`keeps only the low word for memory.${name} at -O3`, async () => {
      const binary = await packed(action);
      expect(writtenInV8(binary).toString()).toBe(expected);
      const program = nativeProgram(binary, { optimize: true });
      try {
        expect(program.run()).toEqual({ status: 0, stdout: Buffer.from(expected), stderr: "" });
      } finally {
        program.remove();
      }
    });
  }

  it("uses the native count width for all three intrinsics on every architecture", async () => {
    const binary = await packed(packedActions.map(([, action]) => action).join("\n"));
    const text = moduleToLlvm(binary, { names: ["_start"] });
    for (const op of ["memcpy.p0.p0", "memmove.p0.p0", "memset.p0"]) {
      expect(text).toContain(`declare void @llvm.${op}.i64(`);
      expect(
        text.split("\n").some((line) => line.includes(`call void @llvm.${op}.i64(`) && line.includes("i64 %")),
      ).toBe(true);
      expect(text).not.toContain(`@llvm.${op}.i32(`);
    }
  });

  it("traps when the unsigned count would wrap the end of a range", async () => {
    const binary = await assemble(`(module (memory (export "memory") 1)
      (func (export "_start") (memory.copy (i32.const 1) (i32.const 1) (i32.const -1))))`);
    expect(() => writtenInV8(binary)).toThrow(WebAssembly.RuntimeError);
    const program = nativeProgram(binary);
    try {
      expect(program.run().stderr).toContain("memory access out of bounds");
    } finally {
      program.remove();
    }
  });
});
