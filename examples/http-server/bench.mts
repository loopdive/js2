// The server in Node against the compiled one behind `out/host.mjs`: `npx tsx examples/http-server/bench.mts [module …]`.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { fileURLToPath } from "node:url";

const pathOf = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const median = (numbers: number[]): number => numbers.sort((a, b) => a - b)[numbers.length >> 1]!;
const PORT = 8099;
const COLD_STARTS = 7;
const WARM_MILLISECONDS = 4000;

const REQUESTS = [
  ["GET", "/", ""],
  ["GET", "/products", ""],
  ["POST", "/products", '{"name":"Hat","cents":990}'],
  ["POST", "/products", "{"],
  ["GET", "/events", ""],
  ["GET", "/nowhere", ""],
] as const;

type Answer = { status: number; headers: Record<string, unknown>; body: string };

const ask = (agent: Agent, [method, path, body]: (typeof REQUESTS)[number]): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const outgoing = request({ port: PORT, method, path, agent }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        // The program has no calendar yet.
        const { date: _, ...headers } = response.headers;
        resolve({ status: response.statusCode!, headers, body: Buffer.concat(chunks).toString() });
      });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });

async function firstAnswer(agent: Agent): Promise<void> {
  for (;;) {
    try {
      await ask(agent, REQUESTS[0]);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
}

const stop = (server: ChildProcess): Promise<unknown> =>
  new Promise((resolve) => {
    server.on("exit", resolve);
    server.kill();
  });

async function measure(name: string, args: string[]): Promise<Answer[]> {
  const start = () => spawn(process.execPath, args, { env: { ...process.env, PORT: `${PORT}` }, stdio: "ignore" });
  const cold: number[] = [];
  for (let count = COLD_STARTS; count > 0; count--) {
    const agent = new Agent({ keepAlive: true });
    const began = performance.now();
    const server = start();
    await firstAnswer(agent);
    cold.push(performance.now() - began);
    agent.destroy();
    await stop(server);
  }
  const server = start();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  await firstAnswer(agent);
  const answers: Answer[] = [];
  for (const one of REQUESTS) answers.push(await ask(agent, one));
  const warm: number[] = [];
  const end = performance.now() + WARM_MILLISECONDS;
  while (performance.now() < end) {
    const began = performance.now();
    await ask(agent, REQUESTS[1]);
    warm.push(performance.now() - began);
  }
  const memory = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${server.pid}/status`, "utf8"))![1]) / 1024;
  agent.destroy();
  await stop(server);
  console.log(
    `${name}: first answer after ${median(cold).toFixed(0)} ms, then ${median(warm).toFixed(2)} ms per request ` +
      `(${warm.length} requests), ${memory.toFixed(0)} MB`,
  );
  return answers;
}

const expected = await measure("Node", [pathOf("server.cjs")]);
const modules = process.argv.slice(2);
for (const module of modules.length > 0 ? modules : [pathOf("out/server.wasm")]) {
  assert.deepEqual(await measure(module, [pathOf("out/host.mjs"), `${PORT}`, module]), expected);
}
