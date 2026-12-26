// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A request that `head.js` leaves: read byte by byte, and as strict as Node, by the parser of `bindings/http`.
const { MessageParser } = internalBinding("http/messages");
const { allMethods } = internalBinding("http/methods");
const { encoded } = requireBuiltin("lean/http/buffer");
const { bytesOf } = requireBuiltin("lean/http/bytes");
const { Head } = requireBuiltin("lean/http/head");

const LARGEST_HEADERS = 16384;
/** Names and values together. */
const MOST_FIELDS = 2000;

/** `onHead(head)`, `onBody(bytes)` and `onEnd()` tell what it finds. */
function StrictReader(onHead, onBody, onEnd) {
  let rawHeaders = [];
  let expects = "";
  const parser = new MessageParser(
    {
      onMessageBegin() {},
      onHeader(name, value) {
        rawHeaders.push(name, value);
        if (rawHeaders.length > MOST_FIELDS) parser.failForSize();
        if (name.toLowerCase() === "expect") expects = value;
      },
      onHeadersComplete() {
        const { method, url, major, minor } = parser;
        // Nobody here speaks another protocol; only `CONNECT` cannot go on without one.
        if (method !== "CONNECT") parser.upgrade = false;
        const head = new Head(method, url, rawHeaders, major, minor);
        rawHeaders = [];
        head.keepsAlive = parser.shouldKeepAlive();
        head.length = -1;
        head.expects = expects;
        onHead(head);
        return 0;
      },
      onBody: (start, end) => onBody(bytesOf(parser.bytes.subarray(start, end))),
      onMessageComplete() {
        parser.stop();
        onEnd();
      },
    },
    allMethods,
  );
  parser.start(true, 0, LARGEST_HEADERS);
  this.parser = parser;
}

/** Reads on, at most to the end of the request. Answers how much it took; what is wrong it throws. */
StrictReader.prototype.read = function (bytes) {
  return this.parser.execute(encoded(bytes, "latin1"));
};
/** The client sends nothing more; throws where the request is not whole. */
StrictReader.prototype.finish = function () {
  this.parser.finish();
};

module.exports = { StrictReader };
