// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run from the repository root after compiling server.js.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

const example = new URL("../../examples/workerd-node/", import.meta.url);
const module = new WebAssembly.Module(readFileSync(new URL("server.wasm", example)));
const imports = WebAssembly.Module.imports(module);
assert.deepEqual([...new Set(imports.map((entry) => entry.module))], ["wasi_snapshot_preview1"]);
for (const name of ["sock_accept", "poll_oneoff", "fd_read", "fd_write"]) {
  assert.ok(
    imports.some((entry) => entry.name === name),
    `Missing ${name}`,
  );
}

async function ask(port, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, body, signal: AbortSignal.timeout(10000) });
  return {
    status: response.status,
    type: response.headers.get("content-type"),
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

process.env.PORT = "0";
const { server } = await import(new URL("server.js", example));
const worker = spawn(
  process.argv[2] ? resolve(process.argv[2]) : "workerd",
  ["serve", "config.capnp", "--socket-addr=http=127.0.0.1:0", "--control-fd=3"],
  {
    cwd: example,
    stdio: ["ignore", "inherit", "inherit", "pipe"],
  },
);
try {
  const control = createInterface({ input: worker.stdio[3] });
  const [line] = await Promise.race([
    once(control, "line", { signal: AbortSignal.timeout(30000) }),
    once(worker, "exit").then(([code]) => {
      throw new Error(`workerd exited with ${code}`);
    }),
  ]);
  const { port } = JSON.parse(line);
  assert.ok(port > 0);
  if (!server.listening) await once(server, "listening");
  const local = server.address().port;
  const binary = Uint8Array.from({ length: 65536 }, (_, i) => i % 256);
  const cases = [
    ["GET", "/"],
    ["GET", "/missing?q=%C3%A9"],
    ["HEAD", "/"],
    ["POST", "/echo", ""],
    ["POST", "/echo", "Grüße 🌍"],
    ["POST", "/echo", binary],
  ];
  for (const args of cases) {
    const expected = await ask(local, ...args);
    const actual = await ask(port, ...args);
    if (args[1] === "/echo") {
      assert.equal(expected.status, 200);
      assert.deepEqual(expected.bytes, typeof args[2] === "string" ? new TextEncoder().encode(args[2]) : args[2]);
    }
    assert.deepEqual(actual, expected);
    console.log(`${args[0]} ${args[1]}: ${actual.status}, ${actual.bytes.length} bytes match Node`);
  }
  const payloads = ["first", "second"];
  const responses = await Promise.all(payloads.map((body) => ask(port, "POST", "/echo", body)));
  assert.deepEqual(
    responses.map((r) => new TextDecoder().decode(r.bytes)),
    payloads,
  );
  console.log("Concurrent requests kept their own bytes");
  const rejected = await ask(port, "POST", "/echo", new Uint8Array(65537));
  assert.equal(rejected.status, 413);
  console.log("Rejected 65537 bytes with 413");
} finally {
  worker.kill();
  server.close();
}
