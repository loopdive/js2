// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9442) A `--target wasi` program as a component of WASI 0.3. Each program runs twice in Wasmtime, as the module the
 * compiler wrote (WASI 0.1) and as the component, and has to say the same. Wasmtime is not on every CI machine: the
 * job `native-messaging smoke` runs these.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
// @ts-expect-error — plain .mjs helper, no type declarations.
import { resolveJco } from "../scripts/lib/jco.mjs";
// @ts-expect-error — plain .mjs helper, no type declarations.
import { toPreview3Component } from "../scripts/wasi-p3-component.mjs";
import { WASI_CALLS_PROBE } from "./helpers/wasi-calls-probe.js";

const jco = resolveJco();
const { parse, componentWit } = await import(pathToFileURL(jco.api).href);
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
  const result = await compile(source, { fileName: "test.ts", target: "wasi", skipSemanticDiagnostics: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result.binary!;
}

interface Run {
  /** What standard input gets, and when: a number is a pause in milliseconds. */
  readonly input?: readonly (Uint8Array | string | number)[];
  readonly options?: readonly string[];
  readonly args?: readonly string[];
}

async function run(binary: Uint8Array, { input = [], options = [], args = [] }: Run) {
  const file = join(work, "program.wasm");
  writeFileSync(file, binary);
  const child = spawn("wasmtime", [...FLAGS, ...options, file, ...args], { cwd: work });
  const [out, err]: [Buffer[], Buffer[]] = [[], []];
  child.stdout.on("data", (bytes) => out.push(bytes));
  child.stderr.on("data", (bytes) => err.push(bytes));
  const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
  for (const part of input) {
    if (typeof part === "number") await sleep(part);
    else child.stdin.write(part);
  }
  child.stdin.end();
  return { status: await ended, out: Buffer.concat(out), err: Buffer.concat(err).toString() };
}

/** What the program says as a component, after comparing it with what it says as a module. */
async function sameAsModule(program: Uint8Array, options: Run = {}) {
  const component = await run(await toPreview3Component(program), options);
  expect(component).toEqual(await run(program, options));
  return component;
}

describe("the component", () => {
  it("asks its host only for the WASI 0.3 interfaces its calls need", async () => {
    const wit: string = await componentWit(await toPreview3Component(await compiled(`console.log("hello");`)));
    const imports = [...wit.matchAll(/^ {2}import (.*);$/gm)].map(([, name]) => name);
    // Beside the output: the clocks and the exit of the loop that waits for timers.
    const interfaces = ["cli/types", "cli/stdout", "cli/stderr", "clocks/monotonic-clock", "clocks/system-clock"];
    expect(imports).toEqual([...interfaces, "cli/exit"].map((name) => `wasi:${name}@0.3.0`));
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
    expect(readFileSync(join(work, "probe.txt"), "utf8")).toBe("abcdefgh");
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
  const program = await compiled(`
    process.stdin.on("data", (chunk: string) => { console.log("data " + chunk); });
    process.stdin.on("end", () => { console.log("end"); });
    setTimeout(() => { console.log("late"); }, 1500);
    setTimeout(() => { console.log("early"); }, 10);
  `);
  // Wasmtime's WASI 0.1 answers a wait for both only once there is input: "early" comes after "one" there.
  const { out } = await run(await toPreview3Component(program), { input: [1000, "one", 1500] });
  expect(out.toString()).toBe("early\ndata one\nlate\nend\n");
});
