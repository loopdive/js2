// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The times on the page /demos/node/ (#9884), each of a whole process in milliseconds: with small and with much input. */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Agent, get } from "node:http";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";

import { median } from "../lib/demo-figures.mts";
import { PROGRAMS } from "./programs.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SAMPLES = 5;
const PORT = 8080;
/** The last release with sockets for WASI 0.1. */
const WASMTIME = process.env.WASMTIME ?? "wasmtime";
const WASM_FEATURES = ["-W", "gc=y,function-references=y,tail-call=y,exceptions=y"];

type Command = readonly [string, ...string[]];
type Times = readonly [number, number];
interface Places {
  readonly sourceOf: (id: string) => string;
  /** Where the modules are, and room for what is measured. */
  readonly folder: string;
}

const rounded = (milliseconds: number): number => Number(milliseconds.toPrecision(3));

async function timed(work: () => unknown): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

async function medianOf(work: () => Promise<number>): Promise<number> {
  const times = [];
  for (let sample = 0; sample < SAMPLES; sample++) times.push(await work());
  return rounded(median(times));
}

const agent = new Agent({ keepAlive: true, maxSockets: 1 });
const answer = (): Promise<string> =>
  new Promise((done, fail) => {
    get({ port: PORT, host: "127.0.0.1", path: "/tasks", agent }, (response) => done(text(response))).on("error", fail);
  });

/** Asks until the server listens. */
async function firstAnswer(server: ChildProcess): Promise<void> {
  while (server.exitCode === null) {
    try {
      await answer();
      return;
    } catch {
      await wait(1);
    }
  }
  throw new Error(`the server ended with ${server.exitCode}`);
}

async function serverTimes([command, ...args]: Command): Promise<Times> {
  const start = () =>
    spawn(command, args, { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "ignore", "inherit"] });
  const stop = async (server: ChildProcess) => {
    const ended = new Promise((done) => server.once("exit", done));
    server.kill();
    await ended;
  };
  const first = await medianOf(async () => {
    let server!: ChildProcess;
    const time = await timed(() => firstAnswer((server = start())));
    await stop(server);
    return time;
  });
  const server = start();
  await firstAnswer(server);
  const requests: number[] = [];
  for (const end = performance.now() + 4000; performance.now() < end; ) requests.push(await timed(answer));
  await stop(server);
  return [first, rounded(median(requests))];
}

/** With each of `inputs` as the last argument. */
async function commandTimes(command: (input: string) => Command, inputs: readonly [string, string]): Promise<Times> {
  const run = (input: string) =>
    medianOf(() =>
      timed(() => {
        const [file, ...args] = command(input);
        const { status, signal } = spawnSync(file, args, { stdio: "ignore" });
        // `run-wasi.mjs` ends itself by a signal.
        if (status !== 0 && signal !== "SIGKILL") throw new Error(`${args.join(" ")} ended with ${status ?? signal}`);
      }),
    );
  return [await run(inputs[0]), await run(inputs[1])];
}

function writeFiles(folder: string, files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
}

export async function measureFigures({ sourceOf, folder }: Places) {
  const root = join(folder, "inputs");
  rmSync(root, { recursive: true, force: true });
  const [, report, pack] = PROGRAMS;
  writeFiles(join(root, "small"), report!.files);
  cpSync(join(REPO_ROOT, "src"), join(root, "large"), { recursive: true });
  const log = pack!.files["access.log" as keyof typeof pack.files] as string;
  writeFiles(root, { "small.log": log, "large.log": log.repeat(Math.ceil(1e6 / log.length)).slice(0, 1e6) });

  const moduleOf = (id: string) => join(folder, `${id}.wasm`);
  const machineCode = join(folder, "server.cwasm");
  if (!existsSync(machineCode))
    execFileSync(WASMTIME, ["compile", ...WASM_FEATURES, moduleOf("server"), "-o", machineCode]);
  const sockets = ["-S", `preview2=n,tcplisten=127.0.0.1:${PORT}`];
  const node = process.execPath;
  const both = async (id: string, inputs: readonly [string, string]) => ({
    node: await commandTimes((input) => [node, sourceOf(id), join(root, input)], inputs),
    js2: await commandTimes(
      (input) => [node, "--no-warnings", join(import.meta.dirname, "run-wasi.mjs"), moduleOf(id), root, input],
      inputs,
    ),
  });
  return {
    samples: SAMPLES,
    times: {
      server: {
        node: await serverTimes([node, sourceOf("server")]),
        js2: await serverTimes([WASMTIME, "run", ...WASM_FEATURES, ...sockets, "--allow-precompiled", machineCode]),
      },
      report: await both("report", ["small", "large"]),
      pack: await both("pack", ["small.log", "large.log"]),
    },
  };
}
