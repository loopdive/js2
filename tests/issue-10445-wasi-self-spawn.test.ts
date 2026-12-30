// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { frames, program } from "./helpers/command-frames.js";
import { describe, expect, it } from "vitest";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { runCommand } from "../src/threads.js";
import { assemble } from "./native-helpers.js";

const file = "/bin/js2";
const entry = "/app.js";
const command = { args: [entry], selfSpawn: file, env: { PARENT: "private" } };
const request = { file, args: [file, entry, "child"], envPairs: ["TEST=child", "JS2_WASI_SPAWN_FD=2147483646"] };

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

  it("starts only the registered image under its exact guest name", async () => {
    const name = "/jobs/child.js";
    const bytes = await assemble(`(module
      (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
      (memory (export "memory") 1)
      (func (export "_start") (call $exit (i32.const 37))))`);
    const childPrograms = new Map([[name, bytes]]);
    const parent = (path: string) => program(JSON.stringify({ ...request, args: [file, path, "child"] }));
    const binary = await parent(name);
    const granted = { ...command, childPrograms };
    expect(JSON.parse(frames(binary, granted)[0]!)).toMatchObject({ status: 37, signal: null });
    expect(JSON.parse(frames(binary, command)[0]!)).toMatchObject({ denied: true });
    expect(JSON.parse(frames(await parent("/jobs/../jobs/child.js"), granted)[0]!)).toMatchObject({ denied: true });
    expect(frames(binary, { args: [entry], childPrograms })).toEqual(["", "", ""]);
    for (const bad of [entry, "-e", "relative.js", "/bad\0path"])
      expect(() => runCommand(binary, { ...command, childPrograms: new Map([[bad, bytes]]) })).toThrow(/childPrograms/);
  });

  it("distinguishes eval sources, working directories and flags from script arguments", async () => {
    const cwd = "/work";
    const execArgv = ["--no-warnings", "-e", "throw Error('not host code')"];
    const childEvaluations = [{ cwd, execArgv, binary: await program("") }];
    const launch = async (args: string[], directory?: string) => {
      const binary = await program(
        JSON.stringify({ ...request, cwd: directory, args: [file, ...args], envPairs: ["JS2_WASI_EVAL=wrong"] }),
      );
      return frames(binary, { ...command, childEvaluations });
    };
    const [header, output] = await launch([...execArgv, "argument"], cwd);
    expect(JSON.parse(header!)).toMatchObject({ status: 19 });
    expect(output!.split("\0").sort()).toEqual([
      "",
      "JS2_WASI_EVAL=" + JSON.stringify({ cwd, execArgv }),
      "JS2_WASI_EXEC_PATH=/bin/js2",
    ]);
    const denied = async (args: string[], dir?: string) =>
      expect(JSON.parse((await launch(args, dir))[0]!)).toMatchObject({ denied: true });
    await denied(execArgv);
    await denied(execArgv, "/other");
    await denied(execArgv.slice(1), cwd);
    await denied(["--no-warnings", "-e", "different"], cwd);
    await denied([entry, ...execArgv], cwd);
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
