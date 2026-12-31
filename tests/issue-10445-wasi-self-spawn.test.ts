// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WASI } from "node:wasi";
import { describe, expect, it, vi } from "vitest";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { runCommand, type CommandSurroundings } from "../src/threads.js";
import { assemble } from "./native-helpers.js";

const file = "/bin/js2";
const entry = "/app.js";
const command = { args: [entry], selfSpawn: file, env: { PARENT: "private" } };
const envPairs = ["TEST=child", "JS2_WASI_SPAWN_FD=2147483646"];
const request = { file, args: [file, entry, "child"], envPairs, streams: ["ignore", "pipe", "pipe"] };
/** The number of the first stream of the first child. */
const FIRST = 0x4000_0000;

// The same bytes run twice. The child prints its actual WASI environment to stdout and a marker to stderr.
// The parent stores the answer and what the streams of the child give. Without a grant fd_write must fail.
function program(message: string) {
  const bytes = Buffer.from(message);
  const data = bytes.toString("hex").replace(/../g, (pair) => "\\" + pair);
  return assemble(`(module
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "args_sizes_get" (func $args (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "environ_sizes_get" (func $sizes (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "environ_get" (func $env (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
    (memory (export "memory") 1)
    (data (i32.const 16) "\\0a!")
    (data (i32.const 512) "${data}")
    (func $send (param $fd i32) (param $at i32) (param $length i32) (result i32)
      (i32.store (i32.const 0) (local.get $at))
      (i32.store (i32.const 4) (local.get $length))
      (call $write (local.get $fd) (i32.const 0) (i32.const 1) (i32.const 8)))
    (func $receive (param $fd i32) (param $at i32)
      (i32.store (i32.const 0) (i32.add (local.get $at) (i32.const 4)))
      (i32.store (i32.const 4) (i32.const 4096))
      ;; Until it no longer says that there is nothing yet.
      (loop $again
        (br_if $again (i32.eq (i32.const 6)
          (call $read (local.get $fd) (i32.const 0) (i32.const 1) (local.get $at))))))
    (func (export "_start")
      (drop (call $args (i32.const 0) (i32.const 4)))
      (if (i32.eq (i32.load (i32.const 0)) (i32.const 2)) (then
        (drop (call $sizes (i32.const 0) (i32.const 12)))
        (drop (call $env (i32.const 32) (i32.const 512)))
        (drop (call $send (i32.const 1) (i32.const 512) (i32.load (i32.const 12))))
        (drop (call $send (i32.const 2) (i32.const 17) (i32.const 1)))
        (call $exit (i32.const 19))))
      (if (call $send (i32.const 2147483646) (i32.const 512) (i32.const ${bytes.length})) (then (return)))
      (call $receive (i32.const 2147483646) (i32.const 4096))
      (call $receive (i32.const ${FIRST + 1}) (i32.const 12288))
      (call $receive (i32.const ${FIRST + 2}) (i32.const 20480))
      (call $receive (i32.const ${FIRST + 3}) (i32.const 28672))))`);
}

// Observe the real instance handed to WASI. Only the guest child needs another Node process.
function frames(binary: Uint8Array, options: CommandSurroundings) {
  const start = vi.spyOn(WASI.prototype, "start");
  try {
    expect(runCommand(binary, options)).toBe(0);
    const memory = start.mock.calls[0]![0].exports.memory as WebAssembly.Memory;
    const bytes = Buffer.from(memory.buffer);
    return [4096, 12288, 20480, 28672].map((at) => bytes.toString("utf8", at + 4, at + 4 + bytes.readUInt32LE(at)));
  } finally {
    start.mockRestore();
  }
}

describe("WASI commands with an explicit selfSpawn grant", () => {
  it("asks with Node's argument strings, and not for what a child cannot have", () => {
    let sent: object | undefined;
    const wasi = {
      encode: (s: string) => Buffer.from(s),
      decode: (s: Buffer) => s.toString(),
      BYTES_SIZE: 65536,
      readBytes: () => Buffer.from('{"pid":2,"first":8}'),
      writeBytes: (_fd: number, bytes: Buffer) => (sent = JSON.parse(bytes.toString())),
    };
    const waitForEnd = (_options: object, pipes: object[], ending: number) => ({ pipes, ending });
    const bindings: Record<string, object> = {
      wasi,
      uv: { UV_ENOTSUP: -95 },
      "net/host-stream": {},
      "process/synchronous": { waitForEnd },
    };
    const library = {
      spawnDescriptor: 2147483646,
      process: { execPath: file },
      internalBinding: (id: string) => bindings[id],
    };
    for (const id of ["process/denial", "process/children"]) {
      const made = { exports: {} };
      new Function("module", "requireBuiltin", WASI_LIBRARY.runtime("bindings/" + id)!)(made, { library });
      bindings[id] = made.exports;
    }
    const { runChild } = bindings["process/children"] as { runChild(options: object): object };
    const stdio = [{ type: "ignore" }, { type: "pipe" }, { type: "inherit", fd: 2 }];
    const options = { file, args: [file, entry, 0, undefined, true], envPairs, stdio };
    expect(runChild({ ...options, detached: true })).toMatchObject({ error: -95, pid: 0 });
    expect(sent).toBeUndefined();
    expect(runChild(options)).toEqual({ pid: 2, pipes: [{ index: 1, descriptor: 9 }], ending: 11 });
    expect(sent).toEqual({
      file,
      args: [file, entry, "0", "undefined", "true"],
      envPairs,
      streams: ["ignore", "pipe", 2],
    });
  });

  it("returns a real child's status, isolated environment and separate streams", async () => {
    const [header, output, error, ended] = frames(await program(JSON.stringify(request)), command);
    expect(JSON.parse(header!)).toEqual({ pid: expect.any(Number), first: FIRST });
    expect(JSON.parse(ended!)).toEqual({ status: 19, signal: null, leftInput: false });
    expect(output!.split("\0").sort()).toEqual(["", "JS2_WASI_EXEC_PATH=/bin/js2", "TEST=child"]);
    expect(error).toBe("!");
  });

  it("has no endpoint by default, even with matching guest variables", async () => {
    const env = { JS2_WASI_EXEC_PATH: file, JS2_WASI_SPAWN_FD: "2147483646" };
    expect(frames(await program(JSON.stringify(request)), { args: [entry], env })).toEqual(["", "", "", ""]);
  });

  it.each([
    "{",
    JSON.stringify({ ...request, file: "/bin/other" }),
    JSON.stringify({ ...request, args: [file, "/other.js", "child"] }),
    JSON.stringify({ ...request, args: [file, "-e", "child"] }),
    JSON.stringify({ ...request, streams: undefined }),
  ])("rejects a request outside the grant (%s)", async (message) => {
    expect(JSON.parse(frames(await program(message), command)[0]!)).toEqual({ denied: true });
  });
});
