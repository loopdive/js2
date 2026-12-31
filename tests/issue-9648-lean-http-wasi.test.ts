// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9648 — a server in a WASI command: js2's lean `http` where the program asks no more of it, else Node's.

import { describe, expect, it } from "vitest";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import type { ClientStep } from "./helpers/scripted-sockets.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const filesOf = (...texts: string[]): string[] => {
  const files = Object.fromEntries(texts.map((text, index) => [`file${index}.ts`, text]));
  return Object.keys(joinNodeModules({ files }, { provided: providedModule }).files);
};
const isLean = (...texts: string[]): boolean => filesOf(...texts).includes(moduleFile("lean/http"));

describe("#9648 which `http` a command gets", () => {
  it.each([
    `import http from "node:http"; http.createServer((q, s) => s.end("x")).listen(8080);`,
    `import { createServer, type IncomingMessage } from "http"; createServer(answer).listen("8080", () => {});`,
    `import { createServer } from "node:http"; import { join } from "node:path"; import { readFileSync } from "node:fs";
     createServer({ keepAliveTimeout: 1 }, f).listen({ port: 1, host: "::" });`,
    `import { createServer } from "node:http"; createServer(async (q, s) => { for await (const part of q) s.write(part); });`,
    `import { createServer } from "node:http"; createServer((q) => q.setEncoding("UTF8").on("data", f).once("end", g));`,
    `import { createServer } from "node:http"; setTimeout(f, 1); createServer(f).on("listening", g);`,
    `import { createServer } from "node:http"; createServer((q) => q.socket.remoteAddress).listen(process.env.PORT || 80);`,
  ])("takes the lean one for %s", (text) => expect(isLean(text)).toBe(true));

  const server = `import { createServer } from "node:http"; const server = createServer(f);`;
  it.each([
    `import http from "node:http"; http.request("x");`,
    `import * as http from "node:http"; print(http);`,
    `import { Server } from "node:http"; new Server(f);`,
    `${server} import { pipeline } from "node:stream";`,
    `${server} server.on("upgrade", f);`,
    `${server} server.on(name, f);`,
    `${server} server.listen("/run/socket");`,
    `${server} server.listen({ path: "/run/socket" });`,
    `${server} createServer({ ...options }, f);`,
    `${server} const options = { noDelay: false };`,
    `${server} source.pipe(response);`,
    `${server} const { trailers } = request;`,
    `${server} request["signal"];`,
    `${server} request.setEncoding("hex");`,
    `${server} process.on("SIGTERM", f);`,
    `${server} server["on"]("upgrade", f);`,
    `${server} server.on!("upgrade", f);`,
    `${server} request.socket.end();`,
    `${server} const { socket } = request;`,
    `${server} server.timeout = 5;`,
    `${server} createServer(options, f);`,
    `${server} const options = { maxHeaderSize: 5 };`,
  ])("takes Node's for %s", (text) => expect(isLean(text)).toBe(false));

  it("takes one for all files", () => expect(isLean(server, `export const f = (q, s) => q.pipe(s);`)).toBe(false));

  it.each([
    "",
    'request.on("data", (part) => { text += part; size += part.length; });',
    'request.on("data", (part) => { text += part.toString(); });',
    "for await (const part of request) response.write(part);",
  ])("leaves out Node's `Buffer` for %s", (text) =>
    expect(filesOf(`${server} ${text}`)).not.toContain(moduleFile("buffer")),
  );
  it.each([
    "Buffer.concat(parts);",
    'request.once("data", (part) => { text += part.toString("base64"); });',
    'request.on("data", (part) => { text += part.toString("utf8", 1, 4); });',
    'request.on("data", (part) => parts.push(part));',
    'request.on("data", f);',
    "for await (const part of request) console.log(part);",
    "for await (part of request);",
    "request[Symbol.asyncIterator]();",
  ])("brings Node's `Buffer` for %s", (text) => expect(filesOf(`${server} ${text}`)).toContain(moduleFile("buffer")));
});

const PROGRAM = `import http, { STATUS_CODES } from "node:http";
import { join } from "node:path";
const log = (...parts) => console.log(parts.map(String).join(" "));
let count = 0;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const server = http.createServer({ keepAliveTimeout: 3000 }, async (request, response) => {
  const { method, url } = request;
  log(method, url, request.httpVersion, JSON.stringify(request.rawHeaders), request.socket.remoteAddress);
  response.sendDate = false;
  response.setHeader("X-Test", "é");
  response.on("finish", () => log("finished", url));
  response.on("close", () => { if (++count === 9) server.close((error) => log("closed", error)); });
  if (method === "POST") {
    const parts = [];
    for await (const part of request) parts.push(part);
    log("read", parts.reduce((sum, part) => sum + part.length, 0), parts[0] instanceof Uint8Array);
    const text = parts.map((part) => part.toString()).join("");
    try {
      const value = JSON.parse(text);
      response.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    } catch (error) { log(error.name); response.writeHead(400).end(); }
  } else if (url === "/stream") {
    for (let i = 0; i < 4; i++) {
      if (!response.write("ä".repeat(i ? 10 : 40_000) + i)) await new Promise((resolve) => response.once("drain", resolve));
      await pause(2);
    }
    response.end();
  } else if (url === "/bytes") {
    response.writeHead(200, ["Content-Length", "8"]).write("é€z", "latin1");
    response.write("0aff", "hex");
    response.end(new Uint8Array([1, 200, 255]));
  } else if (url === "/late") setTimeout(() => response.end("late"), 20);
  else {
    response.statusCode = 404;
    response.setHeader("Set-Cookie", ["a=1", "b=2"]);
    response.end(STATUS_CODES[404] + join("/a", "../b"), () => log("told", response.writableEnded));
    try { response.setHeader("x", "y"); } catch (error) { log(error.code, error.message); }
  }
});
server.on("listening", () => log("listening", server.listening));
server.listen({ port: 8080, host: "127.0.0.1" });
`;

const request = (line: string, ...rest: string[]): ClientStep => ({
  send: `${[`${line} HTTP/1.1`, "Host: x", ...rest].join("\r\n")}\r\n\r\n`,
});
const LAST = "Connection: close";
const CLIENTS: ClientStep[][] = [
  // One after the other on one connection, the second in parts.
  [
    request("GET /a"),
    { until: "/b" },
    request("POST /b", "Content-Length: 11"),
    { send: '{"b":' },
    { send: '"\u00c3\u00a9" }' },
    { until: "201" },
    request("POST /c", LAST, "Transfer-Encoding: chunked"),
    { send: "5\r\n{bad}\r\n0\r\n\r\n" },
  ],
  [request("GET /stream", LAST)],
  [request("GET /bytes"), { until: "\u00ff" }, "end"],
  [request("GET /late"), request("HEAD /d"), request("GET /e", LAST)],
  [{ send: "GET /old HTTP/1.0\r\n\r\n" }],
  [{ send: "no http\r\n\r\n" }],
];

it("#9648 the lean `http` answers in a command as Node does", { timeout: 1_800_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM, { clients: CLIENTS });
  expect(node.lines).toContain("closed undefined");
  // Which of the clients comes first is up to the system.
  expect(wasi.lines.toSorted()).toEqual(node.lines.toSorted());
});
