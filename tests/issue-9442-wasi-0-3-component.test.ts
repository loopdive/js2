// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9442) A `--target wasi` program as a component of WASI 0.3. Each program runs twice in Wasmtime, as the module the
 * compiler wrote (WASI 0.1) and as the component, and has to say the same. Wasmtime is not on every CI machine: the
 * job `native-messaging smoke` runs these.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { componentWit, parse } from "@bytecodealliance/jco";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs helper, no type declarations.
import { toPreview3Component } from "../scripts/component-model/wasi-p3-component.mjs";
import { type CompileOptions, compile } from "../src/index.js";
import { WASI_CALLS_PROBE } from "./helpers/wasi-calls-probe.js";

const FLAGS = ["run", "-W", "gc=y,function-references=y,tail-call=y,exceptions=y"];

/** 46 is the first with WASI 0.3. */
const wasmtime = (() => {
  try {
    return Number(/\d+/.exec(execFileSync("wasmtime", ["--version"], { encoding: "utf8" }))![0]);
  } catch {
    return 0;
  }
})();

const work = mkdtempSync(join(tmpdir(), "wasi-0-3-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function compiled(source: string): Promise<Uint8Array> {
  const result = await compile(source, {
    fileName: "test.ts",
    target: "wasi",
    skipSemanticDiagnostics: true,
  });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result.binary!;
}

interface Run {
  /** Pause for a number of milliseconds or until the specified text arrives on stdout. */
  readonly input?: readonly (Uint8Array | string | number | { after: string })[];
  readonly options?: readonly string[];
  readonly args?: readonly string[];
}

async function run(binary: Uint8Array, { input = [], options = [], args = [] }: Run) {
  const file = join(work, "program.wasm");
  writeFileSync(file, binary);
  const child = spawn("wasmtime", [...FLAGS, ...options, file, ...args], {
    cwd: work,
    timeout: 30000,
  });
  const [out, err]: [Buffer[], Buffer[]] = [[], []];
  child.stdout.on("data", (bytes) => out.push(bytes));
  child.stderr.on("data", (bytes) => err.push(bytes));
  const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
  for (const part of input) {
    if (typeof part === "number") await sleep(part);
    else if (typeof part === "object" && "after" in part) {
      while (!Buffer.concat(out).includes(part.after)) {
        const received = await Promise.race([once(child.stdout, "data"), ended.then(() => false)]);
        if (!received) throw new Error(`Wasmtime stopped before ${part.after}: ${Buffer.concat(err)}`);
      }
    } else child.stdin.write(part);
  }
  child.stdin.end();
  return {
    status: await ended,
    out: Buffer.concat(out),
    err: Buffer.concat(err).toString(),
  };
}

/** What the program says as a component, after comparing it with what it says as a module. */
async function sameAsModule(program: Uint8Array, options: Run = {}) {
  const component = await run(await toPreview3Component(program), options);
  expect(component).toEqual(await run(program, options));
  return component;
}

async function cliCommand(name: string, source: string, ...options: string[]) {
  const input = join(work, name + ".ts");
  writeFileSync(input, source);
  await promisify(execFile)(process.execPath, [
    "--import",
    "tsx",
    "src/cli.ts",
    input,
    ...options,
    "--target",
    "wasi",
    "--no-performance-report",
    "-o",
    work,
  ]);
  return readFileSync(join(work, name + ".wasm"));
}

describe("WASI command versions", () => {
  const source = 'console.log("ready")';

  it.each([
    ["0.1", undefined],
    ["0.2", "0.2.3"],
    ["0.3", "0.3.0"],
    ["latest", "0.3.3"],
  ] as const)(
    "builds %s through the public compiler API",
    async (wasiVersion, version) => {
      const result = await compile(source, { target: "wasi", wasiVersion });
      expect(result.errors).toEqual([]);
      const core = new WebAssembly.Module(result.binary as BufferSource);
      expect(WebAssembly.Module.imports(core)).toContainEqual({
        module: "wasi_snapshot_preview1",
        name: "fd_write",
        kind: "function",
      });
      if (version) {
        expect(result.wit).toBe(await componentWit(result.component!));
        expect(result.wit).toContain(`import wasi:cli/stdout@${version};`);
        expect(result.wit).toContain(`export wasi:cli/run@${version};`);
        expect(result.wit).not.toContain("wasi_snapshot_preview1");
      } else {
        expect(result.component).toBeUndefined();
        expect(result.wit).toBeUndefined();
      }
      if (wasmtime >= 52) {
        const said = await run(result.component ?? result.binary, {});
        expect(said).toEqual({
          status: 0,
          out: Buffer.from("ready\n"),
          err: "",
        });
      }
    },
    90000,
  );

  it.each([
    [{ wasiVersion: "0.3" }, "requires a WASI command"],
    [{ target: "wasi", wasiVersion: "0.1", component: true }, "core module"],
    [{ target: "wasi", wasiVersion: "0.1", wit: true }, "core module"],
    [{ target: "wasi", wasiVersion: "0.3", component: false }, "require a component"],
    [{ target: "wasi", wasiVersion: "0.4" }, "Unknown WASI version"],
  ] as const)("rejects incompatible requests %j", async (options, reason) => {
    const result = await compile(source, options as CompileOptions);
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain(reason);
    expect(result.component).toBeUndefined();
  });

  it("writes the requested patch version and WIT without core sidecars", async () => {
    const component = await cliCommand("hello", source, "--wasi-version=0.3.2", "--wit");
    const wit = readFileSync(join(work, "hello.wit"), "utf8");
    expect(wit).toBe(await componentWit(component));
    expect(wit).toContain("export wasi:cli/run@0.3.2;");
    expect(
      readdirSync(work)
        .filter((file) => file.startsWith("hello."))
        .sort(),
    ).toEqual(["hello.ts", "hello.wasm", "hello.wit"]);
  }, 90000);
});

describe("the component", () => {
  // (#10639) Only a program that can throw or that sets its status ends through the host.
  it.each([
    ["prints", `console.log("hello");`, []],
    ["throws", `console.log("hello"); throw new Error("no");`, ["cli/exit"]],
    ["exits", `console.log("hello"); process.exit(3);`, ["cli/exit"]],
  ])("asks its host only for the WASI 0.3 interfaces its calls need: one that %s", async (_what, source, exit) => {
    const wit: string = await componentWit(await toPreview3Component(await compiled(source)));
    const imports = [...wit.matchAll(/^ {2}import (.*);$/gm)].map(([, name]) => name);
    // The event loop imports poll_oneoff, which can wait for either stdin or a clock.
    const interfaces = [
      "cli/types",
      "cli/stdin",
      "cli/stdout",
      "cli/stderr",
      "clocks/monotonic-clock",
      "clocks/system-clock",
    ];
    expect(imports).toEqual([...interfaces, ...exit].map((name) => `wasi:${name}@0.3.0`));
    expect(wit).toContain("export wasi:cli/run@0.3.0;");
  });

  it("refuses what it has no answer for, by name", async () => {
    const program = (imports: string, start = "_start") =>
      parse(`(module ${imports} (memory (export "memory") 1) (func (export "${start}")))`);
    const socket = `(import "wasi_snapshot_preview1" "sock_accept" (func (param i32 i32 i32) (result i32)))`;
    await expect(program(socket).then(toPreview3Component)).rejects.toThrow("wasi_snapshot_preview1.sock_accept");
    await expect(program(`(import "env" "f" (func))`).then(toPreview3Component)).rejects.toThrow("env.f");
    await expect(program("", "main").then(toPreview3Component)).rejects.toThrow("does not export `_start`");
  });
});

describe.skipIf(wasmtime < 46)("a program answers the same on WASI 0.1 and 0.3", () => {
  it("can poll stdin without importing fd_read (wasi-testsuite poll_oneoff_stdio)", async () => {
    const core = await parse(`(module
      (import "wasi_snapshot_preview1" "poll_oneoff" (func $poll (param i32 i32 i32 i32) (result i32)))
      (memory (export "memory") 1)
      (func (export "_start")
        ;; One FD_READ subscription for descriptor zero.
        (i32.store8 (i32.const 8) (i32.const 1))
        (if (call $poll (i32.const 0) (i32.const 48) (i32.const 1) (i32.const 80)) (then unreachable))
        (if (i32.ne (i32.load (i32.const 80)) (i32.const 1)) (then unreachable))
        (if (i32.load16_u (i32.const 56)) (then unreachable))
        (if (i32.ne (i32.load8_u (i32.const 58)) (i32.const 1)) (then unreachable))))`);
    expect((await sameAsModule(core, { input: ["x"] })).status).toBe(0);
  });

  it("in every call: arguments, environment, directories, files, time, random numbers, waiting", async () => {
    const said = await sameAsModule(await parse(WASI_CALLS_PROBE), {
      options: ["--dir=.", "--env", "NAME=välue", "--env", "EMPTY="],
      args: ["one", "zwei ü"],
      input: [600, "typed"],
    });
    expect(said.status).toBe(42);
    expect(said.err).toBe("told\n");
    const text = said.out.toString();
    for (const part of ["one\0zwei ü\0", "NAME=välue\0EMPTY=\0", "abcdefgh", "typed"]) expect(text).toContain(part);
    expect(readFileSync(join(work, "probe.txt"), "utf8")).toBe("abcbcabc");
  });

  it("when nobody reads its output any more", async () => {
    const program = await compiled(`for (let i = 0; i < 100000; i++) console.log("a line of some length");`);
    const file = join(work, "pipe.wasm");
    writeFileSync(file, await toPreview3Component(program));
    const child = spawn("wasmtime", [...FLAGS, file]);
    let err = "";
    child.stderr.on("data", (bytes) => (err += bytes));
    child.stdout.once("data", () => child.stdout.destroy());
    expect(await new Promise((resolve) => child.on("close", resolve))).toBe(0);
    expect(err).toBe("");
  });
});

// Wasmtime 46 does not yet, 52 does.
it.skipIf(wasmtime < 52)("on WASI 0.3, timers go off while the program waits for standard input", async () => {
  const component = await cliCommand(
    "timers",
    `
    process.stdin.on("data", (chunk: string) => { console.log("data " + chunk); });
    process.stdin.on("end", () => { console.log("end"); });
    setTimeout(() => { console.log("late"); }, 1500);
    setTimeout(() => { console.log("early"); }, 10);
  `,
    "--wasi-version",
    "0.3",
    "-O0",
  );
  // Wasmtime may spend seconds compiling before the timers even start. Synchronize on the actual timer output.
  const { out, status } = await run(component, {
    input: [{ after: "early\n" }, "one", { after: "late\n" }],
  });
  expect(status).toBe(0);
  expect(out.toString()).toBe("early\ndata one\nlate\nend\n");
});
