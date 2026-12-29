// Launch a local HTTP server on an ephemeral port. The control pipe tells us
// when it can accept connections, leaving the first request for the caller.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

const configs = {
  fresh: ["compare.capnp", "fresh"],
  persistent: ["config.capnp"],
  native: ["compare.capnp", "native"],
  original: ["original.capnp"],
  llhttp: ["llhttp.capnp"],
  scalar: ["scalar.capnp"],
  joined: ["joined.capnp"],
  pool: ["pool.capnp"],
};

const executable = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
export const modes = ["native", "fresh", "persistent"];
if (process.argv.includes("--original")) modes.push("original");
if (process.argv.includes("--llhttp")) modes.push("llhttp");
if (process.argv.includes("--joined")) modes.push("scalar", "joined");

export function checkCalls(mode, calls, index) {
  const expected = mode === "native" || mode === "node" ? 0 : mode === "fresh" ? 1 : index;
  assert.equal(calls, expected, `${mode} request ${index}: unexpected instance reuse`);
}

export async function withServer(mode, use, { multithreaded = false } = {}) {
  const node = mode === "node";
  const worker = spawn(
    node ? process.execPath : executable ? resolve(executable) : "workerd",
    node
      ? ["node-server.mjs"]
      : [
          "serve",
          ...configs[mode],
          ...(multithreaded ? ["--multithreaded"] : []),
          "--socket-addr=http=127.0.0.1:0",
          "--control-fd=3",
        ],
    { cwd: import.meta.dirname, stdio: ["ignore", "inherit", "inherit", "pipe"], env: { ...process.env, PORT: "0" } },
  );
  const exit = once(worker, "exit");
  const control = createInterface({ input: worker.stdio[3] });
  try {
    const [line] = await Promise.race([
      once(control, "line", { signal: AbortSignal.timeout(30000) }),
      exit.then(([code]) => {
        throw new Error(`${mode} exited with ${code}`);
      }),
    ]);
    const { port } = JSON.parse(line);
    if (!(port > 0)) throw new Error(`Unexpected ${mode} control message: ${line}`);
    return await use(port);
  } finally {
    control.close();
    if (worker.kill()) await exit;
  }
}

export async function ask(port, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, body, signal: AbortSignal.timeout(10000) });
  return {
    calls: Number(response.headers.get("x-wasm-request")),
    answer: {
      status: response.status,
      type: response.headers.get("content-type"),
      bytes: new Uint8Array(await response.arrayBuffer()),
    },
  };
}
