// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/node/ (#9884) shows, which is committed: the programs as WebAssembly, what Node prints for
 * the same files, and times of both. About twelve minutes, with up to 6 GB of memory; nothing else may run beside it.
 *
 *   WASMTIME=<Wasmtime 46> npx tsx scripts/node-demo/build.mts [--figures-only]
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import { gzipSync } from "node:zlib";

import { conversation, requestsIn } from "../../website/public/demos/node/builds.js";
import { scratchFolder, sizeOf } from "../lib/demo-figures.mts";
import { measureFigures } from "./figures.mts";
import { PROGRAMS } from "./programs.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEMO = join(REPO_ROOT, "website/public/demos/node");
const BUILDS = join(DEMO, "builds");
const OUT = scratchFolder("node-demo-build");
const PORT = 8080;

type Program = (typeof PROGRAMS)[number];
const sourceOf = (id: string): string => join(DEMO, "program", `${id}.js`);

/** As a user compiles it. In a process of its own, which gives the memory back. */
function compile(program: Program): void {
  const flags = ["--stack-size=8000", "--max-old-space-size=6000", "--import", "tsx"];
  const cli = [join(REPO_ROOT, "src/cli.ts"), sourceOf(program.id), "--target", "wasi", "--out", OUT];
  execFileSync(process.execPath, [...flags, ...cli], { cwd: REPO_ROOT, stdio: "inherit" });
  const wasm = readFileSync(join(OUT, `${program.id}.wasm`));
  writeFileSync(join(BUILDS, `${program.id}.wasm.gz`), gzipSync(wasm, { level: 9 }));
}

/** The first connection to the server may come before it listens. */
async function ask(request: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const socket = connect(PORT, "127.0.0.1");
      socket.write(request);
      return await text(socket);
    } catch (error) {
      if (attempt === 100) throw error;
      await wait(20);
    }
  }
}

async function printedByNode(program: Program): Promise<string> {
  const { args, requestFile, files } = program;
  const folder = mkdtempSync(join(tmpdir(), "js2-node-demo-"));
  if (!requestFile) {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
    return execFileSync(process.execPath, [sourceOf(program.id), ...args], { cwd: folder, encoding: "utf8" });
  }
  const env = { ...process.env, PORT: String(PORT) };
  const server = spawn(process.execPath, [sourceOf(program.id)], { env, stdio: ["ignore", "pipe", "inherit"] });
  const requests = requestsIn(files[requestFile as keyof typeof files]);
  const answers: string[] = [];
  for (const request of requests) answers.push(await ask(request.text));
  server.kill();
  return conversation(await text(server.stdout), requests, answers);
}

mkdirSync(BUILDS, { recursive: true });
if (!process.argv.includes("--figures-only")) for (const program of PROGRAMS) compile(program);
const programs = [];
for (const program of PROGRAMS) {
  const source = readFileSync(sourceOf(program.id));
  const module = readFileSync(join(OUT, `${program.id}.wasm`));
  const gzipBytes = { node: sizeOf("", source).gzipBytes, js2: sizeOf("", module).gzipBytes };
  programs.push({ ...program, gzipBytes, nodeOutput: await printedByNode(program) });
}
const figures = await measureFigures({ sourceOf, folder: OUT });
const engine = `Node ${process.versions.node}`;
const measured = { date: new Date().toISOString().slice(0, 10), processor: cpus()[0]!.model, ...figures };
writeFileSync(join(DEMO, "index.json"), `${JSON.stringify({ node: engine, programs, measured }, null, 2)}\n`);
console.dir(measured, { depth: null });
