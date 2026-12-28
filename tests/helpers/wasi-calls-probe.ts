// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9442) A program that makes every call of `src/compiler/component/preview3/calls.ts` and prints what it answered: `$told` prints an
 * errno as one byte, `$print` a piece of memory. What differs from run to run (times, random bytes) becomes a yes or no.
 */
const CALLS: Readonly<Record<string, string>> = {
  args_get: "(param i32 i32) (result i32)",
  args_sizes_get: "(param i32 i32) (result i32)",
  environ_get: "(param i32 i32) (result i32)",
  environ_sizes_get: "(param i32 i32) (result i32)",
  fd_prestat_get: "(param i32 i32) (result i32)",
  fd_prestat_dir_name: "(param i32 i32 i32) (result i32)",
  path_open: "(param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)",
  path_filestat_get: "(param i32 i32 i32 i32 i32) (result i32)",
  fd_read: "(param i32 i32 i32 i32) (result i32)",
  fd_write: "(param i32 i32 i32 i32) (result i32)",
  fd_pread: "(param i32 i32 i32 i64 i32) (result i32)",
  fd_pwrite: "(param i32 i32 i32 i64 i32) (result i32)",
  fd_close: "(param i32) (result i32)",
  fd_fdstat_set_flags: "(param i32 i32) (result i32)",
  clock_time_get: "(param i32 i64 i32) (result i32)",
  random_get: "(param i32 i32) (result i32)",
  poll_oneoff: "(param i32 i32 i32 i32) (result i32)",
  proc_exit: "(param i32)",
};

const MISSING = `(i32.const 1024) (i32.const 7)`;
const FILE = `(i32.const 1040) (i32.const 9)`;
/** To read or to write, and to do it at a position. */
const READ = "(i64.const 6)";
const WRITE = "(i64.const 68)";

const open = (name: string, how: number, rights: string, flags = 0) =>
  `(call $told (call $path_open (i32.const 3) (i32.const 0) ${name} (i32.const ${how}) ${rights} (i64.const 0)
      (i32.const ${flags}) (i32.const 200)))`;
const opened = "(i32.load (i32.const 200))";
const write = (fd: string, at: number, length: number) =>
  `(call $vector (i32.const ${at}) (i32.const ${length}))
    (call $told (call $fd_write ${fd} (i32.const 0) (i32.const 2) (i32.const 8)))
    (call $print (i32.const 8) (i32.const 4))`;
const read = (fd: string) =>
  `(call $vector (i32.const 4096) (i32.const 100))
    (call $told (call $fd_read ${fd} (i32.const 0) (i32.const 2) (i32.const 8)))
    (call $print (i32.const 8) (i32.const 4))
    (call $print (i32.const 4096) (i32.load (i32.const 8)))`;
/** Three bytes at a position of the file, or of what is none. */
const readAt = (fd: string, position: number) =>
  `(call $vector (i32.const 4096) (i32.const 3))
    (i32.store (i32.const 8) (i32.const 0))
    (call $told (call $fd_pread ${fd} (i32.const 0) (i32.const 2) (i64.const ${position}) (i32.const 8)))
    (call $print (i32.const 4096) (i32.load (i32.const 8)))`;
const writeAt = (fd: string, position: number) =>
  `(call $vector (i32.const 1056) (i32.const 3))
    (call $told (call $fd_pwrite ${fd} (i32.const 0) (i32.const 2) (i64.const ${position}) (i32.const 8)))
    (call $print (i32.const 8) (i32.const 4))`;
/** At 2048 + 48 * index; a clock's `time` is relative. */
const clock = (index: number, id: number, time: number) => `
    (i64.store (i32.const ${2048 + 48 * index}) (i64.const ${70 + index}))
    (i32.store8 (i32.const ${2056 + 48 * index}) (i32.const 0))
    (i32.store (i32.const ${2064 + 48 * index}) (i32.const ${id}))
    (i64.store (i32.const ${2072 + 48 * index}) (i64.const ${time}))
    (i32.store16 (i32.const ${2088 + 48 * index}) (i32.const 0))`;
const descriptor = (index: number, type: number, fd: number) => `
    (i64.store (i32.const ${2048 + 48 * index}) (i64.const ${80 + index}))
    (i32.store8 (i32.const ${2056 + 48 * index}) (i32.const ${type}))
    (i32.store (i32.const ${2064 + 48 * index}) (i32.const ${fd}))`;
/** Prints who asked, the error and the type of each event. */
const poll = (count: number) => `
    (call $told (call $poll_oneoff (i32.const 2048) (i32.const 3072) (i32.const ${count}) (i32.const 8)))
    (call $print (i32.const 8) (i32.const 4))
    (call $print (i32.const 3072) (i32.const 11))`;

export const WASI_CALLS_PROBE = `(module
  ${Object.entries(CALLS)
    .map(([name, type]) => `(import "wasi_snapshot_preview1" "${name}" (func $${name} ${type}))`)
    .join("\n  ")}
  (memory (export "memory") 1)
  (data (i32.const 1024) "missing")
  (data (i32.const 1040) "probe.txt")
  (data (i32.const 1056) "abcdefgh")
  (data (i32.const 1072) "told\\0a")

  ;; Two buffers, the first of them empty.
  (func $vector (param $at i32) (param $length i32)
    (i64.store (i32.const 0) (i64.const 0))
    (i32.store (i32.const 8) (local.get $at))
    (i32.store (i32.const 12) (local.get $length)))
  (func $print (param $at i32) (param $length i32)
    (i32.store (i32.const 100) (local.get $at))
    (i32.store (i32.const 104) (local.get $length))
    (drop (call $fd_write (i32.const 1) (i32.const 100) (i32.const 1) (i32.const 108))))
  (func $told (param $errno i32)
    (i32.store (i32.const 112) (local.get $errno))
    (call $print (i32.const 112) (i32.const 1)))

  ;; "missing" has 7 letters and "probe.txt" 9: the memory behind each is zero.
  (func (export "_start")
    ;; all but the first argument, which is the name of the program
    (call $told (call $args_sizes_get (i32.const 16) (i32.const 20)))
    (call $print (i32.const 16) (i32.const 8))
    (call $told (call $args_get (i32.const 24) (i32.const 512)))
    (call $print (i32.load (i32.const 28))
      (i32.sub (i32.add (i32.const 512) (i32.load (i32.const 20))) (i32.load (i32.const 28))))
    (call $told (call $environ_sizes_get (i32.const 16) (i32.const 20)))
    (call $print (i32.const 16) (i32.const 8))
    (call $told (call $environ_get (i32.const 24) (i32.const 512)))
    (call $print (i32.load (i32.const 24)) (i32.load (i32.const 20)))

    (call $told (call $fd_prestat_get (i32.const 3) (i32.const 16)))
    (call $print (i32.const 16) (i32.const 8))
    (call $told (call $fd_prestat_dir_name (i32.const 3) (i32.const 24) (i32.load (i32.const 20))))
    (call $print (i32.const 24) (i32.load (i32.const 20)))
    (call $told (call $fd_prestat_get (i32.const 4) (i32.const 16)))

    ${open(MISSING, 0, READ)}
    ${open(FILE, 1 | 8, WRITE)}
    ${write(opened, 1056, 3)}
    ${write(opened, 1059, 3)}
    (call $told (call $fd_close ${opened}))
    ${open(FILE, 0, WRITE, 1)}
    ${write(opened, 1062, 2)}
    (call $told (call $fd_close ${opened}))
    ${open(FILE, 0, READ)}
    ${readAt(opened, 4)}
    ${readAt(opened, 7)}
    ${readAt(opened, 100)}
    ${read(opened)}
    ${read(opened)}
    (call $told (call $fd_close ${opened}))
    (call $told (call $fd_close ${opened}))
    ${open(FILE, 0, WRITE)}
    ${writeAt(opened, 2)}
    ${write(opened, 1056, 3)}
    ${writeAt(opened, 5)}
    (call $told (call $fd_close ${opened}))
    ${readAt("(i32.const 77)", 0)}
    ${writeAt("(i32.const 77)", 0)}
    ${open(FILE, 1 | 4, WRITE)}
    (call $told (call $path_filestat_get (i32.const 3) (i32.const 0) ${MISSING} (i32.const 256)))
    (call $told (call $path_filestat_get (i32.const 3) (i32.const 0) ${FILE} (i32.const 256)))
    (call $print (i32.const 272) (i32.const 1))
    (call $print (i32.const 280) (i32.const 16))

    (call $told (call $clock_time_get (i32.const 0) (i64.const 1) (i32.const 400)))
    ;; The file is younger than a minute.
    (call $told
      (i64.lt_u (i64.sub (i64.load (i32.const 400)) (i64.load (i32.const 304))) (i64.const 60000000000)))
    (call $told (call $clock_time_get (i32.const 1) (i64.const 1) (i32.const 400)))
    ${clock(0, 1, 10_000_000_000)}
    ${clock(1, 0, 20_000_000)}
    ${poll(2)}
    (call $told (call $clock_time_get (i32.const 1) (i64.const 1) (i32.const 408)))
    (call $told
      (i64.ge_u (i64.sub (i64.load (i32.const 408)) (i64.load (i32.const 400))) (i64.const 20000000)))
    (call $told (call $random_get (i32.const 416) (i32.const 32)))
    (call $told (i64.ne (i64.load (i32.const 416)) (i64.load (i32.const 440))))

    ;; Nothing is typed yet: a time ends the first wait, a word the second.
    ${descriptor(1, 1, 0)}
    ${clock(0, 1, 1_000_000)}
    ${poll(2)}
    ${clock(0, 1, 10_000_000_000)}
    ${poll(2)}
    ${read("(i32.const 0)")}
    ${read("(i32.const 0)")}
    ${descriptor(0, 2, 1)}
    ${poll(1)}
    ${write("(i32.const 77)", 1056, 3)}
    ${write("(i32.const 2)", 1072, 5)}
    (call $proc_exit (i32.const 42))))`;
