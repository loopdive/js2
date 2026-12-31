"use strict";
// Callback records are triples of 32-bit words. The transport is chosen at build time.
const { library } = requireBuiltin;
const { calls, WORDS, BYTES, BYTES_SIZE, storeNumber, storeBytes, loadWord } = library.internalBinding("wasi");
const { ParseFailure } = library.internalBinding("http/grammar");
function events(bytes, output) {
  if (bytes.length > BYTES_SIZE) throw new Error("llhttp input exceeds shared buffer");
  if (storeBytes(BYTES, bytes, 0, bytes.length) !== bytes.length) throw new Error("Short llhttp input");
  const size = transfer(bytes);
  if (size < 0 || size > BYTES_SIZE || size % 12) throw new Error("Invalid llhttp events");
  const out = [];
  for (let at = output; at < output + size; at += 4) out.push(loadWord(at));
  return out;
}
function text(bytes, from, end) {
  let s = "";
  for (let i = from; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}
class MessageParser {
  constructor(sink, methods) {
    this.sink = sink;
    this.methods = methods;
  }
  start(isRequest, leniency, limit) {
    if (!isRequest || leniency) throw new Error("Only strict requests in llhttp demo");
    this.output = begin();
    this.isRequest = true;
    this.upgrade = false;
    this.isPaused = false;
    this.done = false;
    this.field = "";
    this.value = "";
    this.url = "";
    this.limit = limit;
    this.seen = 0;
  }
  execute(bytes) {
    this.bytes = bytes;
    this.stopped = false;
    this.next = [];
    const out = events(bytes, this.output);
    for (let i = 0; i < out.length; i += 3) {
      const op = out[i],
        a = out[i + 1],
        b = out[i + 2];
      if (op >= 2 && op <= 4) {
        this.seen += b - a;
        if (this.seen >= this.limit) this.failForSize();
      }
      if (op === 1) this.sink.onMessageBegin();
      else if (op === 2) this.url += text(bytes, a, b);
      else if (op === 3) this.field += text(bytes, a, b);
      else if (op === 4) this.value += text(bytes, a, b);
      else if (op === 5) {
        this.sink.onHeader(this.field, this.value);
        this.field = "";
        this.value = "";
      } else if (op === 6) {
        this.major = Math.floor(a / 256);
        this.minor = a % 256;
        this.method = this.methods[b];
        this.sink.onHeadersComplete();
      } else if (op === 7) this.sink.onBody(a, b);
      else if (op === 8) {
        complete();
        this.done = true;
        this.sink.onMessageComplete();
      } else throw new Error("Unknown llhttp event");
    }
    if (!this.stopped && this.next.length) this.execute(this.sink.join(this.next));
    return bytes.length;
  }
  readNext(bytes) {
    this.next.push(bytes);
  }
  stop() {
    this.stopped = true;
  }
  shouldKeepAlive() {
    return false;
  }
  failForSize() {
    throw new ParseFailure("HEADER_OVERFLOW", "Header overflow", 0);
  }
  finish() {
    if (!this.done) throw new ParseFailure("INVALID_EOF_STATE", "Invalid EOF state", 0);
  }
}
module.exports = { MessageParser };
