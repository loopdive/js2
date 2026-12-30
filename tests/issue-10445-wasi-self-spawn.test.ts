// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WASI } from "node:wasi";
import { describe, expect, it, vi } from "vitest";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { runCommand, type CommandSurroundings } from "../src/threads.js";
import { assemble } from "./native-helpers.js";

const file = "/bin/js2";
const entry = "/app.js";
const command = { args: [entry], selfSpawn: file, env: { PARENT: "private" } };
const request = { file, args: [file, entry, "child"], envPairs: ["TEST=child", "JS2_WASI_SPAWN_FD=2147483646"] };

// The same bytes run twice. The child prints its actual WASI environment to stdout and a marker to stderr.
// The parent stores the three frames in its memory. Without a grant fd_write must fail.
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
    (func $receive (param $at i32)
      (i32.store (i32.const 0) (i32.add (local.get $at) (i32.const 4)))
      (i32.store (i32.const 4) (i32.const 4096))
      (drop (call $read (i32.const 2147483646) (i32.const 0) (i32.const 1) (local.get $at))))
    (func (export "_start")
      (drop (call $args (i32.const 0) (i32.const 4)))
      (if (i32.eq (i32.load (i32.const 0)) (i32.const 2)) (then
        (drop (call $sizes (i32.const 0) (i32.const 12)))
        (drop (call $env (i32.const 32) (i32.const 512)))
        (drop (call $send (i32.const 1) (i32.const 512) (i32.load (i32.const 12))))
        (drop (call $send (i32.const 2) (i32.const 17) (i32.const 1)))
        (call $exit (i32.const 19))))
      (if (call $send (i32.const 2147483646) (i32.const 512) (i32.const ${bytes.length})) (then (return)))
      (call $receive (i32.const 4096)) (call $receive (i32.const 12288)) (call $receive (i32.const 20480))))`);
}

// Observe the real instance handed to WASI. Only the guest child needs another Node process.
function frames(binary: Uint8Array, options: CommandSurroundings) {
  const start = vi.spyOn(WASI.prototype, "start");
  try {
    expect(runCommand(binary, options)).toBe(0);
    const memory = start.mock.calls[0]![0].exports.memory as WebAssembly.Memory;
    const bytes = Buffer.from(memory.buffer);
    return [4096, 12288, 20480].map((at) => bytes.toString("utf8", at + 4, at + 4 + bytes.readUInt32LE(at)));
  } finally {
    start.mockRestore();
  }
}

describe("WASI commands with an explicit selfSpawn grant", () => {
  it("uses Node's argument strings and preserves arbitrary bytes across partial reads", () => {
    const module = { exports: {} as { spawn: (options: object) => { output: (Buffer | null)[] } } };
    const chunks = [
      Buffer.from('{"status":0,"signal":null,"pid":2,"out":3,"err":1}'),
      Buffer.from([255]),
      Buffer.from([0, 1]),
      Buffer.from([128]),
    ];
    let sent;
    const wasi = {
      encode: (s: string) => Buffer.from(s),
      decode: (s: Buffer) => s.toString(),
      BYTES_SIZE: 65536,
      readBytes: () => chunks.shift(),
      writeBytes: (_fd: number, bytes: Buffer) => {
        sent = JSON.parse(bytes.toString());
      },
    };
    const wrap = { exports: {} };
    const library = {
      spawnDescriptor: 2147483646,
      internalBinding: (id: string) => (id === "process_wrap" ? wrap.exports : wasi),
    };
    const requireBuiltin = Object.assign(() => ({ Buffer }), { library });
    for (const [id, target] of [
      ["process_wrap", wrap],
      ["spawn_sync", module],
    ] as const) {
      new Function("module", "requireBuiltin", WASI_LIBRARY.runtime("bindings/" + id)!)(target, requireBuiltin);
    }
    const options = { ...request, args: [file, entry, 0, undefined, true], stdio: Array(3).fill({ type: "pipe" }) };
    expect(() => module.exports.spawn({ ...options, shell: true })).toThrow(
      expect.objectContaining({ code: "ERR_ACCESS_DENIED" }),
    );
    expect(sent).toBeUndefined();
    expect(module.exports.spawn(options).output).toEqual([null, Buffer.from([255, 0, 1]), Buffer.from([128])]);
    expect(sent).toEqual({ ...request, args: [file, entry, "0", "undefined", "true"] });
  });

  it("returns a real child's status, isolated environment and separate streams", async () => {
    const [header, output, error] = frames(await program(JSON.stringify(request)), command);
    const reply = JSON.parse(header!);
    expect(reply).toMatchObject({ status: 19, signal: null, out: output!.length, err: 1 });
    expect(reply.pid).toBeGreaterThan(0);
    expect(output!.split("\0").sort()).toEqual(["", "JS2_WASI_EXEC_PATH=/bin/js2", "TEST=child"]);
    expect(error).toBe("!");
  });

  it("passes the configured memory size to a child independently of the child environment", async () => {
    const binary = await program(JSON.stringify(request));
    const totalMemory = 2 ** 34;
    const [, output] = frames(binary, { ...command, totalMemory });
    expect(output!.split("\0")).toContain("JS2_WASI_TOTAL_MEMORY=" + totalMemory);
    for (const invalid of [-1, 0, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
      expect(() => runCommand(binary, { totalMemory: invalid })).toThrow(RangeError);
  });

  it("has no endpoint by default, even with matching guest variables", async () => {
    const env = { JS2_WASI_EXEC_PATH: file, JS2_WASI_SPAWN_FD: "2147483646" };
    expect(frames(await program(JSON.stringify(request)), { args: [entry], env })).toEqual(["", "", ""]);
  });

  it.each([
    "{",
    JSON.stringify({ ...request, file: "/bin/other" }),
    JSON.stringify({ ...request, args: [file, "/other.js", "child"] }),
    JSON.stringify({ ...request, args: [file, "-e", "child"] }),
    JSON.stringify({ ...request, timeout: -1 }),
  ])("rejects a request outside the grant (%s)", async (message) => {
    expect(JSON.parse(frames(await program(message), command)[0]!)).toEqual({ denied: true, out: 0, err: 0 });
  });
});
