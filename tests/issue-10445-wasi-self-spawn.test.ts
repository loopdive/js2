// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FIRST, frames, program } from "./helpers/command-frames.js";
import { describe, expect, it } from "vitest";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { runCommand } from "../src/threads.js";
import { assemble } from "./native-helpers.js";

const file = "/bin/js2";
const entry = "/app.js";
const command = { args: [entry], selfSpawn: file, env: { PARENT: "private" } };
const envPairs = ["TEST=child", "JS2_WASI_SPAWN_FD=2147483646"];
const request = { file, args: [file, entry, "child"], envPairs, streams: ["ignore", "pipe", "pipe"] };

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
    expect(JSON.parse(frames(binary, granted)[3]!)).toMatchObject({ status: 37, signal: null });
    expect(JSON.parse(frames(binary, command)[0]!)).toMatchObject({ denied: true });
    expect(JSON.parse(frames(await parent("/jobs/../jobs/child.js"), granted)[0]!)).toMatchObject({ denied: true });
    expect(frames(binary, { args: [entry], childPrograms })).toEqual(["", "", "", ""]);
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
    const [, output, , header] = await launch([...execArgv, "argument"], cwd);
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
