// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `calls.ts` asks its host, by WASI 0.3 interface: the import of the component, and how each of its functions
// becomes one of core Wasm. An interface is only imported by a program whose calls need it (`neededBy`).

export interface Interface {
  neededBy: string[];
  imports: string;
  functions: Record<string, { canon: string; type: string }>;
}

const OWN = "(memory $own) (realloc $realloc)";
const named = (name: string) => `"wasi:${name}@VERSION"`;

/** An operation on a stream or a result: it never blocks by itself, `calls.ts` waits. */
const builtin = (canon: string, type: string) => ({ canon, type });
/** A function of the interface `$from`. */
const call = (from: string, name: string, type: string, options = "") => ({
  canon: `lower (func $${from} "${name}") ${options}`,
  type,
});

const CLI_ERRORS = `
  (import ${named("cli/types")} (instance $cli-types
    (type $errors (enum "io" "illegal-byte-sequence" "pipe"))
    (export "error-code" (type (eq $errors)))))
  (alias export $cli-types "error-code" (type $cli-error))
  (type $stdio-result (future (result (error $cli-error))))`;

const usingCliErrors = (id: string, name: string, signature: string) => `
  (import ${named(`cli/${name}`)} (instance $${id}
    (alias outer 1 $cli-error (type $errors))
    (export "error-code" (type $error (eq $errors)))
    (export ${signature})))`;

const output = (name: string) =>
  usingCliErrors(
    name,
    name,
    `"write-via-stream" (func (param "data" (stream u8)) (result (future (result (error $error)))))`,
  );

const SYSTEM_CLOCK = `
  (import ${named("clocks/system-clock")} (instance $system
    (type $time (record (field "seconds" s64) (field "nanoseconds" u32)))
    (export "instant" (type $instant (eq $time)))
    (export "now" (func (result $instant)))))
  (alias export $system "instant" (type $instant))`;

const FILE_CALLS = ["fd_prestat_dir_name", "fd_prestat_get", "path_filestat_get", "path_open"];

const FILES = `
  (import ${named("filesystem/types")} (instance $files
    (export "descriptor" (type $descriptor (sub resource)))
    (type $errors (variant
      (case "access") (case "already") (case "bad-descriptor") (case "busy") (case "deadlock") (case "quota")
      (case "exist") (case "file-too-large") (case "illegal-byte-sequence") (case "in-progress") (case "interrupted")
      (case "invalid") (case "io") (case "is-directory") (case "loop") (case "too-many-links") (case "message-size")
      (case "name-too-long") (case "no-device") (case "no-entry") (case "no-lock") (case "insufficient-memory")
      (case "insufficient-space") (case "not-directory") (case "not-empty") (case "not-recoverable")
      (case "unsupported") (case "no-tty") (case "no-such-device") (case "overflow") (case "not-permitted")
      (case "pipe") (case "read-only") (case "invalid-seek") (case "text-file-busy") (case "cross-device")
      (case "other" (option string))))
    (export "error-code" (type $error (eq $errors)))
    (type $path-flags-type (flags "symlink-follow"))
    (export "path-flags" (type $path-flags (eq $path-flags-type)))
    (type $open-flags-type (flags "create" "directory" "exclusive" "truncate"))
    (export "open-flags" (type $open-flags (eq $open-flags-type)))
    (type $descriptor-flags-type (flags
      "read" "write" "file-integrity-sync" "data-integrity-sync" "requested-write-sync" "mutate-directory"))
    (export "descriptor-flags" (type $descriptor-flags (eq $descriptor-flags-type)))
    (type $descriptor-type-type (variant
      (case "block-device") (case "character-device") (case "directory") (case "fifo") (case "symbolic-link")
      (case "regular-file") (case "socket") (case "other" (option string))))
    (export "descriptor-type" (type $descriptor-type (eq $descriptor-type-type)))
    (alias outer 1 $instant (type $outer-instant))
    (export "instant" (type $time (eq $outer-instant)))
    (type $stat-type (record
      (field "type" $descriptor-type) (field "link-count" u64) (field "size" u64)
      (field "data-access-timestamp" (option $time)) (field "data-modification-timestamp" (option $time))
      (field "status-change-timestamp" (option $time))))
    (export "descriptor-stat" (type $stat (eq $stat-type)))
    (export "[method]descriptor.stat-at" (func async
      (param "self" (borrow $descriptor)) (param "path-flags" $path-flags) (param "path" string)
      (result (result $stat (error $error)))))
    (export "[method]descriptor.open-at" (func async
      (param "self" (borrow $descriptor)) (param "path-flags" $path-flags) (param "path" string)
      (param "open-flags" $open-flags) (param "flags" $descriptor-flags)
      (result (result (own $descriptor) (error $error)))))
    (export "[method]descriptor.read-via-stream" (func
      (param "self" (borrow $descriptor)) (param "offset" u64)
      (result (tuple (stream u8) (future (result (error $error)))))))
    (export "[method]descriptor.write-via-stream" (func
      (param "self" (borrow $descriptor)) (param "data" (stream u8)) (param "offset" u64)
      (result (future (result (error $error))))))
    (export "[method]descriptor.append-via-stream" (func
      (param "self" (borrow $descriptor)) (param "data" (stream u8))
      (result (future (result (error $error))))))))
  (alias export $files "descriptor" (type $descriptor))
  (alias export $files "error-code" (type $file-error))
  (type $file-result (future (result (error $file-error))))
  (import ${named("filesystem/preopens")} (instance $directories
    (alias outer 1 $descriptor (type $outer))
    (export "descriptor" (type $descriptor (eq $outer)))
    (export "get-directories" (func (result (list (tuple (own $descriptor) string)))))))`;

// A command can subscribe to stdin without ever importing fd_read.
const INPUT_CALLS = ["fd_read", "poll_oneoff"];

/** In the order in which the component imports them. */
export const INTERFACES: Interface[] = [
  {
    neededBy: [...INPUT_CALLS, "fd_write"],
    imports: CLI_ERRORS,
    functions: {
      "stdio-result.read": builtin("future.read $stdio-result async (memory $own)", "(param i32 i32) (result i32)"),
      "stdio-result.drop": builtin("future.drop-readable $stdio-result", "(param i32)"),
    },
  },
  {
    neededBy: INPUT_CALLS,
    imports: usingCliErrors(
      "stdin",
      "stdin",
      `"read-via-stream" (func (result (tuple (stream u8) (future (result (error $error))))))`,
    ),
    functions: {
      stdin: call("stdin", "read-via-stream", "(param i32)", "(memory $own)"),
    },
  },
  ...["stdout", "stderr"].map((name) => ({
    neededBy: ["fd_write"],
    imports: output(name),
    functions: {
      [name]: call(name, "write-via-stream", "(param i32) (result i32)"),
    },
  })),
  {
    neededBy: ["clock_time_get", "poll_oneoff"],
    imports: `
  (import ${named("clocks/monotonic-clock")} (instance $monotonic
    (export "now" (func (result u64)))
    (export "wait-until" (func async (param "when" u64)))))`,
    functions: {
      "monotonic-now": call("monotonic", "now", "(result i64)"),
      "wait-until": call("monotonic", "wait-until", "(param i64) (result i32)", "async"),
    },
  },
  {
    neededBy: ["clock_time_get", "poll_oneoff", ...FILE_CALLS],
    imports: SYSTEM_CLOCK,
    functions: {
      "system-now": call("system", "now", "(param i32)", "(memory $own)"),
    },
  },
  {
    neededBy: ["random_get"],
    imports: `
  (import ${named("random/random")} (instance $random
    (export "get-random-bytes" (func (param "max-len" u64) (result (list u8))))))`,
    functions: {
      "random-bytes": call("random", "get-random-bytes", "(param i64 i32)", OWN),
    },
  },
  {
    neededBy: ["args_get", "args_sizes_get", "environ_get", "environ_sizes_get"],
    imports: `
  (import ${named("cli/environment")} (instance $environment
    (export "get-environment" (func (result (list (tuple string string)))))
    (export "get-arguments" (func (result (list string))))))`,
    functions: {
      environment: call("environment", "get-environment", "(param i32)", OWN),
      arguments: call("environment", "get-arguments", "(param i32)", OWN),
    },
  },
  {
    neededBy: ["proc_exit"],
    imports: `
  (import ${named("cli/exit")} (instance $exit
    (export "exit-with-code" (func (param "status-code" u8)))))`,
    functions: { exit: call("exit", "exit-with-code", "(param i32)") },
  },
  {
    neededBy: FILE_CALLS,
    imports: FILES,
    functions: {
      directories: call("directories", "get-directories", "(param i32)", OWN),
      "open-at": call("files", "[method]descriptor.open-at", "(param i32 i32 i32 i32 i32 i32 i32)", OWN),
      "stat-at": call("files", "[method]descriptor.stat-at", "(param i32 i32 i32 i32 i32)", OWN),
      "file-read": call("files", "[method]descriptor.read-via-stream", "(param i32 i64 i32)", "(memory $own)"),
      "file-write": call("files", "[method]descriptor.write-via-stream", "(param i32 i32 i64) (result i32)"),
      "file-append": call("files", "[method]descriptor.append-via-stream", "(param i32 i32) (result i32)"),
      "file-result.read": builtin(`future.read $file-result async ${OWN}`, "(param i32 i32) (result i32)"),
      "file-result.drop": builtin("future.drop-readable $file-result", "(param i32)"),
      "descriptor.drop": builtin("resource.drop $descriptor", "(param i32)"),
    },
  },
];

/** What the component model itself provides, without an interface. */
export const BUILTINS = {
  "waitable-set.new": "waitable-set.new",
  "waitable-set.wait": "waitable-set.wait (memory $own)",
  "waitable-set.poll": "waitable-set.poll (memory $own)",
  "waitable.join": "waitable.join",
  "subtask.cancel": "subtask.cancel",
  "subtask.drop": "subtask.drop",
  "bytes.new": "stream.new $bytes",
  "bytes.read": "stream.read $bytes async (memory $program-memory)",
  "bytes.read-own": "stream.read $bytes async (memory $own)",
  "bytes.write": "stream.write $bytes async (memory $program-memory)",
  "bytes.drop-readable": "stream.drop-readable $bytes",
  "bytes.drop-writable": "stream.drop-writable $bytes",
};
