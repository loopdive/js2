// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** WASI Preview 1 calls implemented with the WASI 0.3 host. Keep the WAT in the lazy adapter bundle. */
export const CALLS_WAT = String.raw`
;; Two memories. $program belongs to the program, which grows it as it likes, so nothing of ours may live there.
;; $own holds what the host returns to us. A stream copies straight from and to $program.
;;
;; A call that has to wait suspends the whole component until the host has an answer: run is an async func, so the
;; host can do other work in the meantime.
  ;; ---- the host ----
  (import "host" "waitable-set.new" (func $waitable-set.new (result i32)))
  (import "host" "waitable-set.wait" (func $waitable-set.wait (param i32 i32) (result i32)))
  (import "host" "waitable-set.poll" (func $waitable-set.poll (param i32 i32) (result i32)))
  (import "host" "waitable.join" (func $waitable.join (param i32 i32)))
  (import "host" "subtask.cancel" (func $subtask.cancel (param i32) (result i32)))
  (import "host" "subtask.drop" (func $subtask.drop (param i32)))

  (import "host" "bytes.new" (func $bytes.new (result i64)))
  (import "host" "bytes.read" (func $bytes.read (param i32 i32 i32) (result i32)))
  (import "host" "bytes.read-own" (func $bytes.read-own (param i32 i32 i32) (result i32)))
  (import "host" "bytes.write" (func $bytes.write (param i32 i32 i32) (result i32)))
  (import "host" "bytes.drop-readable" (func $bytes.drop-readable (param i32)))
  (import "host" "bytes.drop-writable" (func $bytes.drop-writable (param i32)))

  (import "host" "stdin" (func $stdin (param i32)))
  (import "host" "stdout" (func $stdout (param i32) (result i32)))
  (import "host" "stderr" (func $stderr (param i32) (result i32)))
  (import "host" "stdio-result.read" (func $stdio-result.read (param i32 i32) (result i32)))
  (import "host" "stdio-result.drop" (func $stdio-result.drop (param i32)))

  (import "host" "monotonic-now" (func $monotonic-now (result i64)))
  (import "host" "wait-until" (func $wait-until (param i64) (result i32)))
  (import "host" "system-now" (func $system-now (param i32)))
  (import "host" "random-bytes" (func $random-bytes (param i64 i32)))
  (import "host" "environment" (func $environment (param i32)))
  (import "host" "arguments" (func $arguments (param i32)))
  (import "host" "exit" (func $exit (param i32)))

  (import "host" "directories" (func $directories (param i32)))
  (import "host" "open-at" (func $open-at (param i32 i32 i32 i32 i32 i32 i32)))
  (import "host" "file-read" (func $file-read (param i32 i64 i32)))
  (import "host" "file-write" (func $file-write (param i32 i32 i64) (result i32)))
  (import "host" "file-append" (func $file-append (param i32 i32) (result i32)))
  (import "host" "file-result.read" (func $file-result.read (param i32 i32) (result i32)))
  (import "host" "file-result.drop" (func $file-result.drop (param i32)))
  (import "host" "stat-at" (func $stat-at (param i32 i32 i32 i32 i32)))
  (import "host" "descriptor.drop" (func $descriptor.drop (param i32)))

  (import "own" "memory" (memory $own 3))
  (import "own" "free" (func $free))
  (import "own" "keep" (func $keep))
  (import "own" "realloc" (func $realloc (param i32 i32 i32 i32) (result i32)))

  ;; ---- the program ----
  (import "program" "memory" (memory $program 0))
  (import "program" "_start" (func $start))

  ;; ---- $own ----
  ;;   0  what a host call returns (longest: what is known of a file, 112 bytes)
  ;; 128  the event of a wait: the waitable, then its payload
  ;; 1024  the descriptors, 32 bytes each
  ;;   +0 kind  +4 its handle  +8 the result of its stream  +12 flags  +16 offset (i64), or the name of a directory
  ;; 65536  standard input that arrived while the program waited for it, one page
  ;; 131072  what realloc hands out, up to the next free; the names of the directories stay
  (global $kind-closed i32 (i32.const 0))
  (global $kind-input i32 (i32.const 1))
  (global $kind-output i32 (i32.const 2))
  (global $kind-directory i32 (i32.const 3))
  (global $kind-file i32 (i32.const 4))
  (global $flag-append i32 (i32.const 1))
  (global $flag-nonblock i32 (i32.const 4))
  ;; Of our own: an output whose reader is gone.
  (global $flag-gone i32 (i32.const 0x10000))
  (global $max-descriptors i32 (i32.const 1024))

  (global $EAGAIN i32 (i32.const 6))
  (global $EBADF i32 (i32.const 8))
  (global $EINVAL i32 (i32.const 28))
  (global $EMFILE i32 (i32.const 33))
  (global $EPIPE i32 (i32.const 64))
  (global $ESPIPE i32 (i32.const 70))

  ;; P1 number of each error-code, in the order of the WIT files.
  (data (memory $own) (i32.const 256) "\1d\19\40")
  (data (memory $own) (i32.const 260)
    "\02\07\08\0a\10\13\14\16\19\1a\1b\1c\1d\1f\20\22\23\25\2b\2c\2e\30\33\36\37\38\3a\3b\3c\3d\3f\40\45\46\4a\4b\1d")

  ;; P1 number of each descriptor-type.
  (data (memory $own) (i32.const 320) "\01\02\03\00\07\04\06\00")

  (global $waiting (mut i32) (i32.const 0))
  (global $directories-known (mut i32) (i32.const 0))

  ;; ---- standard input ----
  (global $input (mut i32) (i32.const 0))
  (global $input-result (mut i32) (i32.const 0))
  (global $input-pending (mut i32) (i32.const 0))
  (global $input-ended (mut i32) (i32.const 0))
  ;; What of the page at 65536 the program has not read yet.
  (global $input-at (mut i32) (i32.const 0))
  (global $input-length (mut i32) (i32.const 0))

  ;; ---- waiting ----
  (func $set (result i32)
    (if (i32.eqz (global.get $waiting)) (then (global.set $waiting (call $waitable-set.new))))
    (global.get $waiting))

  ;; What a stream or future operation came to; waits where the host answered "blocked" (-1).
  (func $settled (param $waitable i32) (param $status i32) (result i32)
    (if (i32.ne (local.get $status) (i32.const -1)) (then (return (local.get $status))))
    (call $waitable.join (local.get $waitable) (call $set))
    (drop (call $waitable-set.wait (call $set) (i32.const 128)))
    (call $waitable.join (local.get $waitable) (i32.const 0))
    (i32.load $own (i32.const 132)))

  ;; The errno of a stream that has ended. A result is a byte (0: ok), then the number of the error.
  (func $stdio-errno (param $result i32) (result i32)
    (drop (call $settled (local.get $result) (call $stdio-result.read (local.get $result) (i32.const 0))))
    (call $stdio-result.drop (local.get $result))
    (if (result i32) (i32.load8_u $own (i32.const 0))
      (then (i32.load8_u $own offset=256 (i32.load8_u $own (i32.const 1))))
      (else (i32.const 0))))

  (func $file-errno (param $result i32) (result i32)
    (drop (call $settled (local.get $result) (call $file-result.read (local.get $result) (i32.const 0))))
    (call $file-result.drop (local.get $result))
    (call $returned-errno (i32.const 4)))

  ;; The errno of the result<T, error-code> of a file call at 0, whose error is at error: that depends on T.
  (func $returned-errno (param $error i32) (result i32)
    (if (result i32) (i32.load8_u $own (i32.const 0))
      (then (i32.load8_u $own offset=260 (i32.load8_u $own (local.get $error))))
      (else (i32.const 0))))

  ;; ---- descriptors ----
  (func $record (param $fd i32) (result i32)
    (i32.add (i32.const 1024) (i32.shl (local.get $fd) (i32.const 5))))

  (func $kind (param $fd i32) (result i32)
    (if (i32.ge_u (local.get $fd) (global.get $max-descriptors)) (then (return (global.get $kind-closed))))
    (i32.load $own (call $record (local.get $fd))))

  (data (memory $own) (i32.const 1024) "\01")
  (data (memory $own) (i32.const 1056) "\02")
  (data (memory $own) (i32.const 1088) "\02")

  ;; Gives handle the lowest free number; -1 when none is left.
  (func $describe (param $kind i32) (param $handle i32) (param $flags i32) (result i32)
    (local $fd i32) (local $record i32)
    (local.set $fd (i32.const 3))
    (loop $next
      (if (i32.eq (local.get $fd) (global.get $max-descriptors)) (then (return (i32.const -1))))
      (local.set $record (call $record (local.get $fd)))
      (if (i32.load $own (local.get $record))
        (then (local.set $fd (i32.add (local.get $fd) (i32.const 1))) (br $next))))
    (i32.store $own (local.get $record) (local.get $kind))
    (i32.store $own offset=4 (local.get $record) (local.get $handle))
    (i32.store $own offset=12 (local.get $record) (local.get $flags))
    (i64.store $own offset=16 (local.get $record) (i64.const 0))
    (local.get $fd))

  ;; The directories the host gave the program are the descriptors from 3 on, as in Preview 1.
  (func $know-directories
    (local $at i32) (local $left i32) (local $fd i32)
    (if (global.get $directories-known) (then (return)))
    (global.set $directories-known (i32.const 1))
    (call $directories (i32.const 0))
    (local.set $at (i32.load $own (i32.const 0)))
    (local.set $left (i32.load $own (i32.const 4)))
    (block $done
      (loop $next
        (br_if $done (i32.eqz (local.get $left)))
        (local.set $fd (call $describe (global.get $kind-directory) (i32.load $own (local.get $at)) (i32.const 0)))
        (br_if $done (i32.eq (local.get $fd) (i32.const -1)))
        (i64.store $own offset=16 (call $record (local.get $fd)) (i64.load $own offset=4 align=4 (local.get $at)))
        (local.set $at (i32.add (local.get $at) (i32.const 12)))
        (local.set $left (i32.sub (local.get $left) (i32.const 1)))
        (br $next)))
    (call $keep))

  (func $is-directory (param $fd i32) (result i32)
    (call $know-directories)
    (i32.eq (call $kind (local.get $fd)) (global.get $kind-directory)))

  ;; A program asks for 3, 4, ... until there is none.
  (func $fd_prestat_get (param $fd i32) (param $prestat i32) (result i32)
    (if (i32.eqz (call $is-directory (local.get $fd))) (then (return (global.get $EBADF))))
    (i32.store $program (local.get $prestat) (i32.const 0))
    (i32.store $program offset=4 (local.get $prestat) (i32.load $own offset=20 (call $record (local.get $fd))))
    (i32.const 0))

  (func $fd_prestat_dir_name (param $fd i32) (param $into i32) (param $length i32) (result i32)
    (local $record i32)
    (if (i32.eqz (call $is-directory (local.get $fd))) (then (return (global.get $EBADF))))
    (local.set $record (call $record (local.get $fd)))
    (memory.copy $program $own (local.get $into) (i32.load $own offset=16 (local.get $record))
      (call $at-most (local.get $length) (i32.load $own offset=20 (local.get $record))))
    (i32.const 0))

  (func $fd_close (param $fd i32) (result i32)
    (local $kind i32) (local $record i32)
    (local.set $kind (call $kind (local.get $fd)))
    (local.set $record (call $record (local.get $fd)))
    (if (i32.eqz (local.get $kind)) (then (return (global.get $EBADF))))
    (i32.store $own (local.get $record) (global.get $kind-closed))
    (if (i32.eq (local.get $kind) (global.get $kind-output)) (then (return (call $end-output (local.get $fd)))))
    (if (i32.ge_u (local.get $kind) (global.get $kind-directory))
      (then (call $descriptor.drop (i32.load $own offset=4 (local.get $record)))))
    (i32.const 0))

  (func $fd_fdstat_set_flags (param $fd i32) (param $flags i32) (result i32)
    (if (i32.eqz (call $kind (local.get $fd))) (then (return (global.get $EBADF))))
    (i32.store $own offset=12 (call $record (local.get $fd)) (local.get $flags))
    (i32.const 0))

  (func $has-flag (param $fd i32) (param $flag i32) (result i32)
    (i32.and (i32.load $own offset=12 (call $record (local.get $fd))) (local.get $flag)))

  ;; ---- output ----
  ;; The first of count buffers from vectors on that is not empty; its address in the vector list, or -1.
  ;; (0 is an address like any other.)
  (func $filled (param $vectors i32) (param $count i32) (result i32)
    (loop $next
      (if (i32.eqz (local.get $count)) (then (return (i32.const -1))))
      (if (i32.load $program offset=4 (local.get $vectors)) (then (return (local.get $vectors))))
      (local.set $vectors (i32.add (local.get $vectors) (i32.const 8)))
      (local.set $count (i32.sub (local.get $count) (i32.const 1)))
      (br $next))
    (unreachable))

  ;; Whether the last write-all found nobody left to read.
  (global $reader-gone (mut i32) (i32.const 0))

  ;; Writes until all is taken or the reader is gone; answers how many bytes were taken.
  (func $write-all (param $stream i32) (param $from i32) (param $length i32) (result i32)
    (local $taken i32) (local $status i32)
    (loop $more
      (local.set $status
        (call $settled (local.get $stream)
          (call $bytes.write (local.get $stream) (i32.add (local.get $from) (local.get $taken))
            (call $at-most (i32.sub (local.get $length) (local.get $taken)) (i32.const 0x0fffffff)))))
      (local.set $taken (i32.add (local.get $taken) (i32.shr_u (local.get $status) (i32.const 4))))
      (br_if $more
        (i32.and
          (i32.eqz (i32.and (local.get $status) (i32.const 15)))
          (i32.lt_u (local.get $taken) (local.get $length)))))
    (global.set $reader-gone (i32.and (local.get $status) (i32.const 15)))
    (local.get $taken))

  (func $at-most (param $value i32) (param $limit i32) (result i32)
    (select (local.get $value) (local.get $limit) (i32.lt_u (local.get $value) (local.get $limit))))

  ;; One stream per output for as long as the program runs, opened by the first byte.
  (func $write-output (param $fd i32) (param $from i32) (param $length i32) (param $written i32) (result i32)
    (local $record i32) (local $taken i32) (local $ends i64) (local $readable i32) (local $errno i32)
    (local.set $record (call $record (local.get $fd)))
    (if (call $has-flag (local.get $fd) (global.get $flag-gone)) (then (return (global.get $EPIPE))))
    (if (i32.eqz (i32.load $own offset=4 (local.get $record)))
      (then
        (local.set $ends (call $bytes.new))
        (local.set $readable (i32.wrap_i64 (local.get $ends)))
        (i32.store $own offset=4 (local.get $record) (i32.wrap_i64 (i64.shr_u (local.get $ends) (i64.const 32))))
        (i32.store $own offset=8 (local.get $record)
          (if (result i32) (i32.eq (local.get $fd) (i32.const 1))
            (then (call $stdout (local.get $readable)))
            (else (call $stderr (local.get $readable)))))))
    (local.set $taken
      (call $write-all (i32.load $own offset=4 (local.get $record)) (local.get $from) (local.get $length)))
    (i32.store $program (local.get $written) (local.get $taken))
    (if (i32.eqz (global.get $reader-gone)) (then (return (i32.const 0))))
    ;; A stream without a reader takes no further call.
    (local.set $errno (call $end-output (local.get $fd)))
    (i32.store $own offset=12 (local.get $record) (global.get $flag-gone))
    (if (local.get $taken) (then (return (i32.const 0))))
    (select (local.get $errno) (global.get $EPIPE) (local.get $errno)))

  ;; Waits until the host has written what it took.
  (func $end-output (param $fd i32) (result i32)
    (local $record i32)
    (local.set $record (call $record (local.get $fd)))
    (if (i32.eqz (i32.load $own offset=4 (local.get $record))) (then (return (i32.const 0))))
    (call $bytes.drop-writable (i32.load $own offset=4 (local.get $record)))
    (i32.store $own offset=4 (local.get $record) (i32.const 0))
    (call $stdio-errno (i32.load $own offset=8 (local.get $record))))

  ;; A stream of its own for each write, so that its bytes and its error are there when the call returns.
  (func $write-file
    (param $fd i32) (param $from i32) (param $length i32) (param $position i64) (param $written i32) (result i32)
    (local $record i32) (local $taken i32) (local $ends i64) (local $readable i32) (local $writable i32)
    (local $result i32) (local $errno i32)
    (local.set $record (call $record (local.get $fd)))
    (local.set $ends (call $bytes.new))
    (local.set $readable (i32.wrap_i64 (local.get $ends)))
    (local.set $writable (i32.wrap_i64 (i64.shr_u (local.get $ends) (i64.const 32))))
    (local.set $result
      (if (result i32) (call $has-flag (local.get $fd) (global.get $flag-append))
        (then (call $file-append (i32.load $own offset=4 (local.get $record)) (local.get $readable)))
        (else
          (call $file-write (i32.load $own offset=4 (local.get $record)) (local.get $readable)
            (local.get $position)))))
    (local.set $taken (call $write-all (local.get $writable) (local.get $from) (local.get $length)))
    (call $bytes.drop-writable (local.get $writable))
    (local.set $errno (call $file-errno (local.get $result)))
    (if (local.get $errno) (then (return (local.get $errno))))
    (i32.store $program (local.get $written) (local.get $taken))
    (i32.const 0))

  (func $offset (param $fd i32) (result i64)
    (i64.load $own offset=16 (call $record (local.get $fd))))

  ;; The descriptor goes on behind the bytes that a call without an error says it moved. Answers the errno.
  (func $advance (param $fd i32) (param $moved i32) (param $errno i32) (result i32)
    (if (i32.eqz (local.get $errno))
      (then
        (i64.store $own offset=16 (call $record (local.get $fd))
          (i64.add (call $offset (local.get $fd)) (i64.extend_i32_u (i32.load $program (local.get $moved)))))))
    (local.get $errno))

  ;; Whether a call at a position can go on: only a file has positions.
  (func $positioned-errno (param $fd i32) (result i32)
    (local $kind i32)
    (local.set $kind (call $kind (local.get $fd)))
    (if (i32.eq (local.get $kind) (global.get $kind-file)) (then (return (i32.const 0))))
    (if (i32.or
          (i32.eq (local.get $kind) (global.get $kind-input))
          (i32.eq (local.get $kind) (global.get $kind-output)))
      (then (return (global.get $ESPIPE))))
    (global.get $EBADF))

  ;; Takes the first buffer that is not empty: a program has to call again for the rest anyway.
  (func $fd_write (param $fd i32) (param $vectors i32) (param $count i32) (param $written i32) (result i32)
    (local $vector i32) (local $kind i32)
    (local.set $kind (call $kind (local.get $fd)))
    (local.set $vector (call $filled (local.get $vectors) (local.get $count)))
    (if (i32.eq (local.get $vector) (i32.const -1))
      (then (i32.store $program (local.get $written) (i32.const 0)) (return (i32.const 0))))
    (if (i32.eq (local.get $kind) (global.get $kind-output))
      (then
        (return
          (call $write-output (local.get $fd) (i32.load $program (local.get $vector))
            (i32.load $program offset=4 (local.get $vector)) (local.get $written)))))
    (if (i32.eq (local.get $kind) (global.get $kind-file))
      (then
        (return
          (call $advance (local.get $fd) (local.get $written)
            (call $write-file (local.get $fd) (i32.load $program (local.get $vector))
              (i32.load $program offset=4 (local.get $vector)) (call $offset (local.get $fd))
              (local.get $written))))))
    (global.get $EBADF))

  (func $fd_pwrite
    (param $fd i32) (param $vectors i32) (param $count i32) (param $position i64) (param $written i32) (result i32)
    (local $vector i32) (local $errno i32)
    (local.set $errno (call $positioned-errno (local.get $fd)))
    (if (local.get $errno) (then (return (local.get $errno))))
    (local.set $vector (call $filled (local.get $vectors) (local.get $count)))
    (if (i32.eq (local.get $vector) (i32.const -1))
      (then (i32.store $program (local.get $written) (i32.const 0)) (return (i32.const 0))))
    (call $write-file (local.get $fd) (i32.load $program (local.get $vector))
      (i32.load $program offset=4 (local.get $vector)) (local.get $position) (local.get $written)))

  ;; ---- input ----
  (func $open-input
    (if (global.get $input) (then (return)))
    (call $stdin (i32.const 0))
    (global.set $input (i32.load $own (i32.const 0)))
    (global.set $input-result (i32.load $own (i32.const 4))))

  ;; Takes note of what an operation on standard input came to; answers the bytes it brought.
  (func $note-input (param $status i32) (result i32)
    (if (i32.and (local.get $status) (i32.const 15)) (then (global.set $input-ended (i32.const 1))))
    (i32.shr_u (local.get $status) (i32.const 4)))

  (func $note-page (param $status i32)
    (global.set $input-pending (i32.const 0))
    (global.set $input-at (i32.const 0))
    (global.set $input-length (call $note-input (local.get $status))))

  ;; Asks for a page ahead, unless there is something to read. Whether there is.
  (func $input-ready (result i32)
    (local $status i32)
    (if (i32.or (global.get $input-length) (global.get $input-ended)) (then (return (i32.const 1))))
    (if (i32.eqz (global.get $input-pending))
      (then
        (call $open-input)
        (local.set $status (call $bytes.read-own (global.get $input) (i32.const 65536) (i32.const 65536)))
        (if (i32.ne (local.get $status) (i32.const -1))
          (then (call $note-page (local.get $status)) (return (i32.const 1))))
        (global.set $input-pending (i32.const 1))))
    ;; It may have arrived since the last look.
    (call $waitable.join (global.get $input) (call $set))
    (if (call $waitable-set.poll (call $set) (i32.const 128))
      (then (call $note-page (i32.load $own (i32.const 132)))))
    (call $waitable.join (global.get $input) (i32.const 0))
    (i32.eqz (global.get $input-pending)))

  (func $read-input (param $into i32) (param $length i32) (param $read i32) (result i32)
    (local $got i32) (local $errno i32)
    (if (call $has-flag (i32.const 0) (global.get $flag-nonblock))
      (then (if (i32.eqz (call $input-ready)) (then (return (global.get $EAGAIN))))))
    (if (global.get $input-pending)
      (then (call $note-page (call $settled (global.get $input) (i32.const -1)))))
    (if (global.get $input-length)
      (then
        (local.set $got (call $at-most (local.get $length) (global.get $input-length)))
        (memory.copy $program $own (local.get $into) (i32.add (i32.const 65536) (global.get $input-at))
          (local.get $got))
        (global.set $input-at (i32.add (global.get $input-at) (local.get $got)))
        (global.set $input-length (i32.sub (global.get $input-length) (local.get $got))))
      (else
        (call $open-input)
        (if (i32.eqz (global.get $input-ended))
          (then
            (local.set $got
              (call $note-input
                (call $settled (global.get $input)
                  (call $bytes.read (global.get $input) (local.get $into) (local.get $length)))))))))
    (i32.store $program (local.get $read) (local.get $got))
    ;; Zero bytes are the end, or the error that ended the stream; the error is told once.
    (if (i32.and (i32.eqz (local.get $got)) (i32.ne (global.get $input-result) (i32.const 0)))
      (then
        (local.set $errno (call $stdio-errno (global.get $input-result)))
        (global.set $input-result (i32.const 0))))
    (local.get $errno))

  (func $read-file
    (param $fd i32) (param $into i32) (param $length i32) (param $position i64) (param $read i32) (result i32)
    (local $record i32) (local $stream i32) (local $result i32) (local $status i32) (local $got i32) (local $errno i32)
    (local.set $record (call $record (local.get $fd)))
    (call $file-read (i32.load $own offset=4 (local.get $record)) (local.get $position) (i32.const 0))
    (local.set $stream (i32.load $own (i32.const 0)))
    (local.set $result (i32.load $own (i32.const 4)))
    (local.set $status
      (call $settled (local.get $stream)
        (call $bytes.read (local.get $stream) (local.get $into) (local.get $length))))
    (local.set $got (i32.shr_u (local.get $status) (i32.const 4)))
    (call $bytes.drop-readable (local.get $stream))
    (if (i32.eqz (local.get $got))
      (then (local.set $errno (call $file-errno (local.get $result))))
      (else (call $file-result.drop (local.get $result))))
    (i32.store $program (local.get $read) (local.get $got))
    (local.get $errno))

  (func $readable-length (param $vector i32) (result i32)
    (call $at-most (i32.load $program offset=4 (local.get $vector)) (i32.const 0x0fffffff)))

  (func $fd_read (param $fd i32) (param $vectors i32) (param $count i32) (param $read i32) (result i32)
    (local $vector i32) (local $kind i32) (local $into i32) (local $length i32)
    (local.set $kind (call $kind (local.get $fd)))
    (local.set $vector (call $filled (local.get $vectors) (local.get $count)))
    (if (i32.eq (local.get $vector) (i32.const -1))
      (then (i32.store $program (local.get $read) (i32.const 0)) (return (i32.const 0))))
    (local.set $into (i32.load $program (local.get $vector)))
    (local.set $length (call $readable-length (local.get $vector)))
    (if (i32.eq (local.get $kind) (global.get $kind-input))
      (then (return (call $read-input (local.get $into) (local.get $length) (local.get $read)))))
    (if (i32.eq (local.get $kind) (global.get $kind-file))
      (then
        (return
          (call $advance (local.get $fd) (local.get $read)
            (call $read-file (local.get $fd) (local.get $into) (local.get $length) (call $offset (local.get $fd))
              (local.get $read))))))
    (global.get $EBADF))

  (func $fd_pread
    (param $fd i32) (param $vectors i32) (param $count i32) (param $position i64) (param $read i32) (result i32)
    (local $vector i32) (local $errno i32)
    (local.set $errno (call $positioned-errno (local.get $fd)))
    (if (local.get $errno) (then (return (local.get $errno))))
    (local.set $vector (call $filled (local.get $vectors) (local.get $count)))
    (if (i32.eq (local.get $vector) (i32.const -1))
      (then (i32.store $program (local.get $read) (i32.const 0)) (return (i32.const 0))))
    (call $read-file (local.get $fd) (i32.load $program (local.get $vector))
      (call $readable-length (local.get $vector)) (local.get $position) (local.get $read)))

  ;; ---- files ----
  (func $own-copy (param $from i32) (param $length i32) (result i32)
    (local $copy i32)
    (local.set $copy (call $realloc (i32.const 0) (i32.const 0) (i32.const 1) (local.get $length)))
    (memory.copy $own $program (local.get $copy) (local.get $from) (local.get $length))
    (local.get $copy))

  ;; Without the numbers of device and file, which 0.3 does not tell: they are 0.
  (func $path_filestat_get
    (param $directory i32) (param $lookup i32) (param $path i32) (param $path-length i32) (param $stat i32)
    (result i32)
    (local $errno i32)
    (if (i32.eqz (call $is-directory (local.get $directory))) (then (return (global.get $EBADF))))
    (call $stat-at (i32.load $own offset=4 (call $record (local.get $directory))) (local.get $lookup)
      (call $own-copy (local.get $path) (local.get $path-length)) (local.get $path-length) (i32.const 0))
    (local.set $errno (call $returned-errno (i32.const 8)))
    (call $free)
    (if (local.get $errno) (then (return (local.get $errno))))
    (memory.fill $program (local.get $stat) (i32.const 0) (i32.const 64))
    (i32.store8 $program offset=16 (local.get $stat) (i32.load8_u $own offset=320 (i32.load8_u $own (i32.const 8))))
    (i64.store $program offset=24 (local.get $stat) (i64.load $own (i32.const 24)))
    (i64.store $program offset=32 (local.get $stat) (i64.load $own (i32.const 32)))
    (i64.store $program offset=40 (local.get $stat) (call $optional-time (i32.const 40)))
    (i64.store $program offset=48 (local.get $stat) (call $optional-time (i32.const 64)))
    (i64.store $program offset=56 (local.get $stat) (call $optional-time (i32.const 88)))
    (i32.const 0))

  (func $path_open
    (param $directory i32) (param $lookup i32) (param $path i32) (param $path-length i32) (param $open i32)
    (param $rights i64) (param $inherited i64) (param $flags i32) (param $opened i32) (result i32)
    (local $errno i32) (local $fd i32)
    (if (i32.eqz (call $is-directory (local.get $directory))) (then (return (global.get $EBADF))))
    ;; Both versions number how to look up and how to open the same way. Of the rights only reading (bit 1) and
    ;; writing (bit 6) are left, as flags 1 and 2.
    (call $open-at
      (i32.load $own offset=4 (call $record (local.get $directory)))
      (local.get $lookup) (call $own-copy (local.get $path) (local.get $path-length)) (local.get $path-length)
      (local.get $open)
      (i32.or
        (i32.and (i32.wrap_i64 (i64.shr_u (local.get $rights) (i64.const 1))) (i32.const 1))
        (i32.and (i32.wrap_i64 (i64.shr_u (local.get $rights) (i64.const 5))) (i32.const 2)))
      (i32.const 0))
    (local.set $errno (call $returned-errno (i32.const 4)))
    (call $free)
    (if (local.get $errno) (then (return (local.get $errno))))
    (local.set $fd
      (call $describe (global.get $kind-file) (i32.load $own (i32.const 4)) (local.get $flags)))
    (if (i32.eq (local.get $fd) (i32.const -1))
      (then (call $descriptor.drop (i32.load $own (i32.const 4))) (return (global.get $EMFILE))))
    (i32.store $program (local.get $opened) (local.get $fd))
    (i32.const 0))

  ;; ---- time ----
  ;; Nanoseconds since 1970.
  (func $real-now (result i64)
    (call $system-now (i32.const 0))
    (call $nanoseconds (i32.const 0)))

  (func $nanoseconds (param $instant i32) (result i64)
    (i64.add
      (i64.mul (i64.load $own (local.get $instant)) (i64.const 1000000000))
      (i64.extend_i32_u (i32.load $own offset=8 (local.get $instant)))))

  ;; 0 where the host does not know.
  (func $optional-time (param $option i32) (result i64)
    (if (result i64) (i32.load8_u $own (local.get $option))
      (then (call $nanoseconds (i32.add (local.get $option) (i32.const 8))))
      (else (i64.const 0))))

  (func $clock_time_get (param $clock i32) (param $precision i64) (param $time i32) (result i32)
    (if (i32.gt_u (local.get $clock) (i32.const 1)) (then (return (global.get $EINVAL))))
    (i64.store $program (local.get $time)
      (if (result i64) (local.get $clock) (then (call $monotonic-now)) (else (call $real-now))))
    (i32.const 0))

  ;; When a clock subscription is due, on the monotonic clock. now is one reading for all subscriptions of a call.
  (func $due (param $subscription i32) (param $now i64) (result i64)
    (local $timeout i64) (local $clock-now i64) (local $sum i64)
    (local.set $timeout (i64.load $program offset=24 (local.get $subscription)))
    (if (i32.and (i32.load16_u $program offset=40 (local.get $subscription)) (i32.const 1))
      (then
        (if (i32.load $program offset=16 (local.get $subscription)) (then (return (local.get $timeout))))
        (local.set $clock-now (call $real-now))
        (if (i64.le_u (local.get $timeout) (local.get $clock-now)) (then (return (local.get $now))))
        (local.set $timeout (i64.sub (local.get $timeout) (local.get $clock-now)))))
    (local.set $sum (i64.add (local.get $now) (local.get $timeout)))
    ;; A sum that wrapped is later than any time.
    (select (local.get $sum) (i64.const -1) (i64.ge_u (local.get $sum) (local.get $now))))

  ;; Waits for standard input or for deadline (-1: none), whichever is first.
  (func $wait-for-any (param $for-input i32) (param $deadline i64)
    (local $timer i32) (local $status i32)
    (if (i64.ne (local.get $deadline) (i64.const -1))
      (then
        (local.set $status (call $wait-until (local.get $deadline)))
        ;; 2: it has returned already, and there is no task to wait for.
        (if (i32.eq (i32.and (local.get $status) (i32.const 15)) (i32.const 2)) (then (return)))
        (local.set $timer (i32.shr_u (local.get $status) (i32.const 4)))
        (call $waitable.join (local.get $timer) (call $set))))
    (if (local.get $for-input) (then (call $waitable.join (global.get $input) (call $set))))
    (loop $again
      (drop (call $waitable-set.wait (call $set) (i32.const 128)))
      (if (i32.ne (i32.load $own (i32.const 128)) (local.get $timer))
        (then (call $note-page (i32.load $own (i32.const 132))))
        ;; A task also tells that it has started (1).
        (else (br_if $again (i32.lt_u (i32.load $own (i32.const 132)) (i32.const 2))) (local.set $status (i32.const 2)))))
    (if (local.get $for-input) (then (call $waitable.join (global.get $input) (i32.const 0))))
    (if (local.get $timer)
      (then
        (call $waitable.join (local.get $timer) (i32.const 0))
        (if (i32.ne (local.get $status) (i32.const 2)) (then (drop (call $subtask.cancel (local.get $timer)))))
        (call $subtask.drop (local.get $timer)))))

  ;; 0: clock, 1: readable, 2: writable. Only a clock and standard input can make a program wait.
  (func $poll_oneoff (param $subscriptions i32) (param $events i32) (param $count i32) (param $written i32) (result i32)
    (local $now i64) (local $deadline i64) (local $due i64) (local $index i32) (local $at i32) (local $type i32)
    (local $for-input i32) (local $ready i32) (local $fd i32) (local $found i32)
    (if (i32.eqz (local.get $count)) (then (return (global.get $EINVAL))))
    (local.set $now (call $monotonic-now))
    (local.set $deadline (i64.const -1))
    (loop $next
      (local.set $at (i32.add (local.get $subscriptions) (i32.mul (local.get $index) (i32.const 48))))
      (if (i32.eqz (i32.load8_u $program offset=8 (local.get $at)))
        (then
          (local.set $due (call $due (local.get $at) (local.get $now)))
          (if (i64.lt_u (local.get $due) (local.get $deadline)) (then (local.set $deadline (local.get $due)))))
        (else
          (if (call $is-input (local.get $at))
            (then
              (if (call $input-ready) (then (local.set $ready (i32.const 1))))
              (local.set $for-input (i32.const 1)))
            (else (local.set $ready (i32.const 1))))))
      (local.set $index (i32.add (local.get $index) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $index) (local.get $count))))
    (if (i32.and (i32.eqz (local.get $ready)) (i64.gt_u (local.get $deadline) (local.get $now)))
      (then (call $wait-for-any (local.get $for-input) (local.get $deadline))))
    ;; The same subscriptions again: what is due now?
    (local.set $index (i32.const 0))
    (local.set $due (call $monotonic-now))
    (loop $next
      (local.set $at (i32.add (local.get $subscriptions) (i32.mul (local.get $index) (i32.const 48))))
      (local.set $type (i32.load8_u $program offset=8 (local.get $at)))
      (local.set $fd (i32.load $program offset=16 (local.get $at)))
      (if
        (if (result i32) (i32.eqz (local.get $type))
          (then (i64.le_u (call $due (local.get $at) (local.get $now)) (local.get $due)))
          (else
            (if (result i32) (call $is-input (local.get $at))
              (then (i32.eqz (global.get $input-pending)))
              (else (i32.const 1)))))
        (then
          (memory.fill $program (local.get $events) (i32.const 0) (i32.const 32))
          (i64.store $program (local.get $events) (i64.load $program (local.get $at)))
          (i32.store8 $program offset=10 (local.get $events) (local.get $type))
          (if (local.get $type)
            (then
              (if (i32.eqz (call $kind (local.get $fd)))
                (then (i32.store16 $program offset=8 (local.get $events) (global.get $EBADF))))
              (if (call $is-input (local.get $at))
                (then
                  (i64.store $program offset=16 (local.get $events) (i64.extend_i32_u (global.get $input-length)))
                  ;; 1: the other side has hung up.
                  (i32.store16 $program offset=24 (local.get $events)
                    (i32.and (global.get $input-ended) (i32.eqz (global.get $input-length))))))))
          (local.set $events (i32.add (local.get $events) (i32.const 32)))
          (local.set $found (i32.add (local.get $found) (i32.const 1)))))
      (local.set $index (i32.add (local.get $index) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $index) (local.get $count))))
    (i32.store $program (local.get $written) (local.get $found))
    (i32.const 0))

  (func $is-input (param $subscription i32) (result i32)
    (i32.and
      (i32.eq (i32.load8_u $program offset=8 (local.get $subscription)) (i32.const 1))
      (i32.eq (call $kind (i32.load $program offset=16 (local.get $subscription))) (global.get $kind-input))))

  ;; ---- the rest ----
  ;; The host may answer with fewer bytes than asked for.
  (func $random_get (param $into i32) (param $length i32) (result i32)
    (local $got i32)
    (block $done
      (loop $more
        (br_if $done (i32.eqz (local.get $length)))
        (call $random-bytes (i64.extend_i32_u (call $at-most (local.get $length) (i32.const 65536))) (i32.const 0))
        (local.set $got (i32.load $own (i32.const 4)))
        (memory.copy $program $own (local.get $into) (i32.load $own (i32.const 0)) (local.get $got))
        (call $free)
        (local.set $into (i32.add (local.get $into) (local.get $got)))
        (local.set $length (i32.sub (local.get $length) (local.get $got)))
        (br $more)))
    (i32.const 0))

  ;; A list of the host at 0, as Preview 1 wants it: (a) for arguments, (name=value) for the environment, each with
  ;; a zero behind it. An entry has $strings strings of 8 bytes each. The program asks for the sizes first; both calls
  ;; ask the host anew.
  (func $list-end (param $strings i32) (result i32)
    (i32.add (i32.load $own (i32.const 0))
      (i32.mul (i32.load $own (i32.const 4)) (i32.shl (local.get $strings) (i32.const 3)))))

  (func $sizes (param $strings i32) (param $count i32) (param $size i32) (result i32)
    (local $at i32) (local $end i32) (local $bytes i32)
    (local.set $at (i32.load $own (i32.const 0)))
    (local.set $end (call $list-end (local.get $strings)))
    (block $done
      (loop $next
        (br_if $done (i32.eq (local.get $at) (local.get $end)))
        (local.set $bytes
          (i32.add (local.get $bytes) (i32.add (i32.load $own offset=4 (local.get $at)) (i32.const 1))))
        (local.set $at (i32.add (local.get $at) (i32.const 8)))
        (br $next)))
    (call $free)
    (i32.store $program (local.get $count) (i32.load $own (i32.const 4)))
    (i32.store $program (local.get $size) (local.get $bytes))
    (i32.const 0))

  (func $strings (param $strings i32) (param $list i32) (param $into i32) (result i32)
    (local $at i32) (local $end i32)
    (local.set $at (i32.load $own (i32.const 0)))
    (local.set $end (call $list-end (local.get $strings)))
    (block $done
      (loop $next
        (br_if $done (i32.eq (local.get $at) (local.get $end)))
        (i32.store $program (local.get $list) (local.get $into))
        (local.set $list (i32.add (local.get $list) (i32.const 4)))
        (if (i32.eq (local.get $strings) (i32.const 2))
          (then
            (local.set $into (call $put (local.get $into) (local.get $at) (i32.const 61)))
            (local.set $at (i32.add (local.get $at) (i32.const 8)))))
        (local.set $into (call $put (local.get $into) (local.get $at) (i32.const 0)))
        (local.set $at (i32.add (local.get $at) (i32.const 8)))
        (br $next)))
    (call $free)
    (i32.const 0))

  (func $environ_sizes_get (param $count i32) (param $size i32) (result i32)
    (call $environment (i32.const 0))
    (call $sizes (i32.const 2) (local.get $count) (local.get $size)))

  (func $environ_get (param $list i32) (param $into i32) (result i32)
    (call $environment (i32.const 0))
    (call $strings (i32.const 2) (local.get $list) (local.get $into)))

  (func $args_sizes_get (param $count i32) (param $size i32) (result i32)
    (call $arguments (i32.const 0))
    (call $sizes (i32.const 1) (local.get $count) (local.get $size)))

  (func $args_get (param $list i32) (param $into i32) (result i32)
    (call $arguments (i32.const 0))
    (call $strings (i32.const 1) (local.get $list) (local.get $into)))

  ;; Copies the string at string and last behind it; answers where it ends.
  (func $put (param $into i32) (param $string i32) (param $last i32) (result i32)
    (memory.copy $program $own (local.get $into) (i32.load $own (local.get $string))
      (i32.load $own offset=4 (local.get $string)))
    (local.set $into (i32.add (local.get $into) (i32.load $own offset=4 (local.get $string))))
    (i32.store8 $program (local.get $into) (local.get $last))
    (i32.add (local.get $into) (i32.const 1)))

  (func $end-outputs
    (drop (call $end-output (i32.const 1)))
    (drop (call $end-output (i32.const 2))))

  (func $proc_exit (param $status i32)
    (call $end-outputs)
    (call $exit (local.get $status))
    (unreachable))

  ;; wasi:cli/run: 0 is ok.
  (func (export "run") (result i32)
    (call $start)
    (call $end-outputs)
    (i32.const 0))
`;
