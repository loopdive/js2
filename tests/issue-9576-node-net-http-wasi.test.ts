// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9576 — Node's own `net` and `http` in a WASI command, on the sockets of its host.

import { describe, expect, it } from "vitest";
import { shippedFiles } from "../src/node/library/library-text.js";
import { WASI_LIBRARY } from "../src/node/library/shipped-library.js";
import { shippedModule } from "../src/node/library/shipped-modules.js";
import type { ClientStep } from "./helpers/scripted-sockets.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

describe("#9576 what a program holds", () => {
  const held = (mentioned = "") =>
    shippedFiles(WASI_LIBRARY, new Map([["net", new Set(["createServer"])]]), (name) => name === mentioned).files.map(
      ({ id }) => id,
    );

  it("has the servers of a cluster only where the program has one", () => {
    expect(held()).not.toContain("child_process");
    expect(held("cluster")).toContain("child_process");
  });

  it("has servers in a program with a system, and in one that is made for Node", () => {
    for (const name of ["dgram", "http", "http2", "https", "net", "tls"]) {
      expect(shippedModule(`node:${name}`, true)).toBe(name);
      expect(shippedModule(name, false, false, true)).toBe(name);
      expect(shippedModule(name, false)).toBeUndefined();
    }
    expect(shippedModule("cluster", false, false, true)).toBeUndefined();
  });
});

/** Without `http`, whose timers would keep the program going by themselves. */
const NET = `import { createServer } from "node:net";
const log = (...parts) => console.log(parts.map(String).join(" "));
// Goes on only while the server does, which it closes behind the last client.
let isLast = false;
const ticking = setInterval(() => {
  if (!isLast) return;
  clearInterval(ticking);
  server.close(() => log("closed"));
}, 20);
ticking.unref();
let count = 0;
const server = createServer((socket) => {
  const id = ++count;
  socket.on("close", (hadError) => {
    log("close", id, hadError);
    if (id === 4) isLast = true;
  });
  socket.once("data", (bytes) => {
    log(id, bytes, socket.localPort > 0);
    if (id === 3) return socket.destroy();
    socket.write("x".repeat(5000) + "\\n");
    if (id === 2) socket.destroySoon();
    else socket.end("bye", () => log("written", id));
  });
});
server.listen(0, "127.0.0.1");
server.unref();
server.ref();
`;

const HTTP = `import http from "node:http";
import { connect, createServer } from "node:net";
const log = (...parts) => console.log(parts.map(String).join(" "));

let count = 0;
const server = http.createServer((request, response) => {
  let body = "";
  response.on("close", () => {
    // Not before: Node closes a connection whose last answer is still on its way.
    if (++count === 6) server.close(() => { log("closed"); inside(); });
  });
  request.on("data", (part) => (body += part));
  request.on("end", () => {
    log(request.method, request.url, body.length, request.headers.host);
    response.sendDate = false;
    response.setHeader("X-Test", "é");
    if (request.url === "/late") setTimeout(() => response.end("late"), 20);
    else if (request.url === "/parts") { response.write("one"); setImmediate(() => response.end("two!")); }
    else response.end(request.url + " " + body.slice(0, 5) + "x".repeat(request.url === "/long" ? 100_000 : 3) + "!");
  });
});
server.on("clientError", (error, socket) => { log(error.code); socket.end("HTTP/1.1 400 Bad Request\\r\\n\\r\\n"); });
server.listen(8080, () => log("listening", server.listening));

// Between the sockets of the program.
function inside() {
  const echo = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (text) => { log("server got", text); socket.write(text.toUpperCase()); });
    socket.on("end", () => socket.end("bye"));
  });
  echo.listen(0, "127.0.0.1", () => {
    const client = connect(echo.address().port, "127.0.0.1", () => client.write("hello"));
    client.setEncoding("utf8").once("data", () => client.end()).on("data", (text) => log("client got", text));
    client.on("close", () => echo.close(ask));
  });
}
function ask() {
  const answering = http.createServer((request, response) => {
    response.writeHead(201, { "Content-Type": "text/plain" });
    request.pipe(response);
  });
  answering.listen(0, "127.0.0.1", () => {
    const { port } = answering.address();
    const request = http.request({ port, host: "127.0.0.1", method: "POST", agent: false }, (response) => {
      log(response.statusCode, response.headers["content-type"]);
      response.setEncoding("utf8").on("data", (text) => log(text));
      response.on("end", () => answering.close(() => log("all closed")));
    });
    request.end("body");
  });
}
`;

const request = (line: string, ...rest: string[]): ClientStep => ({
  send: `${[`${line} HTTP/1.1`, "Host: x", ...rest].join("\r\n")}\r\n\r\n`,
});
const HTTP_CLIENTS: ClientStep[][] = [
  // Two requests on one connection, the second in parts.
  [
    request("GET /a"),
    { until: "xxx!" },
    request("POST /b", "Content-Length: 70000", "Connection: close"),
    { send: "y".repeat(69_999) },
    { send: "z" },
  ],
  [request("GET /long", "Connection: close"), "end"],
  [request("GET /late", "Connection: close")],
  [request("GET /parts", "Connection: close")],
  [{ send: "no http\r\n\r\n" }],
  [request("GET /last", "Connection: close"), "end"],
];

const NET_CLIENTS: ClientStep[][] = [
  [{ send: "one" }, { until: "bye" }, "end"],
  // It sends more after the last that the program reads.
  [{ after: 50 }, { send: "two" }, { until: "x\n" }, { send: "late", mayReset: true }],
  [{ after: 100, stays: true }, { send: "three" }],
  [{ after: 200 }, { send: "four" }],
];

it.each([
  ["net", NET, NET_CLIENTS],
  ["http", HTTP, HTTP_CLIENTS],
])("#9576 `%s` does in a command what it does in Node", { timeout: 1_800_000 }, async (_name, program, clients) => {
  const { wasi, node } = await runOnWasiAndNode(program, { clients });
  // Which of the clients comes first is up to the system.
  expect(wasi.lines.toSorted()).toEqual(node.lines.toSorted());
});
