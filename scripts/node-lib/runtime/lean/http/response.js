// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The answer to a request: Node's `ServerResponse`, without its stream.
const { Buffer } = requireBuiltin("lean/buffer");
const { coded } = requireBuiltin("lean/errors");
const { bytesOf, utf8 } = requireBuiltin("lean/http/bytes");
const { NOT_IN_HEADER, checkChunk, checkHeaderName, checkHeaderValue, headersSent, writeAfterEnd } =
  requireBuiltin("lean/http/errors");
const { Emitter } = requireBuiltin("lean/http/events");
const { later } = requireBuiltin("lean/http/jobs");
const { STATUS_CODES } = requireBuiltin("lean/http/status-codes");

let dateSecond = -1;
let dateLine = "";
/** The time as a header says it; it changes once a second. */
function dateHeader() {
  const second = Math.floor(Date.now() / 1000);
  if (second !== dateSecond) {
    dateSecond = second;
    dateLine = "Date: " + new Date(second * 1000).toUTCString() + "\r\n";
  }
  return dateLine;
}

function ServerResponse(req, socket, keepsAlive) {
  Emitter.call(this);
  this.req = req;
  this.socket = socket;
  this.connection = socket;
  this.statusCode = 200;
  this.statusMessage = undefined;
  this.sendDate = true;
  this.headersSent = false;
  this.finished = false;
  this.writableEnded = false;
  this.writableFinished = false;
  this.destroyed = false;
  this.shouldKeepAlive = keepsAlive && req.httpVersionMinor > 0;
  /** An older client takes no body in chunks. */
  this.canUseChunks = req.httpVersionMajor === 1 && req.httpVersionMinor === 1;
  this.isChunked = false;
  this.hasBody = req.method !== "HEAD";
  /** What `setHeader` has set, one after the other: a name in lower case, the name as given, the value. */
  this.fields = [];
  /** Names in lower case that the program has removed: they do not come by themselves then. */
  this.removed = undefined;
  /** The status line and the headers, while they are put together and until they are sent. */
  this.head = "";
  this.isHeadSent = false;
  /** Which of the headers that come by themselves the program has given. */
  this.hasConnection = false;
  this.hasFraming = false;
  this.hasDate = false;
  this.hasKeepAlive = false;
  /** Whether a header has a character beyond ASCII. */
  this.hasWideHeader = false;
  /** Bytes that go out as one chunk once the program's callback has ended. */
  this.pending = "";
  this.isCorked = false;
  this.needsDrain = false;
}
ServerResponse.prototype = Object.create(Emitter.prototype);
ServerResponse.prototype.constructor = ServerResponse;

function find(response, name) {
  const fields = response.fields;
  const key = String(name).toLowerCase();
  let at = 0;
  while (at < fields.length && fields[at] !== key) at += 3;
  return at < fields.length ? at : -1;
}

ServerResponse.prototype.setHeader = function (name, value) {
  if (this.headersSent) throw headersSent("set");
  checkHeaderName(name);
  if (checkHeaderValue(name, value)) this.hasWideHeader = true;
  const at = find(this, name);
  if (at < 0) this.fields.push(name.toLowerCase(), name, value);
  else {
    this.fields[at + 1] = name;
    this.fields[at + 2] = value;
  }
  return this;
};
ServerResponse.prototype.setHeaders = function (headers) {
  const cookies = [];
  headers.forEach((value, name) => {
    if (name === "set-cookie") cookies.push(...(Array.isArray(value) ? value : [value]));
    else this.setHeader(name, value);
  });
  return cookies.length > 0 ? this.setHeader("set-cookie", cookies) : this;
};
ServerResponse.prototype.appendHeader = function (name, value) {
  if (this.headersSent) throw headersSent("append");
  const at = find(this, name);
  return at < 0
    ? this.setHeader(name, value)
    : this.setHeader(this.fields[at + 1], [].concat(this.fields[at + 2], value));
};
ServerResponse.prototype.getHeader = function (name) {
  const at = find(this, name);
  return at < 0 ? undefined : this.fields[at + 2];
};
ServerResponse.prototype.hasHeader = function (name) {
  return find(this, name) >= 0;
};
ServerResponse.prototype.getHeaderNames = function () {
  return this.fields.filter((_, index) => index % 3 === 0);
};
ServerResponse.prototype.getHeaders = function () {
  const headers = Object.create(null);
  for (let at = 0; at < this.fields.length; at += 3) headers[this.fields[at]] = this.fields[at + 2];
  return headers;
};
ServerResponse.prototype.removeHeader = function (name) {
  if (this.headersSent) throw headersSent("remove");
  const at = find(this, name);
  if (at >= 0) this.fields.splice(at, 3);
  (this.removed ??= new Set()).add(String(name).toLowerCase());
};
const isRemoved = (response, name) => response.removed !== undefined && response.removed.has(name);

ServerResponse.prototype.writeHead = function (status, message, headers) {
  if (this.headersSent) throw headersSent("write");
  const code = checkStatus(status);
  if (typeof message === "string") this.statusMessage = message;
  this.statusCode = code;
  let given = typeof message === "string" ? headers : (headers ?? message);
  if (given && this.fields.length > 0) {
    addFields(this, given);
    given = undefined;
  }
  fixHead(this, given, -1);
  return this;
};
function checkStatus(status) {
  const code = status | 0;
  if (code >= 100 && code <= 999) return code;
  throw coded(RangeError, "ERR_HTTP_INVALID_STATUS_CODE", `Invalid status code: ${status}`);
}
/** A list of headers: a name, its value and so on. */
function checkPairs(list) {
  if (list.length % 2 !== 0) throw coded(TypeError, "ERR_INVALID_ARG_VALUE", "The argument 'headers' is invalid.");
}
/** Headers for `writeHead` where there are others already. In a list a name can come again. */
function addFields(response, given) {
  if (Array.isArray(given)) {
    checkPairs(given);
    for (let index = 0; index < given.length; index += 2) response.removeHeader(given[index]);
    for (let index = 0; index < given.length; index += 2) response.appendHeader(given[index], given[index + 1]);
  } else for (const name of Object.keys(given)) response.setHeader(name, given[name]);
}

/** Adds a header to the head and notes what it says about the answer. */
function addToHead(response, name, value) {
  if (!Array.isArray(value)) response.head += name + ": " + value + "\r\n";
  else if (value.length > 1 && name.toLowerCase() === "cookie")
    response.head += name + ": " + value.join("; ") + "\r\n";
  else for (let index = 0; index < value.length; index++) response.head += name + ": " + value[index] + "\r\n";
  // The names below have as many letters.
  if (name.length < 4 || name.length > 17) return;
  switch (name.toLowerCase()) {
    case "connection":
      response.hasConnection = true;
      response.shouldKeepAlive = !/(?:^|\W)close(?:$|\W)/i.test(value);
      break;
    case "content-length":
      response.hasFraming = true;
      break;
    case "transfer-encoding":
      response.hasFraming = true;
      response.isChunked = /(?:^|\W)chunked(?:$|\W)/i.test(value);
      break;
    case "date":
      response.hasDate = true;
      break;
    case "keep-alive":
      response.hasKeepAlive = true;
      break;
  }
}
/** The same for headers that nobody has checked. */
function checkAndAdd(response, name, value) {
  checkHeaderName(name);
  if (checkHeaderValue(name, value)) response.hasWideHeader = true;
  addToHead(response, name, value);
}

/**
 * Puts the head together, for a body of `length` bytes, or one of unknown length for -1. The headers are those `given`,
 * or the ones that are set.
 */
function fixHead(response, given, length) {
  const fields = response.fields;
  const statusCode = checkStatus(response.statusCode);
  const isBodyless = statusCode === 204 || statusCode === 304 || statusCode < 200;
  if (isBodyless) response.hasBody = false;
  const message = response.statusMessage ?? STATUS_CODES[statusCode] ?? "unknown";
  if (NOT_IN_HEADER.test(message)) throw coded(TypeError, "ERR_INVALID_CHAR", "Invalid character in statusMessage");
  response.head = "HTTP/1.1 " + statusCode + " " + message + "\r\n";
  if (!given) for (let at = 0; at < fields.length; at += 3) addToHead(response, fields[at + 1], fields[at + 2]);
  else if (Array.isArray(given)) {
    const pairs = Array.isArray(given[0]) ? given.flat() : given;
    checkPairs(pairs);
    for (let index = 0; index < pairs.length; index += 2) checkAndAdd(response, pairs[index], pairs[index + 1]);
  } else {
    const names = Object.keys(given);
    for (let index = 0; index < names.length; index++) checkAndAdd(response, names[index], given[names[index]]);
  }
  if (response.sendDate && !response.hasDate && !isRemoved(response, "date")) response.head += dateHeader();
  if (response.isChunked && isBodyless) {
    response.isChunked = false;
    response.shouldKeepAlive = false;
  }
  // Without a length and without chunks only the end of the connection ends the body.
  let isLast = !response.shouldKeepAlive || (!response.hasFraming && !response.canUseChunks);
  if (!response.hasConnection && !isRemoved(response, "connection"))
    if (isLast) response.head += "Connection: close\r\n";
    else response.head += response.hasKeepAlive ? "Connection: keep-alive\r\n" : response.socket.keepAliveLines();
  if (!response.hasFraming && response.hasBody && response.canUseChunks)
    if (length >= 0 && !isRemoved(response, "content-length")) response.head += "Content-Length: " + length + "\r\n";
    else if (!isRemoved(response, "transfer-encoding")) {
      response.head += "Transfer-Encoding: chunked\r\n";
      response.isChunked = true;
    } else isLast = true;
  if (isLast) response.socket.isLast = true;
  response.head += "\r\n";
  response.headersSent = true;
}

/** `chunk` as a byte text. */
function chunkBytes(chunk, encoding) {
  if (typeof chunk !== "string") return bytesOf(chunk);
  const isUtf8 = typeof encoding !== "string" || encoding === "utf8" || encoding === "utf-8";
  return isUtf8 ? utf8(chunk) : bytesOf(Buffer.from(chunk, encoding));
}

/** Sends a part of the body, with the head if that has not gone yet; `isEnd`: it is the last one. */
function send(response, chunk, encoding, isEnd) {
  const bytes = chunkBytes(chunk, encoding);
  if (!response.headersSent) fixHead(response, undefined, isEnd ? bytes.length : -1);
  if (!response.hasBody) return sendNow(response, "");
  if (!response.isChunked) {
    // Node encodes the head together with a text that follows it, but not for "utf-8" or any other name.
    const isJoined = typeof chunk === "string" && chunk !== "" && (typeof encoding !== "string" || encoding === "utf8");
    if (!response.isHeadSent && response.hasWideHeader && isJoined) response.head = utf8(response.head);
    return sendNow(response, bytes);
  }
  response.pending += bytes;
  if (isEnd) sendNow(response, chunkOf(response) + "0\r\n\r\n");
  else if (!response.isCorked) {
    response.isCorked = true;
    later(() => {
      response.isCorked = false;
      if (!response.finished) sendNow(response, chunkOf(response));
    });
  }
}
function sendNow(response, bytes) {
  const text = response.isHeadSent ? bytes : response.head + bytes;
  response.isHeadSent = true;
  if (text !== "") response.socket.send(text);
}
/** What waits, as one chunk. */
function chunkOf(response) {
  const pending = response.pending;
  response.pending = "";
  return pending === "" ? "" : pending.length.toString(16) + "\r\n" + pending + "\r\n";
}

/** After the end: the error goes to the callback and to whoever listens for it. */
function refuseWrite(response, callback) {
  const error = writeAfterEnd();
  later(() => {
    if (callback !== undefined) callback(error);
    response.emit("error", error);
  });
}
function callbackOf(first, second, third) {
  if (typeof first === "function") return first;
  if (typeof second === "function") return second;
  return typeof third === "function" ? third : undefined;
}

ServerResponse.prototype.flushHeaders = function () {
  if (!this.headersSent) fixHead(this, undefined, -1);
  sendNow(this, "");
};
ServerResponse.prototype.writeContinue = function (callback) {
  this.socket.send("HTTP/1.1 100 Continue\r\n\r\n");
  if (callback !== undefined) later(callback);
};
/** Whether the client keeps up; if not, `drain` follows. */
ServerResponse.prototype.write = function (chunk, encoding, done) {
  const callback = callbackOf(encoding, done);
  checkChunk(chunk);
  if (this.destroyed) return false;
  if (this.finished) {
    refuseWrite(this, callback);
    return false;
  }
  send(this, chunk, encoding, false);
  if (callback !== undefined) later(callback);
  this.needsDrain = !this.socket.hasRoom(this.pending.length);
  return !this.needsDrain;
};
ServerResponse.prototype.end = function (chunk, encoding, done) {
  const callback = callbackOf(chunk, encoding, done);
  const hasChunk = chunk !== undefined && chunk !== null && typeof chunk !== "function" && chunk !== "";
  if (this.destroyed) return this;
  if (this.finished) {
    if (hasChunk) refuseWrite(this, callback);
    else if (callback !== undefined) later(callback);
    return this;
  }
  if (hasChunk) checkChunk(chunk);
  send(this, hasChunk ? chunk : "", encoding, true);
  this.finished = true;
  this.writableEnded = true;
  this.socket.endAnswer();
  if (this.entries !== undefined || callback !== undefined) later(() => finish(this, callback));
  else this.writableFinished = true;
  return this;
};
function finish(response, callback) {
  response.writableFinished = true;
  if (callback !== undefined) callback();
  response.emit("finish");
  response.destroyed = true;
  response.emit("close");
}
ServerResponse.prototype.destroy = function (error) {
  if (!this.destroyed) this.socket.destroy(error);
  return this;
};

/** The connection is gone before the end of the answer. */
function abandon(response) {
  if (response.destroyed || response.finished) return;
  response.destroyed = true;
  later(() => response.emit("close"));
}

module.exports = { ServerResponse, abandon };
