// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run from the repository root after compiling command.js.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { ask, checkCalls, modes, withServer } from "../../examples/workerd-node/local.mjs";

const example = new URL("../../examples/workerd-node/", import.meta.url);
function checkModule(name) {
  const module = new WebAssembly.Module(readFileSync(new URL(name, example)));
  const imports = WebAssembly.Module.imports(module);
  assert.deepEqual([...new Set(imports.map((entry) => entry.module))], ["wasi_snapshot_preview1"]);
  for (const required of ["sock_accept", "poll_oneoff", "fd_read", "fd_write"]) {
    assert.ok(
      imports.some((entry) => entry.name === required),
      `Missing ${required}`,
    );
  }
  for (const entry of ["_start", "serve"]) {
    assert.ok(
      WebAssembly.Module.exports(module).some((e) => e.name === entry && e.kind === "function"),
      `Missing ${entry}`,
    );
  }
}

const cases = [
  ["GET", "/"],
  ["GET", "/missing?q=%C3%A9"],
  ["HEAD", "/"],
  ["POST", "/echo", ""],
  ["POST", "/echo", "Grüße 🌍"],
  ["POST", "/echo", Uint8Array.from({ length: 65536 }, (_, i) => i % 256)],
  ["GET", "/"],
];

function echoUpload(port, headers) {
  const upload = request({
    host: "127.0.0.1",
    port,
    method: "POST",
    path: "/echo",
    headers,
    signal: AbortSignal.timeout(10000),
  });
  return { upload, reply: once(upload, "response") };
}

async function streamEcho(port) {
  // Withhold the end of the upload until the first bytes have come back.
  const first = Buffer.alloc(16384, 0x41);
  const last = Buffer.from("done");
  const { upload, reply } = echoUpload(port, { "content-length": first.length + last.length });
  upload.write(first);
  const [response] = await reply;
  assert.equal(response.statusCode, 200);
  const chunks = [];
  for await (const chunk of response) {
    if (!chunks.length) {
      // The first instance is still waiting for the tail. A second request
      // must start on another instance and leave the first upload intact.
      const other = await ask(port, "POST", "/echo", "parallel");
      assert.equal(other.calls, 1);
      assert.equal(new TextDecoder().decode(other.answer.bytes), "parallel");
      upload.end(last);
    }
    chunks.push(chunk);
  }
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([first, last]));
}

async function chunkedEcho(port) {
  const { upload, reply } = echoUpload(port);
  upload.write("one");
  upload.end("two");
  const [response] = await reply;
  assert.equal(response.statusCode, 200);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "onetwo");
}

async function headersAt(port, headers) {
  const response = await fetch(`http://127.0.0.1:${port}/headers`, { headers, signal: AbortSignal.timeout(10000) });
  return {
    status: response.status,
    id: response.headers.get("x-request-id"),
    cookies: response.headers.getSetCookie(),
    cache: response.headers.get("cache-control"),
    tag: response.headers.get("etag"),
    text: await response.text(),
  };
}

async function checkHeaders(port, local) {
  const headers = { "X-Request-Id": "id:one" };
  const expected = await headersAt(local, headers);
  assert.equal(expected.id, "id:one");
  assert.equal(expected.cookies.length, 2);
  assert.equal(expected.text, "ok");
  assert.deepEqual(await headersAt(port, headers), expected);
  const conditional = { "If-None-Match": expected.tag };
  const cached = await headersAt(local, conditional);
  assert.equal(cached.status, 304);
  assert.equal(cached.id, null);
  assert.equal(cached.text, "");
  assert.deepEqual(await headersAt(port, conditional), cached);
  assert.deepEqual(await headersAt(port, {}), await headersAt(local, {}));
}

async function compare(mode, port, local) {
  let index = 0;
  for (const args of cases) {
    const { answer: expected } = await ask(local, ...args);
    const { answer, calls } = await ask(port, ...args);
    if (args[1] === "/echo") {
      assert.equal(expected.status, 200);
      assert.deepEqual(expected.bytes, typeof args[2] === "string" ? new TextEncoder().encode(args[2]) : args[2]);
    }
    assert.deepEqual(answer, expected, `${mode}: ${args[0]} ${args[1]}`);
    index++;
    checkCalls(mode, calls, index);
  }
  await checkHeaders(port, local);
  const payloads = ["first", "second"];
  const responses = await Promise.all(payloads.map((body) => ask(port, "POST", "/echo", body)));
  assert.deepEqual(
    responses.map((r) => new TextDecoder().decode(r.answer.bytes)),
    payloads,
  );
  if (mode !== "native") {
    const { answer } = await ask(port, "POST", "/echo", new Uint8Array(65537));
    assert.equal(answer.status, 413);
    const large = await headersAt(port, { "x-large": "x".repeat(16384) });
    assert.equal(large.status, 431);
    await streamEcho(port);
    await chunkedEcho(port);
    console.log(`${mode}: request limit and streaming echo OK`);
  }
  console.log(`${mode}: ${index}/${cases.length} match Node, headers and concurrent echoes OK`);
}

checkModule("command.wasm");
if (modes.includes("original")) checkModule("original.wasm");
if (modes.includes("llhttp")) {
  checkModule("llhttp/original.wasm");
  const parser = new WebAssembly.Module(readFileSync(new URL("llhttp/llhttp.wasm", example)));
  assert.ok(WebAssembly.Module.imports(parser).every((entry) => entry.module === "wasi_snapshot_preview1"));
  const names = WebAssembly.Module.exports(parser).map((entry) => entry.name);
  for (const name of ["reset", "parse", "finish", "buffer", "events"]) assert.ok(names.includes(name), name);
}
await withServer("node", async (local) => {
  for (const mode of modes) await withServer(mode, (port) => compare(mode, port, local));
});
