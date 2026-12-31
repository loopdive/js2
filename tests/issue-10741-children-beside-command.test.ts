// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10741: a WASI command starts itself anew and goes on beside the child; its streams are descriptors. */
import { WASI } from "node:wasi";
import { describe, expect, it, vi } from "vitest";
import { type CommandSurroundings, runCommand } from "../src/threads.js";
import { assemble } from "./native-helpers.js";

const [file, entry] = ["/bin/js2", "/app.js"];
const SPAWN = 2147483646;

/** With "child" for an argument it hands back in capitals what it reads from `stream`, and ends with 7. */
const program = (stream: number) =>
  assemble(`(module
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "fd_close" (func $close (param i32) (result i32)))
    (import "wasi_snapshot_preview1" "sock_shutdown" (func $shut (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "poll_oneoff" (func $poll (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "args_sizes_get" (func $args (param i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
    (memory (export "memory") 1)
    (func (export "_start") (local $at i32)
      (drop (call $args (i32.const 0) (i32.const 4)))
      (if (i32.eq (i32.load (i32.const 0)) (i32.const 1)) (then (return)))
      (loop $again
        ;; Waits for the stream.
        (i32.store8 (i32.const 108) (i32.const 1))
        (i32.store (i32.const 116) (i32.const ${stream}))
        (if (i32.ne (i32.const 0) (call $poll (i32.const 100) (i32.const 200) (i32.const 1) (i32.const 300)))
          (then (call $exit (i32.const 8))))
        (i32.store (i32.const 0) (i32.const 1024))
        (i32.store (i32.const 4) (i32.const 512))
        (if (i32.ne (i32.const 0) (call $read (i32.const ${stream}) (i32.const 0) (i32.const 1) (i32.const 8)))
          (then (call $exit (i32.const 9))))
        (if (i32.eqz (i32.load (i32.const 8))) (then (call $exit (i32.const 7))))
        (local.set $at (i32.const 0))
        (loop $next
          (i32.store8 (i32.add (i32.const 1024) (local.get $at))
            (i32.and (i32.load8_u (i32.add (i32.const 1024) (local.get $at))) (i32.const 223)))
          (local.set $at (i32.add (local.get $at) (i32.const 1)))
          (br_if $next (i32.lt_u (local.get $at) (i32.load (i32.const 8)))))
        (i32.store (i32.const 4) (i32.load (i32.const 8)))
        (drop (call $write (i32.const ${stream || 1}) (i32.const 0) (i32.const 1) (i32.const 8)))
        (br $again))))`);

type Call = (...operands: number[]) => number;
/** The calls of a command that runs, for a test in its place. */
class Command {
  readonly #calls: Record<string, Call>;
  readonly #memory: WebAssembly.Memory;
  constructor(calls: Record<string, Call>, memory: WebAssembly.Memory) {
    [this.#calls, this.#memory] = [calls, memory];
  }
  get #view() {
    return new DataView(this.#memory.buffer);
  }
  #move(name: string, descriptor: number, size: number): number {
    this.#view.setUint32(0, 4096, true);
    this.#view.setUint32(4, size, true);
    const error = this.#calls[name]!(descriptor, 0, 1, 8);
    return error === 0 ? this.#view.getUint32(8, true) : -error;
  }
  write(descriptor: number, text: string): number {
    const bytes = Buffer.from(text);
    new Uint8Array(this.#memory.buffer).set(bytes, 4096);
    return this.#move("fd_write", descriptor, bytes.length);
  }
  /** The text, or a number below 0 for an error. */
  read(descriptor: number): string | number {
    const size = this.#move("fd_read", descriptor, 4096);
    return size < 0 ? size : Buffer.from(this.#memory.buffer, 4096, size).toString();
  }
  /** Waits at most `ms` for something to read from `descriptors`: the places of those that have something. */
  wait(ms: number, ...descriptors: number[]): number[] {
    const [at, events] = [16384, 20480];
    new Uint8Array(this.#memory.buffer, at, 4096).fill(0);
    for (const [index, descriptor] of [...descriptors, 1].entries()) {
      const isClock = index === descriptors.length;
      this.#view.setBigUint64(at + 48 * index, BigInt(index), true);
      this.#view.setUint8(at + 48 * index + 8, isClock ? 0 : 1);
      this.#view.setUint32(at + 48 * index + 16, descriptor, true);
      if (isClock) this.#view.setBigUint64(at + 48 * index + 24, BigInt(ms * 1e6), true);
    }
    expect(this.#calls.poll_oneoff!(at, events, descriptors.length + 1, 8)).toBe(0);
    return Array.from({ length: this.#view.getUint32(8, true) }, (_, index) =>
      Number(this.#view.getBigUint64(events + 32 * index, true)),
    );
  }
  /** All that comes from `descriptor` until its end. */
  readAll(descriptor: number): string {
    let all = "";
    for (;;) {
      expect(this.wait(20_000, descriptor)).toEqual([0]);
      const part = this.read(descriptor);
      if (part === "" || typeof part === "number") return all + (part || "");
      all += part;
    }
  }
  ask(request: unknown): Record<string, number | boolean | undefined> {
    this.write(SPAWN, JSON.stringify(request));
    return JSON.parse(String(this.read(SPAWN)));
  }
  start(streams: unknown, more: object = {}) {
    return this.ask({ file, args: [file, entry, "child"], envPairs: [], streams, ...more });
  }
  end(descriptor: number): void {
    this.#calls.sock_shutdown!(descriptor, 2);
  }
  close(descriptor: number): void {
    this.#calls.fd_close!(descriptor);
  }
}

/** Lets `act` stand for the code of the command that starts the children. */
function runAs(binary: Uint8Array, act: (command: Command) => void, given: CommandSurroundings = { selfSpawn: file }) {
  const imports = vi.spyOn(WASI.prototype, "getImportObject");
  const start = vi.spyOn(WASI.prototype, "start").mockImplementation((instance) => {
    const { wasi_snapshot_preview1: calls } = imports.mock.results[0]!.value as Record<string, Record<string, Call>>;
    act(new Command(calls!, instance.exports.memory as WebAssembly.Memory));
    return 0;
  });
  try {
    expect(runCommand(binary, { args: [entry], ...given })).toBe(0);
  } finally {
    start.mockRestore();
    imports.mockRestore();
  }
}

describe("#10741 a child beside its command", () => {
  it("talks to it over its streams and hears how it ended", async () => {
    runAs(await program(0), (command) => {
      const { pid, first } = command.start(["pipe", "pipe", "pipe"]) as { pid: number; first: number };
      expect(pid).toBeGreaterThan(0);
      const [input, output, error, ended] = [first, first + 1, first + 2, first + 3];
      expect(command.read(output)).toBe(-6);
      expect(command.wait(0, output)).toEqual([1]);
      expect(command.write(input, "hello")).toBe(5);
      expect(command.wait(20_000, ended, output)).toEqual([1]);
      expect(command.read(output)).toBe("HELLO");
      command.write(input, "again");
      command.end(input);
      expect(command.readAll(output)).toBe("AGAIN");
      expect(command.readAll(error)).toBe("");
      expect(JSON.parse(command.readAll(ended))).toEqual({ status: 7, signal: null });
      for (const one of [input, output, error, ended]) command.close(one);
    });
  });

  it("has more streams than three, for both directions, and several children at once", async () => {
    runAs(await program(3), (command) => {
      const kinds = ["ignore", "ignore", 2, "pipe"];
      const firsts = [1, 2].map(() => (command.start(kinds) as { first: number }).first);
      for (const first of firsts) command.write(first + 3, "x".repeat(4000));
      for (const first of firsts) {
        command.end(first + 3);
        expect(command.readAll(first + 3)).toBe("X".repeat(4000));
        expect(JSON.parse(command.readAll(first + 4))).toEqual({ status: 7, signal: null });
      }
    });
  });

  it("ends one with a signal, and knows no other process", async () => {
    runAs(await program(0), (command) => {
      const { pid, first } = command.start(["pipe", "pipe", "pipe"]) as { pid: number; first: number };
      expect(command.ask({ kill: process.pid, signal: 0 })).toMatchObject({ error: -3 });
      expect(command.ask({ kill: pid, signal: 0 })).toMatchObject({ error: 0 });
      expect(command.ask({ kill: pid, signal: 15 })).toMatchObject({ error: 0 });
      expect(JSON.parse(command.readAll(first + 3))).toEqual({ status: null, signal: "SIGTERM" });
      expect(command.ask({ kill: pid, signal: 15 })).toMatchObject({ error: -3 });
    });
  });

  it("starts nothing but the command itself, with streams that it may have", async () => {
    runAs(await program(0), (command) => {
      const three = ["pipe", "pipe", "pipe"];
      for (const [streams, more] of [
        [three, { file: "/bin/sh" }],
        [three, { args: [file, "-e", "1"] }],
        [["pipe", "pipe"], {}],
        [["pipe", "pipe", 5], {}],
        [Array(40).fill("pipe"), {}],
        ["pipe", {}],
      ] as [unknown, object][])
        expect(command.start(streams, more)).toMatchObject({ denied: true });
      expect(command.ask({ kill: "1", signal: 15 })).toMatchObject({ denied: true });
    });
  });

  it("refuses a request that is no object", async () => {
    runAs(await program(0), (command) => {
      for (const request of [5, "x", true, null]) expect(command.ask(request)).toMatchObject({ denied: true });
    });
  });

  it("takes only what there is room for, and does not wait at its end for a child that reads nothing", async () => {
    // The child does not read its stdin.
    runAs(await program(3), (command) => {
      const { first } = command.start(["pipe", "ignore", 2, "pipe"]) as { first: number };
      const big = "x".repeat(50_000);
      let written = 0;
      for (let size = 1; size > 0 || written === 0; written += Math.max(size, 0)) size = command.write(first, big);
      expect(written).toBeGreaterThanOrEqual(1024 * 1024);
      expect(written).toBeLessThan(1024 * 1024 + 300_000);
      expect(command.write(first, "x")).toBe(-6);
      // The command ends here, and does not wait for the child to read.
    });
  });

  it("keeps what a child sent when a write to it fails", async () => {
    runAs(await program(3), (command) => {
      const { pid, first } = command.start(["ignore", "ignore", 2, "pipe"]) as { pid: number; first: number };
      command.write(first + 3, "hello");
      expect(command.wait(20_000, first + 3)).toEqual([0]);
      command.ask({ kill: pid, signal: 9 });
      expect(JSON.parse(command.readAll(first + 4))).toEqual({ status: null, signal: "SIGKILL" });
      while (command.write(first + 3, "late") > 0);
      expect(command.write(first + 3, "later")).toBe(-64);
      expect(command.readAll(first + 3)).toBe("HELLO");
    });
  });

  it("ends the children that are left with the command", async () => {
    const pids: number[] = [];
    runAs(await program(0), (command) => {
      for (let count = 0; count < 3; count++) pids.push(command.start(["pipe", "pipe", "pipe"]).pid as number);
    });
    expect(pids).toHaveLength(3);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  });

  it("starts none where the process of the host may not", async () => {
    const has = vi.fn(() => false);
    Object.defineProperty(process, "permission", { value: { has }, configurable: true });
    try {
      runAs(await program(0), (command) => {
        expect(command.start(["pipe", "pipe", "pipe"])).toMatchObject({ error: -13 });
      });
    } finally {
      Reflect.deleteProperty(process, "permission");
    }
    expect(has).toHaveBeenCalledWith("child");
  });
});
