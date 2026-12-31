// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `node:http` for a program that is a server: Node's functions and answers without its streams and sockets, for speed.
// A program that uses more than this gets Node's original instead; #9510 lists what is missing here.
const { coded } = requireBuiltin("lean/http/errors");
const { Connection, checkTime } = requireBuiltin("lean/http/connection");
const { ServerEmitter } = requireBuiltin("lean/http/events");
const { begin, end } = requireBuiltin("lean/http/host");
const { later } = requireBuiltin("lean/http/jobs");
const { IncomingMessage } = requireBuiltin("lean/http/request");
const { ServerResponse } = requireBuiltin("lean/http/response");
const { methods } = internalBinding("http/methods");
const { STATUS_CODES } = requireBuiltin("lean/http/status-codes");

const TIME_BETWEEN_CHECKS = 1000;
const METHODS = methods.toSorted();
const maxHeaderSize = 16384;

function Server(options) {
  ServerEmitter.call(this);
  this.listening = false;
  this.port = 0;
  this.host = "::";
  this.requestTimeout = options.requestTimeout ?? 300000;
  this.headersTimeout = options.headersTimeout ?? Math.min(60000, this.requestTimeout);
  this.keepAliveTimeout = options.keepAliveTimeout ?? 5000;
  this.keepAliveTimeoutBuffer = options.keepAliveTimeoutBuffer ?? 1000;
  this.timeout = 0;
  this.connections = [];
  /** What the host keeps of it. */
  this.outside = undefined;
  this.clock = undefined;
  /** The header lines of an answer after which the connection stays, for one `keepAliveTimeout`. */
  this.keepAliveText = "";
  this.keepAliveTextFor = -1;
}
Server.prototype = Object.create(ServerEmitter.prototype);
Server.prototype.constructor = Server;

function portOf(port) {
  // Node takes another text for the path of a local socket.
  if (typeof port === "string" && !/^\d*$/.test(port)) throw new Error(`js2's http cannot listen on "${port}"`);
  if (typeof port !== "number" || (port >= 0 && port < 65536)) return Number(port) || 0;
  const message = `options.port should be >= 0 and < 65536. Received type number (${port}).`;
  throw coded(RangeError, "ERR_SOCKET_BAD_PORT", message);
}
Server.prototype.listen = function (port, ...rest) {
  if (this.listening)
    throw coded(Error, "ERR_SERVER_ALREADY_LISTEN", "Listen method has been called more than once without closing.");
  const options = typeof port === "object" && port !== null ? port : { port, host: rest[0] };
  this.port = portOf(options.path ?? options.port);
  if (typeof options.host === "string") this.host = options.host;
  const callback = rest.find((value) => typeof value === "function") ?? port;
  if (typeof callback === "function") this.once("listening", callback);
  this.listening = true;
  begin(this);
  later(() => this.emit("listening"));
  return this;
};
Server.prototype.address = function () {
  if (!this.listening) return null;
  return { address: this.host, family: this.host.includes(":") ? "IPv6" : "IPv4", port: this.port };
};
Server.prototype.close = function (callback) {
  const wasListening = this.listening;
  if (typeof callback === "function")
    this.once("close", () =>
      callback(wasListening ? undefined : coded(Error, "ERR_SERVER_NOT_RUNNING", "Server is not running.")),
    );
  this.listening = false;
  if (wasListening) end(this);
  this.closeIdleConnections();
  if (this.connections.length === 0) later(() => this.emit("close"));
  return this;
};
Server.prototype[Symbol.asyncDispose] = function () {
  return new Promise((resolve, reject) => this.close((error) => (error ? reject(error) : resolve())));
};
Server.prototype.closeIdleConnections = function () {
  for (const connection of [...this.connections]) if (connection.isIdle()) connection.destroy();
};
Server.prototype.closeAllConnections = function () {
  for (const connection of [...this.connections]) connection.destroy();
};
Server.prototype.setTimeout = function (milliseconds) {
  this.timeout = milliseconds;
  return this;
};

/** For the host: a client has connected. */
Server.prototype.accept = function (address, port) {
  const connection = new Connection(this, address, port);
  connection.index = this.connections.length;
  this.connections.push(connection);
  this.clock ??= setInterval(() => this.checkTimes(), TIME_BETWEEN_CHECKS);
  return connection;
};
Server.prototype.checkTimes = function () {
  const now = Date.now();
  for (let index = this.connections.length - 1; index >= 0; index--) checkTime(this.connections[index], now);
};
Server.prototype.remove = function (connection) {
  const last = this.connections.pop();
  if (last !== connection) {
    last.index = connection.index;
    this.connections[last.index] = last;
  }
  if (this.connections.length > 0) return;
  clearInterval(this.clock);
  this.clock = undefined;
  if (!this.listening) later(() => this.emit("close"));
};
Server.prototype.keepAliveLines = function () {
  if (this.keepAliveTextFor !== this.keepAliveTimeout) {
    this.keepAliveTextFor = this.keepAliveTimeout;
    const seconds = Math.floor(this.keepAliveTimeout / 1000);
    const limit = this.keepAliveTimeout > 0 ? `Keep-Alive: timeout=${seconds}\r\n` : "";
    this.keepAliveText = `Connection: keep-alive\r\n${limit}`;
  }
  return this.keepAliveText;
};

function createServer(options, listener) {
  const server = new Server(typeof options === "object" && options !== null ? options : {});
  const onRequest = typeof options === "function" ? options : listener;
  if (onRequest !== undefined) server.on("request", onRequest);
  return server;
}

module.exports = {
  IncomingMessage,
  METHODS,
  STATUS_CODES,
  Server,
  ServerResponse,
  createServer,
  maxHeaderSize,
};
