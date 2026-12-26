// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// One connection of a client: reads its requests one after the other and collects what goes back. To the program it is
// the `socket` of a request. What comes and goes are byte texts (`bytes.js`).
const { Emitter } = requireBuiltin("lean/http/events");
const { changed } = requireBuiltin("lean/http/host");
const { readHead } = requireBuiltin("lean/http/head");
const { later } = requireBuiltin("lean/http/jobs");
const { IncomingMessage, abort, addToBody, completeBody, dump } = requireBuiltin("lean/http/request");
const { ServerResponse, abandon } = requireBuiltin("lean/http/response");
const { StrictReader } = requireBuiltin("lean/http/strict");

/** What may wait for the host before `write` asks the program to stop. */
const ROOM = 65536;

const refusal = (status) => "HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n";
/** By the code of what is wrong with a request, as `socketOnError` of Node. */
const REFUSALS = {
  HPE_HEADER_OVERFLOW: refusal("431 Request Header Fields Too Large"),
  HPE_CHUNK_EXTENSIONS_OVERFLOW: refusal("413 Payload Too Large"),
  ERR_HTTP_REQUEST_TIMEOUT: refusal("408 Request Timeout"),
};
const BAD_REQUEST = refusal("400 Bad Request");

function Connection(server, remoteAddress, remotePort) {
  Emitter.call(this);
  this.server = server;
  this.remoteAddress = remoteAddress;
  this.remotePort = remotePort;
  this.remoteFamily = remoteAddress.includes(":") ? "IPv6" : "IPv4";
  this.destroyed = false;
  this.input = "";
  this.output = "";
  this.request = undefined;
  this.response = undefined;
  /** How much of the body is to come. */
  this.missing = 0;
  /** Reads the current request, where that is an unusual one. */
  this.strict = undefined;
  /** Whether it closes after the current answer. */
  this.isLast = false;
  this.hasEnded = false;
  /** Whether the last answer has ended, so that no other request counts. */
  this.isEnding = false;
  /** Whether the host can take more than it has. */
  this.isHostReady = true;
  /** Since when it waits for a request, or for the rest of one. */
  this.waitsSince = Date.now();
  /** Its place in the list of its server. */
  this.index = 0;
  /** What the host keeps of it. */
  this.outside = undefined;
}
Connection.prototype = Object.create(Emitter.prototype);
Connection.prototype.constructor = Connection;

// What the host calls.

Connection.prototype.receive = function (bytes) {
  if (this.destroyed || this.hasEnded) return;
  this.input = this.input === "" ? bytes : this.input + bytes;
  advance(this);
};
/** The client sends nothing more. */
Connection.prototype.receiveEnd = function () {
  if (this.destroyed || this.hasEnded) return;
  this.hasEnded = true;
  if (this.strict !== undefined || this.missing > 0) refuse(this, "HPE_INVALID_EOF_STATE");
  else {
    if (this.request !== undefined) abort(this.request);
    this.destroy();
  }
};
/** What there is for the client since the last call. */
Connection.prototype.take = function () {
  const output = this.output;
  this.output = "";
  const response = this.response;
  if (this.isHostReady && response !== undefined && response.needsDrain) {
    response.needsDrain = false;
    later(() => response.emit("drain"));
  }
  return output;
};

/** Whether it takes more: the program may be slower than the client. */
Connection.prototype.hasSpace = function () {
  return this.input.length < ROOM && (this.request === undefined || this.request.waitingSize < ROOM);
};

/** Whether no request is on its way. */
Connection.prototype.isIdle = function () {
  return this.response === undefined && this.strict === undefined && this.missing === 0 && this.input === "";
};

// What the answer calls.

Connection.prototype.send = function (bytes) {
  if (this.destroyed) return;
  if (this.output === "") changed(this);
  this.output = this.output === "" ? bytes : this.output + bytes;
};
/** `more`: how much is about to come besides. */
Connection.prototype.hasRoom = function (more) {
  return this.isHostReady && this.output.length + more < ROOM;
};
Connection.prototype.keepAliveLines = function () {
  return this.server.keepAliveLines();
};
Connection.prototype.endAnswer = function () {
  dump(this.request, this.missing === 0 && this.strict === undefined);
  this.response = undefined;
  this.waitsSince = Date.now();
  if (this.isLast) {
    // The rest of the request may be there already.
    this.isEnding = true;
    later(() => this.destroy());
  } else if (this.input !== "") later(() => advance(this));
};

// What the program calls.

Connection.prototype.destroy = function (error) {
  if (this.destroyed) return this;
  this.destroyed = true;
  changed(this);
  if (this.request !== undefined && !this.request.complete) abort(this.request);
  if (this.response !== undefined) abandon(this.response);
  this.server.remove(this);
  if (this.entries !== undefined)
    later(() => {
      if (error) this.emit("error", error);
      this.emit("close", error !== undefined);
    });
  return this;
};
Connection.prototype.destroySoon = Connection.prototype.destroy;
Connection.prototype.setTimeout = function () {
  return this;
};
Connection.prototype.setNoDelay = Connection.prototype.setTimeout;
Connection.prototype.setKeepAlive = Connection.prototype.setTimeout;

/** Reads what there is, as far as the program is ready for it. */
function advance(connection) {
  while (!connection.destroyed && connection.input !== "")
    if (connection.strict !== undefined) readStrictly(connection);
    else if (connection.missing > 0) readBody(connection);
    else if (connection.response !== undefined || connection.isEnding || !readNext(connection)) return;
}

/** Whether there is a next request; lines between two of them do not count. */
function readNext(connection) {
  let start = 0;
  const input = connection.input;
  while (start < input.length && (input.charCodeAt(start) === 13 || input.charCodeAt(start) === 10)) start++;
  if (start > 0) connection.input = input.slice(start);
  if (connection.input === "") return false;
  const head = readHead(connection.input);
  // The time for a request starts with its first byte.
  if (head === undefined || head.length > 0) connection.waitsSince = Date.now();
  if (head === undefined) {
    connection.strict = new StrictReader(
      (found) => begin(connection, found),
      (bytes) => addToBody(connection.request, bytes),
      () => {
        connection.strict = undefined;
        completeBody(connection.request);
      },
    );
    return true;
  }
  connection.input = connection.input.slice(head.end);
  connection.missing = head.length;
  begin(connection, head);
  return true;
}

function readBody(connection) {
  const input = connection.input;
  const missing = connection.missing;
  const request = connection.request;
  const part = input.length <= missing ? input : input.slice(0, missing);
  connection.input = input.slice(part.length);
  connection.missing = missing - part.length;
  addToBody(request, part);
  if (connection.missing === 0) completeBody(request);
}

function readStrictly(connection) {
  const input = connection.input;
  connection.input = "";
  try {
    const taken = connection.strict.read(input);
    connection.input = input.slice(taken);
  } catch (reason) {
    if (reason.code === undefined) throw reason;
    refuse(connection, reason.code);
  }
}

/** Ends a connection whose client sends something wrong; an answer that has begun just stops. */
function refuse(connection, code) {
  const response = connection.response;
  if (response === undefined || !response.isHeadSent) connection.send(REFUSALS[code] ?? BAD_REQUEST);
  connection.destroy();
}

/** The head of a request has come. */
function begin(connection, head) {
  const server = connection.server;
  const request = new IncomingMessage(connection, head);
  const response = new ServerResponse(request, connection, head.keepsAlive);
  connection.request = request;
  connection.response = response;
  if (head.method === "CONNECT") connection.destroy();
  else if (head.length < 0 && !isAcceptable(request, head.expects, response)) return;
  else server.emitTwo("request", request, response);
  if (head.length === 0) completeBody(request);
}

/** What only the strict parser lets through: a request without a host, or one that expects something. */
function isAcceptable(request, expects, response) {
  if (request.httpVersion !== "1.1") return true;
  if (request.headers.host === undefined) {
    response.writeHead(400, { Connection: "close" });
    response.end();
    return false;
  }
  if (expects === "") return true;
  if (/(?:^|\W)100-continue(?:$|\W)/i.test(expects)) {
    response.writeContinue();
    return true;
  }
  response.writeHead(417);
  response.end();
  return false;
}

/** Ends a connection on which nothing has come for too long. */
function checkTime(connection, now) {
  const server = connection.server;
  const request = connection.request;
  const response = connection.response;
  const waited = now - connection.waitsSince;
  const isReading = connection.strict !== undefined || connection.missing > 0;
  if (isReading) {
    const limit = request === undefined || request.complete ? server.headersTimeout : server.requestTimeout;
    if (limit > 0 && waited > limit) refuse(connection, "ERR_HTTP_REQUEST_TIMEOUT");
  } else if (response === undefined && server.keepAliveTimeout > 0)
    if (waited > server.keepAliveTimeout + server.keepAliveTimeoutBuffer) connection.destroy();
}

module.exports = { Connection, checkTime };
