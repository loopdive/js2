// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What programs do with requests and responses, one after the other by name. Each answers what it has seen.
"use strict";

/** What `action` gives, or the error it throws. */
function outcome(action, response) {
  try {
    const result = action();
    return result === response ? "the response" : String(result);
  } catch (error) {
    return `${error.name} ${error.code} ${error.message}`;
  }
}
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** What the request before saw after its answer, for `/seen`. */
let seen = [];

module.exports = (http) => ({
  "": (request, response) => response.end("Hello ✓\n"),

  // Headers.
  headers(request, response) {
    response.setHeader("X-A", 1);
    response.setHeader("x-a", [2, "3"]);
    response.setHeader("Set-Cookie", ["a=1", "b=2"]);
    response.setHeader("B", "é");
    response.end("ü");
  },
  "headers-before-bytes"(request, response) {
    response.setHeader("B", "é");
    response.end(Buffer.from("ü"));
  },
  "headers-read"(request, response) {
    response.setHeader("Ab", [1, 2]);
    response.setHeader("Cd", "x");
    response.appendHeader("cd", "y");
    response.appendHeader("ef", "z");
    response.setHeaders(new Map([["gh", "1"]]));
    response.removeHeader("Ef");
    const { statusCode, headersSent, finished } = response;
    const names = [response.hasHeader("AB"), response.hasHeader("ef"), response.getHeaderNames()];
    response.end(
      JSON.stringify([response.getHeader("ab"), names, response.getHeaders(), statusCode, headersSent, finished]),
    );
  },
  "headers-refused"(request, response) {
    const refused = [
      () => response.setHeader("a b", "1"),
      () => response.setHeader("", "1"),
      () => response.setHeader(5, "1"),
      () => response.setHeader("a", undefined),
      () => response.setHeader("a", "1\r\nb: 2"),
      () => response.setHeader("a", "✓"),
      () => response.writeHead(99),
      () => response.writeHead(200, "a\n"),
      () => response.write(null),
      () => response.write(5),
      () => response.end(5),
    ].map((action) => outcome(action, response));
    response.statusMessage = undefined;
    response.end(JSON.stringify(refused));
  },
  "headers-sent"(request, response) {
    response.writeHead(200, { a: 1 });
    const late = [
      () => response.setHeader("b", 1),
      () => response.removeHeader("a"),
      () => response.writeHead(201),
      () => response.appendHeader("a", 1),
      () => response.getHeader("a"),
      () => response.headersSent,
    ];
    response.end(JSON.stringify(late.map((action) => outcome(action, response))));
  },
  "head-list"(request, response) {
    response.writeHead(200, ["a", "1", "A", "2", "b", "3"]).end("x");
  },
  "head-list-over-headers"(request, response) {
    response.setHeader("a", "0");
    response.writeHead(200, ["a", "1", "A", "2", "b", "3"]).end("x");
  },
  "head-message": (request, response) => response.writeHead(299, "Very OK", { "content-length": 2 }).end("hi"),
  "status-message"(request, response) {
    response.statusCode = 299;
    response.statusMessage = "Mine";
    response.end("hi");
  },
  "status-unknown"(request, response) {
    response.statusCode = 299;
    response.end();
  },

  // How long a body is, and what comes after it.
  writes(request, response) {
    response.write("a");
    response.write(Buffer.from("bc"));
    response.write("");
    response.write("ff", "hex");
    response.write("é", "latin1");
    response.end("d");
  },
  "writes-with-length"(request, response) {
    response.setHeader("Content-Length", 3);
    response.write("a");
    response.write("b");
    response.end("c");
  },
  empty: (request, response) => response.end(),
  "no-content": (request, response) => response.writeHead(204).end("x"),
  "no-content-in-chunks": (request, response) => response.writeHead(204, { "transfer-encoding": "chunked" }).end(),
  "not-modified"(request, response) {
    response.statusCode = 304;
    response.end();
  },
  "in-chunks"(request, response) {
    response.setHeader("Transfer-Encoding", "chunked");
    response.end("x");
  },
  close(request, response) {
    response.setHeader("Connection", "close");
    response.end("x");
  },
  "keep-alive"(request, response) {
    response.setHeader("Connection", "keep-alive");
    response.setHeader("Keep-Alive", "timeout=9");
    response.end("x");
  },
  "without-date"(request, response) {
    response.sendDate = false;
    response.end("x");
  },
  "without-date-header"(request, response) {
    response.removeHeader("Date");
    response.end("x");
  },
  "without-length"(request, response) {
    response.setHeader("content-length", 1);
    response.removeHeader("content-length");
    response.end("x");
  },
  "without-connection"(request, response) {
    response.removeHeader("connection");
    response.end("x");
  },
  "without-chunks"(request, response) {
    response.removeHeader("transfer-encoding");
    response.write("x");
    response.end("x");
  },
  flush(request, response) {
    response.flushHeaders();
    setTimeout(() => response.end("later"), 20);
  },
  continue(request, response) {
    response.writeContinue();
    response.end("x");
  },
  events(request, response) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    let count = 0;
    const timer = setInterval(() => {
      response.write(`data: ${++count}\n\n`);
      if (count < 3) return;
      clearInterval(timer);
      response.end();
    }, 20);
  },

  // What happens when.
  order(request, response) {
    seen = [];
    response.on("finish", () => seen.push("finish", response.writableFinished));
    response.on("close", () => seen.push("close"));
    request.on("end", () => seen.push("request end"));
    request.on("close", () => seen.push("request close"));
    request.resume();
    response.write("a", () => seen.push("written"));
    response.end("x", () => seen.push("ended"));
    seen.push("after end", response.writableEnded, response.finished, response.writableFinished);
  },
  "write-after-end"(request, response) {
    seen = [];
    response.on("error", (error) => seen.push(`error ${error.code}`));
    response.end("x");
    seen.push(response.write("y", (error) => seen.push(`written ${error.code}`)));
  },
  "last-answer"(request, response) {
    seen = [];
    for (const name of ["aborted", "error", "end", "close"]) request.on(name, () => seen.push(name, request.complete));
    response.setHeader("Connection", "close");
    response.end("x");
  },
  async "read-after-answer"(request, response) {
    seen = [];
    response.setHeader("Connection", "close");
    response.end("x");
    for await (const part of request) seen.push(part.toString());
    seen.push("read");
  },
  seen: (request, response) => response.end(JSON.stringify(seen)),
  "body-once"(request, response) {
    let text = "";
    request.once("data", (part) => (text += part));
    request.on("end", () => response.end(text));
  },
  "wrong-status-code"(request, response) {
    response.statusCode = 99;
    const thrown = outcome(() => response.end("x"), response);
    response.statusCode = 200;
    response.end(thrown);
  },
  "error-nobody-hears": (request, response) =>
    response.end(outcome(() => request.socket.server.emit("error", new TypeError("a")), response)),
  emitter(request, response) {
    let count = 0;
    const listener = () => count++;
    response.once("x", listener);
    response.on("x", listener);
    response.emit("x");
    response.emit("x");
    response.off("x", listener);
    response.emit("x");
    response.end([count, response.listenerCount("x"), response.emit("nobody")].join());
  },
  "server-listeners"(request, response) {
    const calls = [];
    const first = (...given) => calls.push(["first", ...given]);
    const second = (...given) => calls.push(["second", ...given]);
    const server = http.createServer(first);
    server.once("request", second);
    server.on("request", first);
    server.emit("request", "a", "b");
    server.off("request", first);
    server.emit("request", "c", "d");
    server.removeAllListeners("request");
    response.end(JSON.stringify([calls, server.emit("request", "e", "f"), server.listenerCount("request")]));
  },
  "destroy-later"(request, response) {
    response.write("a");
    setTimeout(() => request.socket.destroy(), 20);
  },
  destroy: (request, response) => response.destroy(),

  // The request.
  request(request, response) {
    const { method, url, httpVersion, httpVersionMajor, httpVersionMinor, headers, rawHeaders, complete } = request;
    const isKnown = [request instanceof http.IncomingMessage, response instanceof http.ServerResponse];
    const version = [httpVersion, httpVersionMajor, httpVersionMinor];
    response.end(
      JSON.stringify([method, url, version, headers, rawHeaders, complete, isKnown, http.METHODS, http.STATUS_CODES]),
    );
  },
  body(request, response) {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const isBytes = chunks.every((chunk) => Buffer.isBuffer(chunk));
      response.end(JSON.stringify([isBytes, Buffer.concat(chunks).toString(), request.complete]));
    });
  },
  "body-as-text"(request, response) {
    request.setEncoding("utf8");
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => response.end(text));
  },
  async "body-in-a-loop"(request, response) {
    let text = "";
    for await (const chunk of request.setEncoding("utf8")) text += chunk;
    response.end(text);
  },
  async "body-in-part"(request, response) {
    for await (const chunk of request) break;
    seen = [request.destroyed, response.destroyed];
  },
  async "answer-to-a-part"(request, response) {
    const events = [];
    request.on("aborted", () => events.push("aborted"));
    request.on("close", () => events.push("close"));
    for await (const chunk of request) break;
    const state = [request.destroyed, request.aborted, response.destroyed];
    await pause(10);
    response.end([...state, ...events].join());
  },
  "body-with-pauses"(request, response) {
    let length = 0;
    request.on("data", (chunk) => {
      length += chunk.length;
      request.pause();
      setTimeout(() => request.resume(), 2);
    });
    request.on("end", () => response.end(String(length)));
  },
  async "body-after-a-while"(request, response) {
    await pause(30);
    let length = 0;
    for await (const chunk of request) length += chunk.length;
    response.end(String(length));
  },
});
