// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A request that a client sends: Node's `IncomingMessage`, without its stream.
const { Buffer } = requireBuiltin("lean/buffer");
const { coded } = requireBuiltin("lean/errors");
const { Emitter } = requireBuiltin("lean/http/events");
const { changed } = requireBuiltin("lean/http/host");
const { later } = requireBuiltin("lean/http/jobs");

/** Headers of which only the first one counts (`matchKnownFields` of Node). */
const SINGLE = new Set([
  "age",
  "authorization",
  "content-length",
  "content-type",
  "etag",
  "expires",
  "from",
  "host",
  "if-modified-since",
  "if-unmodified-since",
  "last-modified",
  "location",
  "max-forwards",
  "proxy-authorization",
  "referer",
  "retry-after",
  "server",
  "user-agent",
]);

function headersOf(raw) {
  const headers = {};
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index].toLowerCase();
    const value = raw[index + 1];
    // `constructor` can be the name of a header.
    const before = Object.hasOwn(headers, name) ? headers[name] : undefined;
    if (name === "set-cookie")
      if (before === undefined) headers[name] = [value];
      else before.push(value);
    else if (before === undefined) headers[name] = value;
    else if (!SINGLE.has(name)) headers[name] = before + (name === "cookie" ? "; " : ", ") + value;
  }
  return headers;
}

/** `head`: what `head.js` or the strict parser has read. */
function IncomingMessage(socket, head) {
  Emitter.call(this);
  this.socket = socket;
  this.connection = socket;
  this.method = head.method;
  this.url = head.url;
  this.rawHeaders = head.rawHeaders;
  this.headers = headersOf(head.rawHeaders);
  this.httpVersionMajor = head.major;
  this.httpVersionMinor = head.minor;
  this.httpVersion = head.major + "." + head.minor;
  this.complete = false;
  this.aborted = false;
  this.destroyed = false;
  this.errored = null;
  this.readableEnded = false;
  /** The parts of the body that the program has not got, as byte texts. */
  this.waiting = undefined;
  /** How many bytes those are. */
  this.waitingSize = 0;
  this.isFlowing = false;
  /** Wakes a `for await` that waits for the body. */
  this.wake = undefined;
  /** Whether the program reads the body. */
  this.isConsumed = false;
  /** Whether nobody wants the body any more. */
  this.isDumped = false;
  this.encoding = undefined;
  /** The start of a character whose end is in the next part. */
  this.rest = "";
}
IncomingMessage.prototype = Object.create(Emitter.prototype);
IncomingMessage.prototype.constructor = IncomingMessage;

IncomingMessage.prototype.on = function (name, listener) {
  Emitter.prototype.on.call(this, name, listener);
  return listened(this, name);
};
IncomingMessage.prototype.once = function (name, listener) {
  Emitter.prototype.once.call(this, name, listener);
  return listened(this, name);
};
function listened(request, name) {
  if (name === "data") request.isConsumed = true;
  return name === "data" || request.isDumped ? request.resume() : request;
}
IncomingMessage.prototype.resume = function () {
  if (this.isFlowing) return this;
  this.isFlowing = true;
  flowLater(this);
  return this;
};
IncomingMessage.prototype.pause = function () {
  this.isFlowing = false;
  return this;
};
IncomingMessage.prototype.isPaused = function () {
  return !this.isFlowing;
};
IncomingMessage.prototype.setEncoding = function (encoding) {
  const name = String(encoding).toLowerCase();
  if (name !== "utf8" && name !== "utf-8" && name !== "latin1")
    throw coded(TypeError, "ERR_UNKNOWN_ENCODING", `Unknown encoding: ${encoding}`);
  this.encoding = name;
  return this;
};
IncomingMessage.prototype.destroy = function (error) {
  if (this.destroyed) return this;
  giveUp(this, error);
  this.socket.destroy();
  return this;
};
IncomingMessage.prototype[Symbol.asyncIterator] = function () {
  this.isConsumed = true;
  return partsOf(
    () => take(this),
    (wake) => void (this.wake = wake),
    () => void (this.readableEnded || giveUp(this)),
  );
};
/**
 * The body as it comes, for `for await`; a loop that ends early gives up the request, but not its connection. It knows
 * the request only through functions: one that a generator kept or yielded would have no fixed fields for the compiler.
 */
async function* partsOf(take, sleep, stop) {
  try {
    for (;;) {
      const part = take();
      if (part === null) return;
      if (part === undefined) await new Promise(sleep);
      else yield part;
    }
  } finally {
    stop();
  }
}
/** The next part of the body: undefined while it has not come, null after the last one. */
function take(request) {
  if (request.errored) throw request.errored;
  if (request.waiting !== undefined && request.waiting.length > 0) return decoded(request, nextPart(request));
  if (request.complete && request.rest !== "") return takeRest(request);
  return request.destroyed || isRead(request) ? null : undefined;
}
/** Whether the program has the whole body; from then on the request is at its end. */
function isRead(request) {
  if (request.readableEnded) return true;
  if (!request.complete || (request.waiting !== undefined && request.waiting.length > 0)) return false;
  request.readableEnded = true;
  later(() => tellEnd(request));
  return true;
}

/** From the connection: a part of the body. */
function addToBody(request, bytes) {
  if (request.isDumped) return;
  (request.waiting ??= []).push(bytes);
  request.waitingSize += bytes.length;
  goOn(request);
}
function completeBody(request) {
  request.complete = true;
  goOn(request);
}
/** Something has changed for who reads the body. */
function goOn(request) {
  if (request.isFlowing) flowLater(request);
  if (request.wake !== undefined) request.wake();
}
/**
 * After the answer: what is left of a body that the program does not read, which the end of the request follows.
 * `hasAll`: nothing of the body is to come.
 */
function dump(request, hasAll) {
  // The usual request: nobody would hear of its end.
  if (hasAll && request.entries === undefined && request.waiting === undefined) request.isDumped = !request.isConsumed;
  else later(() => drop(request));
}
function drop(request) {
  if (request.isConsumed) return;
  request.isDumped = true;
  request.waiting = undefined;
  request.waitingSize = 0;
  request.resume();
}
/** The connection ended before the request did, or before its answer. */
function abort(request) {
  if (request.destroyed) return;
  request.destroyed = true;
  request.aborted = true;
  if (!request.readableEnded) request.errored = coded(Error, "ECONNRESET", "aborted");
  goOn(request);
  later(() => {
    request.emit("aborted");
    if (request.errored && request.listenerCount("error") > 0) request.emit("error", request.errored);
    request.emit("close");
  });
}

/** The program wants no more of the body. */
function giveUp(request, error) {
  if (request.destroyed) return;
  request.destroyed = true;
  request.aborted = true;
  request.emit("aborted");
  request.errored = error ?? null;
  goOn(request);
  later(() => {
    if (error) request.emit("error", error);
    request.emit("close");
  });
}
function flowLater(request) {
  if (!request.readableEnded) later(() => flow(request));
}
function flow(request) {
  while (request.isFlowing && !request.destroyed && request.waiting !== undefined && request.waiting.length > 0)
    request.emit("data", decoded(request, nextPart(request)));
  if (!request.isFlowing || request.destroyed || !request.complete || request.readableEnded) return;
  request.readableEnded = true;
  if (request.rest !== "") request.emit("data", takeRest(request));
  later(() => tellEnd(request));
}
function tellEnd(request) {
  if (request.destroyed) return;
  request.emit("end");
  request.destroyed = true;
  request.emit("close");
}

/** Takes the first of the parts that wait. The host may have held back the next ones. */
function nextPart(request) {
  const part = request.waiting.shift();
  request.waitingSize -= part.length;
  if (request.waitingSize === 0) changed(request.socket);
  return part;
}
/** A part of the body as the program wants it. */
function decoded(request, bytes) {
  if (request.encoding === undefined) return Buffer.from(bytes, "latin1");
  if (request.encoding === "latin1") return bytes;
  const text = request.rest + bytes;
  const end = wholeEnd(text);
  request.rest = text.slice(end);
  return Buffer.from(text.slice(0, end), "latin1").toString();
}
/** What is left at the end is no whole character. */
function takeRest(request) {
  const text = Buffer.from(request.rest, "latin1").toString();
  request.rest = "";
  return text;
}
/** Where the last character of a UTF-8 byte text starts if it is not whole, else the length. */
function wholeEnd(bytes) {
  const { length } = bytes;
  for (let size = 1; size <= 3 && size <= length; size++) {
    const byte = bytes.charCodeAt(length - size);
    if (byte < 0x80) break;
    if (byte < 0xc0) continue;
    const wanted = byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
    return wanted > size ? length - size : length;
  }
  return length;
}

module.exports = { IncomingMessage, abort, addToBody, completeBody, dump };
