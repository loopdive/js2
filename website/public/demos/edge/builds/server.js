var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res) =>
  function __init() {
    return (fn && (res = (0, fn[__getOwnPropNames(fn)[0]])((fn = 0))), res);
  };
var __commonJS = (cb, mod) =>
  function __require() {
    return (mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports);
  };
var __export = (target, all) => {
  for (var name in all) __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if ((from && typeof from === "object") || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, {
          get: () => from[key],
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable,
        });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (
  (target = mod != null ? __create(__getProtoOf(mod)) : {}),
  __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod,
  )
);
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// node-lib:lean/http/errors
var require_errors = __commonJS({
  "node-lib:lean/http/errors"(exports, module) {
    "use strict";
    init_buffer();
    function coded(Base, code, message) {
      const error = new Base(message);
      error.code = code;
      return error;
    }
    var headersSent = (action) =>
      coded(Error, "ERR_HTTP_HEADERS_SENT", `Cannot ${action} headers after they are sent to the client`);
    var writeAfterEnd = () => coded(Error, "ERR_STREAM_WRITE_AFTER_END", "write after end");
    var NOT_IN_TOKEN = /[^!#$%&'*+\-.^_`|~0-9A-Za-z]/;
    var NOT_IN_HEADER = /[^\t\x20-\x7e\x80-\xff]/;
    var BEYOND_ASCII = /[^\x00-\x7f]/;
    function checkHeaderName(name) {
      if (typeof name !== "string" || name === "" || NOT_IN_TOKEN.test(name))
        throw coded(TypeError, "ERR_INVALID_HTTP_TOKEN", `Header name must be a valid HTTP token ["${name}"]`);
    }
    function checkHeaderValue(name, value) {
      if (value === void 0)
        throw coded(TypeError, "ERR_HTTP_INVALID_HEADER_VALUE", `Invalid value "undefined" for header "${name}"`);
      const text = "" + value;
      if (NOT_IN_HEADER.test(text))
        throw coded(TypeError, "ERR_INVALID_CHAR", `Invalid character in header content ["${name}"]`);
      return BEYOND_ASCII.test(text);
    }
    function received(value) {
      if (typeof value === "function") return `Received function ${value.name}`;
      if (typeof value !== "object") return `Received type ${typeof value} (${String(value)})`;
      return `Received an instance of ${value.constructor?.name ?? "Object"}`;
    }
    function checkChunk(chunk) {
      if (chunk === null) throw coded(TypeError, "ERR_STREAM_NULL_VALUES", "May not write null values to stream");
      if (typeof chunk === "string" || chunk instanceof Uint8Array) return;
      throw coded(
        TypeError,
        "ERR_INVALID_ARG_TYPE",
        `The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. ${received(chunk)}`,
      );
    }
    module.exports = {
      BEYOND_ASCII,
      NOT_IN_HEADER,
      NOT_IN_TOKEN,
      checkChunk,
      checkHeaderName,
      checkHeaderValue,
      coded,
      headersSent,
      writeAfterEnd,
    };
  },
});

// node-lib:lean/http/bytes
var require_bytes = __commonJS({
  "node-lib:lean/http/bytes"(exports, module) {
    "use strict";
    init_buffer();
    var { BEYOND_ASCII } = require_errors();
    var last = { ascii: "" };
    function isAscii(text) {
      if (text === last.ascii) return true;
      if (BEYOND_ASCII.test(text)) return false;
      last.ascii = text;
      return true;
    }
    function utf83(text) {
      if (isAscii(text)) return text;
      const length = text.length;
      let at = 0;
      let bytes = "";
      while (at < length) {
        let point = text.charCodeAt(at++);
        if (point >= 55296 && point < 57344) {
          const low = point < 56320 && at < length ? text.charCodeAt(at) : 0;
          if (low >= 56320 && low < 57344) {
            point = 65536 + ((point - 55296) << 10) + (low - 56320);
            at++;
          } else point = 65533;
        }
        if (point < 128) bytes += String.fromCharCode(point);
        else {
          const last2 = 128 | (point & 63);
          if (point < 2048) bytes += String.fromCharCode(192 | (point >> 6), last2);
          else {
            const second = 128 | ((point >> 6) & 63);
            if (point < 65536) bytes += String.fromCharCode(224 | (point >> 12), second, last2);
            else bytes += String.fromCharCode(240 | (point >> 18), 128 | ((point >> 12) & 63), second, last2);
          }
        }
      }
      return bytes;
    }
    var CHARACTERS = [];
    for (let byte = 0; byte < 256; byte++) CHARACTERS.push(String.fromCharCode(byte));
    function bytesOf2(array) {
      const length = array.length;
      let bytes = "";
      for (let index = 0; index < length; index++) bytes += CHARACTERS[array[index]];
      return bytes;
    }
    module.exports = { bytesOf: bytesOf2, utf8: utf83 };
  },
});

// scripts/edge-demo/buffer.js
var buffer_exports = {};
__export(buffer_exports, {
  Buffer: () => Buffer2,
});
var import_bytes, Buffer2;
var init_buffer = __esm({
  "scripts/edge-demo/buffer.js"() {
    "use strict";
    import_bytes = __toESM(require_bytes(), 1);
    Buffer2 = class _Buffer extends Uint8Array {
      static byteLength(text) {
        return (0, import_bytes.utf8)(text).length;
      }
      static from(text, encoding) {
        const bytes = encoding === "latin1" ? text : (0, import_bytes.utf8)(text);
        const buffer = new _Buffer(bytes.length);
        for (let index = 0; index < bytes.length; index++) buffer[index] = bytes.charCodeAt(index);
        return buffer;
      }
      static concat(parts) {
        const buffer = new _Buffer(parts.reduce((length, part) => length + part.length, 0));
        let at = 0;
        for (const part of parts) {
          buffer.set(part, at);
          at += part.length;
        }
        return buffer;
      }
      toString() {
        return decodeURIComponent(escape((0, import_bytes.bytesOf)(this)));
      }
    };
  },
});

// node-lib:lean/http/events
var require_events = __commonJS({
  "node-lib:lean/http/events"(exports, module) {
    "use strict";
    init_buffer();
    var NONE = [];
    function makeEmitter() {
      function Entry(listener, isOnce) {
        this.listener = listener;
        this.isOnce = isOnce;
      }
      function Emitter2() {
        this.entries = void 0;
      }
      function add(emitter, name, entry) {
        emitter.entries ??= /* @__PURE__ */ new Map();
        emitter.entries.set(name, [...entriesOf(emitter, name), entry]);
      }
      const entriesOf = (emitter, name) => emitter.entries?.get(name) ?? NONE;
      function taken(emitter, name, entry) {
        if (entry.isOnce) emitter.removeListener(name, entry.listener);
        return entry.listener;
      }
      Emitter2.prototype.on = function (name, listener) {
        add(this, name, new Entry(listener, false));
        return this;
      };
      Emitter2.prototype.addListener = function (name, listener) {
        return this.on(name, listener);
      };
      Emitter2.prototype.once = function (name, listener) {
        add(this, name, new Entry(listener, true));
        return this;
      };
      Emitter2.prototype.removeListener = function (name, listener) {
        const entries = entriesOf(this, name);
        let last = entries.length - 1;
        while (last >= 0 && entries[last].listener !== listener) last--;
        if (last >= 0)
          this.entries.set(
            name,
            entries.filter((_, index) => index !== last),
          );
        return this;
      };
      Emitter2.prototype.off = function (name, listener) {
        return this.removeListener(name, listener);
      };
      Emitter2.prototype.removeAllListeners = function (name) {
        if (name === void 0) this.entries = void 0;
        else this.entries?.delete(name);
        return this;
      };
      Emitter2.prototype.listenerCount = function (name) {
        return entriesOf(this, name).length;
      };
      Emitter2.prototype.listeners = function (name) {
        return entriesOf(this, name).map((entry) => entry.listener);
      };
      Emitter2.prototype.emit = function (name, ...args) {
        const entries = entriesOf(this, name);
        for (let index = 0; index < entries.length; index++) taken(this, name, entries[index]).apply(this, args);
        return entries.length > 0;
      };
      Emitter2.prototype.emitTwo = function (name, first, second) {
        const entries = entriesOf(this, name);
        for (let index = 0; index < entries.length; index++)
          taken(this, name, entries[index]).call(this, first, second);
      };
      return Emitter2;
    }
    var Emitter = makeEmitter();
    var ServerEmitter = makeEmitter();
    function emitError(emitter, error) {
      if (!emitter.emit("error", error)) throw error;
    }
    module.exports = { Emitter, ServerEmitter, emitError };
  },
});

// node-lib:lean/http/head
var require_head = __commonJS({
  "node-lib:lean/http/head"(exports, module) {
    "use strict";
    init_buffer();
    var { NOT_IN_HEADER, NOT_IN_TOKEN } = require_errors();
    var METHODS = /* @__PURE__ */ new Set(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]);
    var VERSION = " HTTP/1.1\r\n";
    var NOT_IN_URL = /[^\x21-\x7e]/;
    var LARGEST = 16e3;
    var MOST_HEADERS = 1e3;
    var MOST_DIGITS = 15;
    function Head(method, url, rawHeaders, major, minor) {
      this.method = method;
      this.url = url;
      this.rawHeaders = rawHeaders;
      this.major = major;
      this.minor = minor;
      this.keepsAlive = true;
      this.length = 0;
      this.end = 0;
      this.expects = "";
    }
    var isBlank = (unit) => unit === 32 || unit === 9;
    function isLength(value) {
      if (value.length === 0 || value.length > MOST_DIGITS) return false;
      for (let at = 0; at < value.length; at++) {
        const unit = value.charCodeAt(at);
        if (unit < 48 || unit > 57) return false;
      }
      return true;
    }
    function readHead(bytes) {
      const input = "" + bytes;
      const space = input.indexOf(" ");
      const method = space > 0 && space < 8 ? input.slice(0, space) : "";
      if (!METHODS.has(method) || input.charCodeAt(space + 1) !== 47) return void 0;
      let at = input.indexOf(" ", space + 1);
      if (at < 0 || input.slice(at, at + VERSION.length) !== VERSION) return void 0;
      const url = input.slice(space + 1, at);
      if (NOT_IN_URL.test(url)) return void 0;
      const rawHeaders = [];
      const head = new Head(method, url, rawHeaders, 1, 1);
      at += VERSION.length;
      let hasHost = false;
      let hasLength = false;
      for (;;) {
        const lineEnd = input.indexOf("\r", at);
        if (lineEnd < 0 || lineEnd > LARGEST || input.charCodeAt(lineEnd + 1) !== 10) return void 0;
        if (lineEnd === at) break;
        const colon = input.indexOf(":", at);
        if (colon <= at || colon > lineEnd) return void 0;
        const name = input.slice(at, colon);
        let from = colon + 1;
        while (from < lineEnd && isBlank(input.charCodeAt(from))) from++;
        let end = lineEnd;
        while (end > from && isBlank(input.charCodeAt(end - 1))) end--;
        const value = input.slice(from, end);
        at = lineEnd + 2;
        if (NOT_IN_TOKEN.test(name) || NOT_IN_HEADER.test(value)) return void 0;
        rawHeaders.push(name, value);
        switch (name.length) {
          case 4:
            hasHost = hasHost || name.toLowerCase() === "host";
            break;
          case 6:
            if (name.toLowerCase() === "expect") return void 0;
            break;
          case 7:
            if (name.toLowerCase() === "upgrade") return void 0;
            break;
          case 10:
            if (name.toLowerCase() === "connection") {
              const wish = value.toLowerCase();
              if (wish === "close") head.keepsAlive = false;
              else if (wish !== "keep-alive") return void 0;
            }
            break;
          case 14:
            if (name.toLowerCase() === "content-length") {
              if (hasLength || !isLength(value)) return void 0;
              hasLength = true;
              head.length = Number(value);
            }
            break;
          case 16:
            if (name.toLowerCase() === "proxy-connection") return void 0;
            break;
          case 17:
            if (name.toLowerCase() === "transfer-encoding") return void 0;
            break;
        }
      }
      if (!hasHost || rawHeaders.length > 2 * MOST_HEADERS) return void 0;
      head.end = at + 2;
      return head;
    }
    module.exports = { Head, readHead };
  },
});

// node-lib:lean/http/jobs
var require_jobs = __commonJS({
  "node-lib:lean/http/jobs"(exports, module) {
    "use strict";
    init_buffer();
    var jobs = [];
    var isRunning = false;
    function runJobs() {
      isRunning = true;
      while (jobs.length > 0) {
        const now = jobs;
        jobs = [];
        for (let index = 0; index < now.length; index++) now[index]();
      }
      isRunning = false;
    }
    function enter2(work) {
      isRunning = true;
      work();
      runJobs();
    }
    function later(job) {
      jobs.push(job);
      if (isRunning) return;
      isRunning = true;
      Promise.resolve().then(runJobs);
    }
    module.exports = { enter: enter2, later };
  },
});

// node-lib:lean/http/request
var require_request = __commonJS({
  "node-lib:lean/http/request"(exports, module) {
    "use strict";
    init_buffer();
    var { Buffer: Buffer3 } = (init_buffer(), __toCommonJS(buffer_exports));
    var { coded } = require_errors();
    var { Emitter, emitError } = require_events();
    var { later } = require_jobs();
    var SINGLE = /* @__PURE__ */ new Set([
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
        const before = headers[name];
        if (name === "set-cookie")
          if (before === void 0) headers[name] = [value];
          else before.push(value);
        else if (before === void 0) headers[name] = value;
        else if (!SINGLE.has(name)) headers[name] = before + (name === "cookie" ? "; " : ", ") + value;
      }
      return headers;
    }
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
      this.waiting = void 0;
      this.isFlowing = false;
      this.wake = void 0;
      this.isDumped = false;
      this.encoding = void 0;
      this.rest = "";
    }
    IncomingMessage.prototype = Object.create(Emitter.prototype);
    IncomingMessage.prototype.constructor = IncomingMessage;
    IncomingMessage.prototype.on = function (name, listener) {
      Emitter.prototype.on.call(this, name, listener);
      if (name === "data") this.resume();
      return this;
    };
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
      return partsOf(
        () => take2(this),
        (wake) => void (this.wake = wake),
        () => void (this.readableEnded || giveUp(this)),
      );
    };
    async function* partsOf(take3, sleep, stop) {
      try {
        for (;;) {
          const part = take3();
          if (part === null) return;
          if (part === void 0) await new Promise(sleep);
          else yield part;
        }
      } finally {
        stop();
      }
    }
    function take2(request) {
      if (request.errored) throw request.errored;
      if (request.waiting !== void 0 && request.waiting.length > 0) return decoded(request, request.waiting.shift());
      if (request.complete && request.rest !== "") return takeRest(request);
      return request.destroyed || isRead(request) ? null : void 0;
    }
    function isRead(request) {
      if (request.readableEnded) return true;
      if (!request.complete || (request.waiting !== void 0 && request.waiting.length > 0)) return false;
      request.readableEnded = true;
      later(() => tellEnd(request));
      return true;
    }
    function addToBody(request, bytes) {
      if (request.isDumped) return;
      (request.waiting ??= []).push(bytes);
      goOn(request);
    }
    function completeBody(request) {
      request.complete = true;
      goOn(request);
    }
    function goOn(request) {
      if (request.isFlowing) flowLater(request);
      if (request.wake !== void 0) request.wake();
    }
    function dump(request) {
      if (request.isFlowing) return;
      request.isDumped = true;
      request.waiting = void 0;
    }
    function abort(request) {
      if (request.destroyed) return;
      request.destroyed = true;
      request.aborted = true;
      if (!request.readableEnded) request.errored = coded(Error, "ECONNRESET", "aborted");
      goOn(request);
      later(() => {
        request.emit("aborted");
        if (request.errored && request.listenerCount("error") > 0) emitError(request, request.errored);
        request.emit("close");
      });
    }
    function giveUp(request, error) {
      if (request.destroyed) return;
      request.destroyed = true;
      request.aborted = true;
      request.emit("aborted");
      request.errored = error ?? null;
      goOn(request);
      later(() => {
        if (error) emitError(request, error);
        request.emit("close");
      });
    }
    function flowLater(request) {
      if (!request.readableEnded) later(() => flow(request));
    }
    function flow(request) {
      while (request.isFlowing && !request.destroyed && request.waiting !== void 0 && request.waiting.length > 0)
        request.emit("data", decoded(request, request.waiting.shift()));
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
    function decoded(request, bytes) {
      if (request.encoding === void 0) return Buffer3.from(bytes, "latin1");
      if (request.encoding === "latin1") return bytes;
      const text = request.rest + bytes;
      const end = wholeEnd(text);
      request.rest = text.slice(end);
      return Buffer3.from(text.slice(0, end), "latin1").toString();
    }
    function takeRest(request) {
      const text = Buffer3.from(request.rest, "latin1").toString();
      request.rest = "";
      return text;
    }
    function wholeEnd(bytes) {
      const { length } = bytes;
      for (let size = 1; size <= 3 && size <= length; size++) {
        const byte = bytes.charCodeAt(length - size);
        if (byte < 128) break;
        if (byte < 192) continue;
        const wanted = byte < 224 ? 2 : byte < 240 ? 3 : 4;
        return wanted > size ? length - size : length;
      }
      return length;
    }
    module.exports = { IncomingMessage, abort, addToBody, completeBody, dump };
  },
});

// node-lib:lean/http/status-codes
var require_status_codes = __commonJS({
  "node-lib:lean/http/status-codes"(exports, module) {
    "use strict";
    init_buffer();
    module.exports.STATUS_CODES = {
      100: "Continue",
      101: "Switching Protocols",
      102: "Processing",
      103: "Early Hints",
      200: "OK",
      201: "Created",
      202: "Accepted",
      203: "Non-Authoritative Information",
      204: "No Content",
      205: "Reset Content",
      206: "Partial Content",
      207: "Multi-Status",
      208: "Already Reported",
      226: "IM Used",
      300: "Multiple Choices",
      301: "Moved Permanently",
      302: "Found",
      303: "See Other",
      304: "Not Modified",
      305: "Use Proxy",
      307: "Temporary Redirect",
      308: "Permanent Redirect",
      400: "Bad Request",
      401: "Unauthorized",
      402: "Payment Required",
      403: "Forbidden",
      404: "Not Found",
      405: "Method Not Allowed",
      406: "Not Acceptable",
      407: "Proxy Authentication Required",
      408: "Request Timeout",
      409: "Conflict",
      410: "Gone",
      411: "Length Required",
      412: "Precondition Failed",
      413: "Payload Too Large",
      414: "URI Too Long",
      415: "Unsupported Media Type",
      416: "Range Not Satisfiable",
      417: "Expectation Failed",
      418: "I'm a Teapot",
      421: "Misdirected Request",
      422: "Unprocessable Entity",
      423: "Locked",
      424: "Failed Dependency",
      425: "Too Early",
      426: "Upgrade Required",
      428: "Precondition Required",
      429: "Too Many Requests",
      431: "Request Header Fields Too Large",
      451: "Unavailable For Legal Reasons",
      500: "Internal Server Error",
      501: "Not Implemented",
      502: "Bad Gateway",
      503: "Service Unavailable",
      504: "Gateway Timeout",
      505: "HTTP Version Not Supported",
      506: "Variant Also Negotiates",
      507: "Insufficient Storage",
      508: "Loop Detected",
      509: "Bandwidth Limit Exceeded",
      510: "Not Extended",
      511: "Network Authentication Required",
    };
  },
});

// node-lib:lean/http/response
var require_response = __commonJS({
  "node-lib:lean/http/response"(exports, module) {
    "use strict";
    init_buffer();
    var { Buffer: Buffer3 } = (init_buffer(), __toCommonJS(buffer_exports));
    var { bytesOf: bytesOf2, utf8: utf83 } = require_bytes();
    var { NOT_IN_HEADER, checkChunk, checkHeaderName, checkHeaderValue, coded, headersSent, writeAfterEnd } =
      require_errors();
    var { Emitter, emitError } = require_events();
    var { later } = require_jobs();
    var { STATUS_CODES } = require_status_codes();
    var dateSecond = -1;
    var dateLine = "";
    function dateHeader() {
      const second = Math.floor(Date.now() / 1e3);
      if (second !== dateSecond) {
        dateSecond = second;
        dateLine = "Date: " + new Date(second * 1e3).toUTCString() + "\r\n";
      }
      return dateLine;
    }
    function ServerResponse(req, socket, keepsAlive) {
      Emitter.call(this);
      this.req = req;
      this.socket = socket;
      this.connection = socket;
      this.statusCode = 200;
      this.statusMessage = void 0;
      this.sendDate = true;
      this.headersSent = false;
      this.finished = false;
      this.writableEnded = false;
      this.writableFinished = false;
      this.destroyed = false;
      this.shouldKeepAlive = keepsAlive && req.httpVersionMinor > 0;
      this.canUseChunks = req.httpVersionMajor === 1 && req.httpVersionMinor === 1;
      this.isChunked = false;
      this.hasBody = req.method !== "HEAD";
      this.fields = [];
      this.removed = void 0;
      this.head = "";
      this.isHeadSent = false;
      this.hasConnection = false;
      this.hasFraming = false;
      this.hasDate = false;
      this.hasKeepAlive = false;
      this.hasWideHeader = false;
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
      return at < 0 ? void 0 : this.fields[at + 2];
    };
    ServerResponse.prototype.hasHeader = function (name) {
      return find(this, name) >= 0;
    };
    ServerResponse.prototype.getHeaderNames = function () {
      return this.fields.filter((_, index) => index % 3 === 0);
    };
    ServerResponse.prototype.getHeaders = function () {
      const headers = /* @__PURE__ */ Object.create(null);
      for (let at = 0; at < this.fields.length; at += 3) headers[this.fields[at]] = this.fields[at + 2];
      return headers;
    };
    ServerResponse.prototype.removeHeader = function (name) {
      if (this.headersSent) throw headersSent("remove");
      const at = find(this, name);
      if (at >= 0) this.fields.splice(at, 3);
      (this.removed ??= /* @__PURE__ */ new Set()).add(String(name).toLowerCase());
    };
    var isRemoved = (response, name) => response.removed !== void 0 && response.removed.has(name);
    ServerResponse.prototype.writeHead = function (status, message, headers) {
      if (this.headersSent) throw headersSent("write");
      const code = status | 0;
      if (code < 100 || code > 999)
        throw coded(RangeError, "ERR_HTTP_INVALID_STATUS_CODE", `Invalid status code: ${status}`);
      if (typeof message === "string") this.statusMessage = message;
      this.statusCode = code;
      let given = typeof message === "string" ? headers : (headers ?? message);
      if (given && this.fields.length > 0) {
        addFields(this, given);
        given = void 0;
      }
      fixHead(this, given, -1);
      return this;
    };
    function addFields(response, given) {
      if (Array.isArray(given)) {
        const pairs = Array.isArray(given[0]) ? given.flat() : given;
        for (let index = 0; index < pairs.length; index += 2) response.removeHeader(pairs[index]);
        for (let index = 0; index < pairs.length; index += 2) response.appendHeader(pairs[index], pairs[index + 1]);
      } else for (const name of Object.keys(given)) response.setHeader(name, given[name]);
    }
    function addToHead(response, name, value) {
      if (!Array.isArray(value)) response.head += name + ": " + value + "\r\n";
      else if (value.length > 1 && name.toLowerCase() === "cookie")
        response.head += name + ": " + value.join("; ") + "\r\n";
      else for (let index = 0; index < value.length; index++) response.head += name + ": " + value[index] + "\r\n";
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
    function checkAndAdd(response, name, value) {
      checkHeaderName(name);
      if (checkHeaderValue(name, value)) response.hasWideHeader = true;
      addToHead(response, name, value);
    }
    function fixHead(response, given, length) {
      const fields = response.fields;
      const statusCode = response.statusCode;
      const isBodyless = statusCode === 204 || statusCode === 304 || statusCode < 200;
      if (isBodyless) response.hasBody = false;
      const message = response.statusMessage ?? STATUS_CODES[statusCode] ?? "unknown";
      if (NOT_IN_HEADER.test(message)) throw coded(TypeError, "ERR_INVALID_CHAR", "Invalid character in statusMessage");
      response.head = "HTTP/1.1 " + statusCode + " " + message + "\r\n";
      if (!given) for (let at = 0; at < fields.length; at += 3) addToHead(response, fields[at + 1], fields[at + 2]);
      else if (Array.isArray(given)) {
        const pairs = Array.isArray(given[0]) ? given.flat() : given;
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
      let isLast = !response.shouldKeepAlive || (!response.hasFraming && !response.canUseChunks);
      if (!response.hasConnection && !isRemoved(response, "connection"))
        if (isLast) response.head += "Connection: close\r\n";
        else response.head += response.hasKeepAlive ? "Connection: keep-alive\r\n" : response.socket.keepAliveLines();
      if (!response.hasFraming && response.hasBody && response.canUseChunks)
        if (length >= 0 && !isRemoved(response, "content-length"))
          response.head += "Content-Length: " + length + "\r\n";
        else if (!isRemoved(response, "transfer-encoding")) {
          response.head += "Transfer-Encoding: chunked\r\n";
          response.isChunked = true;
        } else isLast = true;
      if (isLast) response.socket.isLast = true;
      response.head += "\r\n";
      response.headersSent = true;
    }
    function chunkBytes(chunk, encoding) {
      if (typeof chunk !== "string") return bytesOf2(chunk);
      const isUtf8 = typeof encoding !== "string" || encoding === "utf8" || encoding === "utf-8";
      return isUtf8 ? utf83(chunk) : bytesOf2(Buffer3.from(chunk, encoding));
    }
    function send(response, chunk, encoding, isEnd) {
      const bytes = chunkBytes(chunk, encoding);
      if (!response.headersSent) fixHead(response, void 0, isEnd ? bytes.length : -1);
      if (!response.isHeadSent && response.hasWideHeader && typeof chunk === "string" && chunk !== "")
        response.head = utf83(response.head);
      if (!response.hasBody || !response.isChunked) return sendNow(response, response.hasBody ? bytes : "");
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
    function chunkOf(response) {
      const pending = response.pending;
      response.pending = "";
      return pending === "" ? "" : pending.length.toString(16) + "\r\n" + pending + "\r\n";
    }
    function refuseWrite(response, callback) {
      const error = writeAfterEnd();
      later(() => {
        if (callback !== void 0) callback(error);
        emitError(response, error);
      });
    }
    function callbackOf(first, second, third) {
      if (typeof first === "function") return first;
      if (typeof second === "function") return second;
      return typeof third === "function" ? third : void 0;
    }
    ServerResponse.prototype.flushHeaders = function () {
      if (!this.headersSent) fixHead(this, void 0, -1);
      sendNow(this, "");
    };
    ServerResponse.prototype.writeContinue = function (callback) {
      this.socket.send("HTTP/1.1 100 Continue\r\n\r\n");
      if (callback !== void 0) later(callback);
    };
    ServerResponse.prototype.write = function (chunk, encoding, done) {
      const callback = callbackOf(encoding, done);
      checkChunk(chunk);
      if (this.destroyed) return false;
      if (this.finished) {
        refuseWrite(this, callback);
        return false;
      }
      send(this, chunk, encoding, false);
      if (callback !== void 0) later(callback);
      this.needsDrain = !this.socket.hasRoom();
      return !this.needsDrain;
    };
    ServerResponse.prototype.end = function (chunk, encoding, done) {
      const callback = callbackOf(chunk, encoding, done);
      const hasChunk = chunk !== void 0 && chunk !== null && typeof chunk !== "function" && chunk !== "";
      if (this.destroyed) return this;
      if (this.finished) {
        if (hasChunk) refuseWrite(this, callback);
        else if (callback !== void 0) later(callback);
        return this;
      }
      if (hasChunk) checkChunk(chunk);
      send(this, hasChunk ? chunk : "", encoding, true);
      this.finished = true;
      this.writableEnded = true;
      this.socket.endAnswer();
      if (this.entries !== void 0 || callback !== void 0) later(() => finish(this, callback));
      else this.writableFinished = true;
      return this;
    };
    function finish(response, callback) {
      response.writableFinished = true;
      if (callback !== void 0) callback();
      response.emit("finish");
      response.destroyed = true;
      response.emit("close");
    }
    ServerResponse.prototype.destroy = function (error) {
      if (!this.destroyed) this.socket.destroy(error);
      return this;
    };
    function abandon(response) {
      if (response.destroyed || response.finished) return;
      response.destroyed = true;
      later(() => response.emit("close"));
    }
    module.exports = { ServerResponse, abandon };
  },
});

// node-lib:bindings/http/grammar
var require_grammar = __commonJS({
  "node-lib:bindings/http/grammar"(exports, module) {
    "use strict";
    init_buffer();
    var AGAIN = true;
    var [TAB, LF, CR, SPACE, SLASH, COLON, SEMICOLON] = [9, 10, 13, 32, 47, 58, 59];
    var [QUOTE, HASH, ASTERISK, DOT, EQUALS, QUESTION, BACKSLASH] = [34, 35, 42, 46, 61, 63, 92];
    var LARGEST_LENGTH = 2 ** 64;
    var LENIENT = {
      HEADERS: 1,
      CHUNKED_LENGTH: 2,
      KEEP_ALIVE: 4,
      TRANSFER_ENCODING: 8,
      VERSION: 16,
      DATA_AFTER_CLOSE: 32,
      OPTIONAL_LF_AFTER_CR: 64,
      OPTIONAL_CRLF_AFTER_CHUNK: 128,
      OPTIONAL_CR_BEFORE_LF: 256,
      SPACES_AFTER_CHUNK_SIZE: 512,
      HEADER_VALUE_RELAXED: 1024,
    };
    var ParseFailure = class {
      constructor(code, reason, at) {
        this.code = `HPE_${code}`;
        this.reason = reason;
        this.at = at;
      }
    };
    var isLineEnd = (byte) => byte === CR || byte === LF;
    var tableOf = (accepts) => Uint8Array.from({ length: 256 }, (_, byte) => (accepts(byte) ? 1 : 0));
    var isAlphanumeric = (byte) => /[0-9A-Za-z]/.test(String.fromCharCode(byte));
    var IN_TOKEN = tableOf(
      (byte) => byte < 128 && (isAlphanumeric(byte) || "!#$%&'*+-.^_`|~".includes(String.fromCharCode(byte))),
    );
    var IN_VALUE = tableOf((byte) => byte === TAB || (byte >= SPACE && byte !== 127));
    var IN_LINE = tableOf((byte) => !isLineEnd(byte));
    var IN_RELAXED_VALUE = tableOf((byte) => byte !== 0 && !isLineEnd(byte));
    var IN_URL = tableOf((byte) => byte > SPACE && byte < 127);
    var isDigit = (byte) => byte >= 48 && byte <= 57;
    function collect(parser, table) {
      const { bytes } = parser;
      const start = parser.at;
      let end = start;
      while (end < bytes.length && table[bytes[end]]) end++;
      parser.track(end - start, end - start + 1);
      let text = "";
      for (let index = start; index < end; index++) text += String.fromCharCode(bytes[index]);
      parser.text += text;
      parser.at = end;
      return end < bytes.length;
    }
    var lineFeed = (next, code, reason) => (parser, byte) => {
      if (byte === LF) {
        parser.at++;
        return next(parser);
      }
      if (!parser.allows(LENIENT.OPTIONAL_LF_AFTER_CR)) parser.fail(code, reason);
      return next(parser);
    };
    var lineFeedBefore = (state, code, reason) =>
      lineFeed(
        (parser) => {
          parser.state = state();
          return AGAIN;
        },
        code,
        reason,
      );
    var states = {};
    module.exports = {
      AGAIN,
      TAB,
      LF,
      CR,
      SPACE,
      SLASH,
      COLON,
      SEMICOLON,
      QUOTE,
      HASH,
      ASTERISK,
      DOT,
      EQUALS,
      QUESTION,
      BACKSLASH,
      LARGEST_LENGTH,
      LENIENT,
      ParseFailure,
      isLineEnd,
      tableOf,
      IN_TOKEN,
      IN_VALUE,
      IN_LINE,
      IN_RELAXED_VALUE,
      IN_URL,
      isDigit,
      collect,
      lineFeed,
      lineFeedBefore,
      states,
    };
  },
});

// node-lib:bindings/http/start-line
var require_start_line = __commonJS({
  "node-lib:bindings/http/start-line"() {
    "use strict";
    init_buffer();
    var {
      AGAIN,
      TAB,
      LF,
      CR,
      SPACE,
      SLASH,
      COLON,
      QUOTE,
      HASH,
      ASTERISK,
      DOT,
      QUESTION,
      LENIENT,
      isLineEnd,
      IN_LINE,
      IN_URL,
      isDigit,
      collect,
      lineFeedBefore,
      states,
    } = require_grammar();
    var PROTOCOLS = ["HTTP", "RTSP", "ICE"];
    var VERSIONS = ["0.9", "1.0", "1.1", "2.0"];
    var PREFACE_END = "\r\n\r\nSM\r\n\r\n";
    var isLetter = (byte) => (byte | 32) >= 97 && (byte | 32) <= 122;
    Object.assign(states, {
      begin(parser, byte) {
        if (isLineEnd(byte)) return;
        parser.startMessage();
        parser.state = parser.isRequest ? states.method : states.protocol;
        return AGAIN;
      },
      method(parser, byte) {
        const { methods } = parser;
        if (byte === SPACE && methods.includes(parser.text)) {
          parser.method = parser.text;
          parser.text = "";
          parser.state = states.urlStart;
          return;
        }
        const longer = parser.text + String.fromCharCode(byte);
        if (!methods.some((method) => method.startsWith(longer)))
          parser.fail(
            "INVALID_METHOD",
            methods.includes(parser.text) ? "Expected space after method" : "Invalid method encountered",
          );
        parser.text = longer;
      },
      urlStart(parser, byte) {
        if (byte === SPACE) return;
        if (byte === TAB || isLineEnd(byte)) parser.fail("INVALID_URL", "Invalid characters in url", 1);
        if (parser.method === "CONNECT") parser.state = states.urlHost;
        else if (byte === SLASH || byte === ASTERISK) parser.state = states.url;
        else if (isLetter(byte)) parser.state = states.urlSchema;
        else parser.fail("INVALID_URL", "Unexpected start char in url");
        parser.urlPart = "path";
        return AGAIN;
      },
      urlSchema(parser, byte) {
        if (byte === SPACE || byte === TAB || isLineEnd(byte))
          parser.fail("INVALID_URL", "Invalid characters in url", 1);
        if (!isLetter(byte) && byte !== COLON) parser.fail("INVALID_URL", "Unexpected char in url schema");
        if (byte === COLON) parser.state = states.urlSlashes;
        parser.addToText(byte);
      },
      urlSlashes(parser, byte) {
        if (parser.text.endsWith(":") && (byte === SPACE || byte === TAB || isLineEnd(byte)))
          parser.fail("INVALID_URL", "Invalid characters in url", 1);
        if (byte !== SLASH) parser.fail("INVALID_URL", "Unexpected char in url schema");
        parser.addToText(byte);
        if (parser.text.endsWith("//")) parser.state = states.urlHost;
      },
      /** `//host` after a schema, or the `host:port` of `CONNECT`. */
      urlHost(parser, byte) {
        if (byte === SPACE || isLineEnd(byte)) return states.urlEnd(parser, byte);
        if (byte === TAB) parser.fail("INVALID_URL", "Invalid characters in url", 1);
        if (!IN_URL[byte] || byte === HASH || byte === QUOTE)
          parser.fail("INVALID_URL", "Unexpected char in url server");
        parser.addToText(byte);
        if (byte === SLASH && !/^[^/]*\/{1,2}$/.test(parser.text)) parser.state = states.url;
        else if (byte === QUESTION) {
          parser.state = states.url;
          parser.urlPart = "query";
        }
      },
      url(parser) {
        if (!collect(parser, IN_URL)) return AGAIN;
        const byte = parser.bytes[parser.at];
        if (byte === SPACE || isLineEnd(byte)) return states.urlEnd(parser, byte);
        if (byte === TAB) parser.fail("INVALID_URL", "Invalid characters in url", 1);
        if (parser.text.includes("#")) parser.urlPart = "fragment start";
        else if (parser.text.includes("?")) parser.urlPart = "query";
        return parser.fail("INVALID_URL", `Invalid char in url ${parser.urlPart}`);
      },
      urlEnd(parser, byte) {
        parser.url = parser.text;
        parser.text = "";
        if (byte === SPACE) {
          parser.state = states.protocol;
          return;
        }
        [parser.major, parser.minor] = [0, 9];
        parser.state = byte === CR ? states.urlFeed : states.headerStart;
      },
      urlFeed(parser, byte) {
        if (byte !== LF) parser.fail("INVALID_URL", "Expected CRLF");
        parser.state = states.headerStart;
      },
      protocol(parser, byte) {
        if (byte === SPACE && parser.text === "" && parser.isRequest) return;
        if (parser.text === "" && parser.isRequest && byte === TAB)
          parser.fail("INVALID_URL", "Invalid characters in url", 1);
        const known = parser.isRequest ? PROTOCOLS : [PROTOCOLS[0]];
        const longer = parser.text + String.fromCharCode(byte);
        if (!known.some((protocol) => `${protocol}/`.startsWith(longer)))
          parser.fail("INVALID_CONSTANT", "Expected HTTP/, RTSP/ or ICE/");
        parser.text = longer;
        if (byte === SLASH) parser.state = states.major;
        else if (parser.isRequest) parser.checkMethod(longer);
      },
      major(parser, byte) {
        if (!isDigit(byte)) parser.fail("INVALID_VERSION", "Invalid major version");
        parser.major = byte - 48;
        parser.state = states.dot;
      },
      dot(parser, byte) {
        if (byte !== DOT) parser.fail("INVALID_VERSION", "Expected dot");
        parser.state = states.minor;
      },
      minor(parser, byte) {
        if (!isDigit(byte)) parser.fail("INVALID_VERSION", "Invalid minor version");
        parser.minor = byte - 48;
        parser.text = "";
        if (!VERSIONS.includes(`${parser.major}.${parser.minor}`) && !parser.allows(LENIENT.VERSION))
          parser.fail("INVALID_VERSION", "Invalid HTTP version", 1);
        if (parser.method === "PRI") parser.state = states.preface;
        else parser.state = parser.isRequest ? states.requestLineEnd : states.statusStart;
      },
      /** What a client of HTTP/2 starts with, for whoever can go on with it. */
      preface(parser, byte) {
        if (byte !== PREFACE_END.charCodeAt(parser.text.length))
          parser.fail("INVALID_VERSION", "Expected HTTP/2 Connection Preface");
        parser.addToText(byte);
        if (parser.text === PREFACE_END) parser.fail("PAUSED_H2_UPGRADE", "Pause on PRI/Upgrade", 1);
      },
      requestLineEnd(parser, byte) {
        if (byte === CR) parser.state = states.requestLineFeed;
        else if (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF)) parser.state = states.headerStart;
        else parser.fail("INVALID_VERSION", "Expected CRLF after version", byte === LF ? 1 : 0);
      },
      statusStart(parser, byte) {
        if (byte !== SPACE) parser.fail("INVALID_VERSION", "Expected space after version");
        parser.state = states.status;
      },
      status(parser, byte) {
        if (!isDigit(byte)) parser.fail("INVALID_STATUS", "Invalid status code");
        parser.addToText(byte);
        if (parser.text.length < 3) return;
        parser.status = Number(parser.text);
        parser.text = "";
        parser.state = states.statusEnd;
      },
      statusEnd(parser, byte) {
        const isEnd = byte === CR || (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF));
        if (byte !== SPACE && !isEnd) parser.fail("INVALID_STATUS", "Invalid response status", byte === LF ? 1 : 0);
        parser.state = states.statusMessage;
        return byte === SPACE ? void 0 : AGAIN;
      },
      statusMessage(parser) {
        if (!collect(parser, IN_LINE)) return AGAIN;
        const byte = parser.bytes[parser.at];
        if (byte === LF && !parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
          parser.fail("CR_EXPECTED", "Missing expected CR after response line", 1);
        parser.statusMessage = parser.text;
        parser.text = "";
        parser.state = byte === CR ? states.startLineFeed : states.headerStart;
      },
      requestLineFeed: lineFeedBefore(() => states.headerStart, "STRICT", "Expected CRLF after version"),
      startLineFeed: lineFeedBefore(() => states.headerStart, "STRICT", "Expected LF after CR"),
    });
  },
});

// node-lib:bindings/http/fields
var require_fields = __commonJS({
  "node-lib:bindings/http/fields"() {
    "use strict";
    init_buffer();
    var {
      AGAIN,
      TAB,
      LF,
      CR,
      SPACE,
      COLON,
      LENIENT,
      isLineEnd,
      IN_TOKEN,
      IN_VALUE,
      IN_LINE,
      IN_RELAXED_VALUE,
      collect,
      lineFeed,
      states,
    } = require_grammar();
    var FRAMING_HEADERS = ["connection", "content-length", "proxy-connection", "transfer-encoding", "upgrade"];
    Object.assign(states, {
      headerStart(parser, byte) {
        if (byte === SPACE) {
          if (!parser.allows(LENIENT.HEADERS)) parser.fail("UNEXPECTED_SPACE", "Unexpected space after start line", 1);
          return;
        }
        parser.state = states.field;
        return AGAIN;
      },
      field(parser, first) {
        if (parser.text === "" && first === CR) {
          parser.state = states.headersFeed;
          return;
        }
        if (parser.text === "" && first === LF) {
          if (!parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
            parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
          parser.at++;
          parser.endHeaders();
          return AGAIN;
        }
        if (!collect(parser, IN_TOKEN)) return AGAIN;
        const byte = parser.bytes[parser.at];
        if (byte === SPACE && FRAMING_HEADERS.includes(parser.text.toLowerCase())) {
          if (!parser.allows(LENIENT.HEADERS)) parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
          parser.state = states.colon;
          return;
        }
        if (byte !== COLON || parser.text === "") parser.fail("INVALID_HEADER_TOKEN", "Invalid header token");
        parser.startValue();
        parser.at++;
        return AGAIN;
      },
      colon(parser, byte) {
        if (byte === SPACE) return;
        if (byte !== COLON) parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
        parser.startValue();
      },
      headersFeed: lineFeed(
        (parser) => {
          parser.endHeaders();
          return AGAIN;
        },
        "STRICT",
        "Expected LF after headers",
      ),
      valueStart(parser, byte) {
        if (byte === SPACE || byte === TAB) return;
        if (byte === LF && !parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
          parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char", 1);
        if (parser.headerKind === "content-length" && parser.contentLength !== void 0 && !isLineEnd(byte))
          parser.fail("UNEXPECTED_CONTENT_LENGTH", "Duplicate Content-Length");
        if (parser.headerKind === "transfer-encoding" && parser.isChunked && parser.isStrictAboutCodings())
          parser.fail("INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value", 1);
        parser.state = states.value;
        return AGAIN;
      },
      value(parser) {
        const table = parser.allows(LENIENT.HEADERS)
          ? IN_LINE
          : parser.allows(LENIENT.HEADER_VALUE_RELAXED)
            ? IN_RELAXED_VALUE
            : IN_VALUE;
        const start = parser.at;
        const isEnded = collect(parser, table);
        parser.checkValue(start);
        if (!isEnded) return AGAIN;
        const byte = parser.bytes[parser.at];
        const isEnd = byte === CR || (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF));
        if (!isEnd && byte === LF) parser.fail("CR_EXPECTED", "Missing expected CR after header value");
        if (!isEnd && parser.headerKind === "content-length")
          parser.fail("INVALID_CONTENT_LENGTH", "Invalid character in Content-Length");
        if (!isEnd) parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char");
        parser.state = byte === CR ? states.valueFeed : states.afterValue;
      },
      valueFeed(parser, byte) {
        if (byte !== LF) {
          if (parser.text === "") parser.fail("STRICT", "Expected LF after CR");
          parser.fail("LF_EXPECTED", "Missing expected LF after header value");
        }
        parser.state = states.afterValue;
      },
      afterValue(parser, byte) {
        if (byte === SPACE || byte === TAB) {
          if (!parser.allows(LENIENT.HEADERS))
            if (parser.text === "") parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char", 1);
            else parser.fail("INVALID_HEADER_TOKEN", "Unexpected whitespace after header value");
          parser.state = states.value;
          return AGAIN;
        }
        parser.endValue();
        parser.state = states.field;
        return AGAIN;
      },
    });
  },
});

// node-lib:bindings/http/body
var require_body = __commonJS({
  "node-lib:bindings/http/body"() {
    "use strict";
    init_buffer();
    var {
      AGAIN,
      LF,
      CR,
      SPACE,
      SEMICOLON,
      QUOTE,
      EQUALS,
      BACKSLASH,
      LARGEST_LENGTH,
      LENIENT,
      isDigit,
      isLineEnd,
      tableOf,
      TAB,
      IN_TOKEN,
      IN_VALUE,
      lineFeed,
      states,
    } = require_grammar();
    function hexDigit(byte) {
      if (isDigit(byte)) return byte - 48;
      return (byte | 32) >= 97 && (byte | 32) <= 102 ? (byte | 32) - 87 : -1;
    }
    var IN_QUOTES = tableOf(
      (byte) => byte === TAB || (byte >= SPACE && byte !== 127 && byte !== QUOTE && byte !== BACKSLASH),
    );
    Object.assign(states, {
      body(parser) {
        const { bytes, at } = parser;
        const end = Math.min(bytes.length, at + parser.remaining);
        parser.at = end;
        parser.remaining -= end - at;
        if (parser.remaining === 0) parser.state = parser.isChunked ? states.chunkDataEnd : states.messageEnd;
        parser.sink.onBody(at, end);
        if (parser.state === states.messageEnd) parser.endMessage();
        return AGAIN;
      },
      chunkSize(parser, byte) {
        const digit = hexDigit(byte);
        if (digit >= 0) {
          parser.remaining = (parser.remaining ?? 0) * 16 + digit;
          if (parser.remaining >= LARGEST_LENGTH) parser.fail("INVALID_CHUNK_SIZE", "Chunk size overflow", 1);
          return;
        }
        if (parser.remaining === void 0) parser.fail("INVALID_CHUNK_SIZE", "Invalid character in chunk size");
        parser.state = states.chunkSizeEnd;
        return AGAIN;
      },
      chunkSizeEnd(parser, byte) {
        if (byte === SPACE && parser.allows(LENIENT.SPACES_AFTER_CHUNK_SIZE)) return;
        if (byte === SEMICOLON) {
          parser.state = states.extensionStart;
          parser.trackExtensions(1);
          return;
        }
        if (!isLineEnd(byte))
          parser.fail("INVALID_CHUNK_SIZE", "Invalid character in chunk size", byte === SPACE ? 1 : 0);
        return parser.endChunkLine(byte, "size", 1);
      },
      extensionStart(parser, byte) {
        if (byte === SPACE || isLineEnd(byte)) parser.fail("STRICT", "Invalid character in chunk extensions", 1);
        parser.state = states.extensionName;
        return AGAIN;
      },
      extensionName(parser, byte) {
        parser.trackExtensions(1);
        if (IN_TOKEN[byte]) return;
        if (byte === EQUALS) parser.state = states.extensionValue;
        else if (byte === SEMICOLON) parser.state = states.extensionStart;
        else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension name");
        else parser.fail("STRICT", "Invalid character in chunk extensions name", 1);
      },
      extensionValue(parser, byte) {
        parser.trackExtensions(1);
        if (IN_TOKEN[byte]) return;
        if (byte === QUOTE) parser.state = states.extensionQuote;
        else if (byte === SEMICOLON) parser.state = states.extensionStart;
        else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension value");
        else parser.fail("STRICT", "Invalid character in chunk extensions value", 1);
      },
      extensionQuote(parser, byte) {
        parser.trackExtensions(1);
        if (byte === QUOTE) parser.state = states.extensionQuoteEnd;
        else if (byte === BACKSLASH) parser.state = states.extensionEscape;
        else if (!IN_QUOTES[byte]) parser.fail("STRICT", "Invalid character in chunk extensions quoted value", 1);
      },
      extensionEscape(parser, byte) {
        parser.trackExtensions(1);
        if (!IN_VALUE[byte]) parser.fail("STRICT", "Invalid quoted-pair in chunk extensions quoted value", 1);
        parser.state = states.extensionQuote;
      },
      extensionQuoteEnd(parser, byte) {
        if (byte === SEMICOLON) parser.state = states.extensionStart;
        else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension value");
        else parser.fail("STRICT", "Invalid character in chunk extensions quote value");
      },
      chunkFeed: lineFeed(
        (parser) => {
          parser.extensionSize = 0;
          parser.startChunk();
          return AGAIN;
        },
        "STRICT",
        "Expected LF after chunk size",
      ),
      chunkDataEnd(parser, byte) {
        if (byte === CR) {
          parser.state = states.chunkDataFeed;
          return;
        }
        if (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF)) {
          parser.startChunkSize();
          return;
        }
        if (byte === LF) parser.fail("CR_EXPECTED", "Missing expected CR after chunk data", 1);
        if (!parser.allows(LENIENT.OPTIONAL_CRLF_AFTER_CHUNK)) parser.fail("STRICT", "Expected LF after chunk data", 0);
        parser.startChunkSize();
        return AGAIN;
      },
      chunkDataFeed: lineFeed(
        (parser) => {
          parser.startChunkSize();
          return AGAIN;
        },
        "STRICT",
        "Expected LF after chunk data",
      ),
      untilEnd(parser) {
        const { at, bytes } = parser;
        parser.at = bytes.length;
        parser.sink.onBody(at, bytes.length);
        return AGAIN;
      },
      messageEnd() {},
      /** The other end speaks another protocol, though its message did not say which. */
      switched(parser) {
        parser.state = states.begin;
        return AGAIN;
      },
      closed(parser, byte) {
        if (!isLineEnd(byte) && !parser.allows(LENIENT.DATA_AFTER_CLOSE))
          parser.fail("CLOSED_CONNECTION", "Data after `Connection: close`", 1);
      },
    });
  },
});

// node-lib:bindings/http/messages
var require_messages = __commonJS({
  "node-lib:bindings/http/messages"(exports, module) {
    "use strict";
    init_buffer();
    var { AGAIN, LF, CR, LARGEST_LENGTH, LENIENT, ParseFailure, states } = require_grammar();
    require_start_line();
    require_fields();
    require_body();
    var LONGEST_EXTENSIONS = 16384;
    var RTSP_ONLY =
      "DESCRIBE ANNOUNCE SETUP PLAY PAUSE TEARDOWN GET_PARAMETER SET_PARAMETER REDIRECT RECORD FLUSH".split(" ");
    var RTSP_TOO = ["OPTIONS", "GET", "POST"];
    var isBlank = (character) => character === " " || character === "	";
    function trimmed(text) {
      let start = 0;
      let end = text.length;
      while (start < end && isBlank(text[start])) start++;
      while (end > start && isBlank(text[end - 1])) end--;
      return text.slice(start, end);
    }
    var MessageParser = class {
      constructor(sink, methods) {
        this.sink = sink;
        this.methods = methods;
      }
      start(isRequest, leniency, largestHeaders) {
        this.isRequest = isRequest;
        this.leniency = leniency;
        this.largestHeaders = largestHeaders;
        this.failure = void 0;
        this.isPaused = false;
        this.upgrade = false;
        this.text = "";
        this.state = states.begin;
      }
      /** Reads `bytes`; the number of those that it took, all of them unless another protocol follows. */
      execute(bytes) {
        this.bytes = bytes;
        this.at = 0;
        if (this.isPaused) throw new ParseFailure("PAUSED", "Paused", 0);
        if (this.failure !== void 0) throw this.failure;
        this.isStopped = false;
        this.next = [];
        try {
          while (this.at < bytes.length && !this.isStopped) if (this.state(this, bytes[this.at]) !== AGAIN) this.at++;
        } catch (reason) {
          this.failure =
            reason instanceof ParseFailure ? reason : new ParseFailure("JS_EXCEPTION", "JS Exception", this.at);
          throw reason;
        }
        const { at } = this;
        if (this.next.length > 0 && !this.isStopped)
          this.execute((init_buffer(), __toCommonJS(buffer_exports)).Buffer.concat(this.next));
        return at;
      }
      /** Bytes that come while `sink` still learns of those before them. */
      readNext(bytes) {
        this.next.push(bytes);
      }
      stop() {
        this.isStopped = true;
      }
      /** The connection has ended. */
      finish() {
        if (this.failure !== void 0) return;
        if (this.state === states.untilEnd) this.endMessage();
        else if (this.state !== states.begin && this.state !== states.closed)
          throw (this.failure = new ParseFailure("INVALID_EOF_STATE", "Invalid EOF state", 0));
      }
      fail(code, reason, offset = 0) {
        throw new ParseFailure(code, reason, this.at + offset);
      }
      allows(leniency) {
        return (this.leniency & leniency) !== 0;
      }
      addToText(byte) {
        this.track(1);
        this.text += String.fromCharCode(byte);
      }
      /** `count` more bytes of what a message starts with. */
      track(count, offset = 0) {
        this.headerSize += count;
        if (this.headerSize >= this.largestHeaders) this.failForSize(Math.min(offset, this.bytes.length - this.at));
      }
      failForSize(offset = 0) {
        this.fail("HEADER_OVERFLOW", "Header overflow", offset);
      }
      checkMethod(protocol) {
        const { method } = this;
        if (protocol === "ICE" && method !== "SOURCE")
          this.fail("INVALID_CONSTANT", "Expected SOURCE method for ICE/x.x request", 1);
        if (protocol === "RTSP" && !RTSP_ONLY.includes(method) && !RTSP_TOO.includes(method))
          this.fail("INVALID_CONSTANT", "Invalid method for RTSP/x.x request", 1);
        if (protocol === "HTTP" && RTSP_ONLY.includes(method))
          this.fail("INVALID_CONSTANT", "Invalid method for HTTP/x.x request", 1);
      }
      trackExtensions(count) {
        this.extensionSize += count;
        if (this.extensionSize > LONGEST_EXTENSIONS)
          this.fail("CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
      }
      startMessage() {
        Object.assign(this, {
          headerSize: 0,
          extensionSize: 0,
          text: "",
          method: void 0,
          url: "",
          status: 0,
          statusMessage: "",
          contentLength: void 0,
          hasTransferEncoding: false,
          isChunked: false,
          isTrailer: false,
          hasBody: true,
          remaining: void 0,
          connection: { close: false, "keep-alive": false, upgrade: false },
          hasUpgradeHeader: false,
        });
        this.sink.onMessageBegin();
      }
      startValue() {
        this.header = this.text;
        this.text = "";
        this.headerKind = this.header.toLowerCase();
        const isBoth = this.allows(LENIENT.CHUNKED_LENGTH);
        if (this.headerKind === "content-length" && this.hasTransferEncoding && !isBoth)
          this.fail("INVALID_CONTENT_LENGTH", "Content-Length can't be present with Transfer-Encoding", 1);
        if (this.headerKind === "transfer-encoding" && this.contentLength !== void 0 && !isBoth)
          this.fail("INVALID_TRANSFER_ENCODING", "Transfer-Encoding can't be present with Content-Length", 1);
        this.state = states.valueStart;
      }
      isStrictAboutCodings() {
        return this.isRequest && !this.allows(LENIENT.TRANSFER_ENCODING);
      }
      /** What came of a value since `start` can already be wrong. */
      checkValue(start) {
        const offset = start - this.at;
        if (this.headerKind === "content-length") {
          const [digits] = /^\d*/.exec(this.text);
          const isTooLarge = Number(digits) >= LARGEST_LENGTH;
          const isWrong = !/^\d*[ \t]*$/.test(this.text);
          const added = this.at - start;
          const before2 = this.text.length - added;
          if (isTooLarge) this.fail("INVALID_CONTENT_LENGTH", "Content-Length overflow", offset + 20 - before2);
          if (isWrong) {
            const at = /^\d*[ \t]*/.exec(this.text)[0].length;
            const wrong = /[^ \t\d]/.exec(this.text)?.index === at ? at : digits.length + 1;
            this.fail("INVALID_CONTENT_LENGTH", "Invalid character in Content-Length", offset + wrong - before2);
          }
        }
        if (this.headerKind !== "transfer-encoding" || !this.isStrictAboutCodings()) return;
        const end = /(?:^|,)[ \t]*chunked[ \t]*,/i.exec(this.text);
        if (end === null) return;
        const before = this.text.length - (this.at - start);
        this.fail(
          "INVALID_TRANSFER_ENCODING",
          "Invalid `Transfer-Encoding` header value",
          offset + end.index + end[0].length - before,
        );
      }
      endValue() {
        const { text } = this;
        const value = trimmed(text);
        this.text = "";
        const { headerKind } = this;
        if (headerKind === "content-length") {
          if (value === "") this.fail("INVALID_CONTENT_LENGTH", "Empty Content-Length");
          this.contentLength = Number(value);
        } else if (headerKind === "transfer-encoding") {
          if (value === "") this.fail("INVALID_TRANSFER_ENCODING", "Empty Transfer-Encoding");
          this.hasTransferEncoding = true;
          this.isChunked = /(?:^|,)[ \t]*chunked *$/i.test(text);
        } else if (headerKind === "upgrade") this.hasUpgradeHeader = value !== "";
        else if (headerKind === "connection" || headerKind === "proxy-connection")
          for (const token of value.toLowerCase().split(",")) {
            const word = trimmed(token);
            if (word in this.connection) this.connection[word] = true;
          }
        this.sink.onHeader(this.header, value);
      }
      /** The empty line after the headers, or after those that follow the last chunk. */
      endHeaders() {
        if (this.isTrailer) {
          this.endMessage();
          return;
        }
        const canUpgrade = this.isRequest || this.status === 101;
        this.upgrade =
          this.hasUpgradeHeader && this.connection.upgrade ? canUpgrade : this.isRequest && this.method === "CONNECT";
        const answer2 = this.sink.onHeadersComplete();
        if (answer2 === 2) this.upgrade = true;
        if (answer2 === 1 || answer2 === 2) this.hasBody = false;
        this.headerSize = 0;
        this.startBody();
      }
      startBody() {
        const announcesBody = this.isChunked || this.contentLength > 0;
        const isOver =
          this.upgrade && (this.method === "CONNECT" || !this.isRequest || !this.hasBody || !announcesBody);
        if (isOver || !this.hasBody || this.isBodyless()) this.endMessage();
        else if (this.isChunked) this.startChunkSize();
        else if (this.hasTransferEncoding) {
          if (this.isRequest && !this.allows(LENIENT.CHUNKED_LENGTH | LENIENT.TRANSFER_ENCODING))
            this.fail("INVALID_TRANSFER_ENCODING", "Request has invalid `Transfer-Encoding`");
          this.state = states.untilEnd;
        } else if (this.contentLength > 0) {
          this.remaining = this.contentLength;
          this.state = states.body;
        } else if (this.needsEnd()) this.state = states.untilEnd;
        else this.endMessage();
      }
      /** Whether it is a response that never has a body, whatever its headers say. */
      isBodyless() {
        const { status } = this;
        return (status >= 100 && status < 200) || status === 204 || status === 304;
      }
      /** Whether only the end of the connection ends the message. */
      needsEnd() {
        if (this.isRequest || !this.hasBody || this.isBodyless()) return false;
        return !this.isChunked && (this.hasTransferEncoding || this.contentLength === void 0);
      }
      shouldKeepAlive() {
        const isPersistent = this.major > 0 && this.minor > 0;
        return (isPersistent ? !this.connection.close : this.connection["keep-alive"]) && !this.needsEnd();
      }
      startChunkSize() {
        this.remaining = void 0;
        this.state = states.chunkSize;
      }
      endChunkLine(byte, part, offset = 0) {
        if (byte === LF && !this.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
          this.fail("CR_EXPECTED", `Missing expected CR after chunk ${part}`, offset);
        this.state = states.chunkFeed;
        return byte === LF ? AGAIN : void 0;
      }
      startChunk() {
        this.state = this.remaining === 0 ? states.field : states.body;
        this.isTrailer = this.remaining === 0;
      }
      endMessage() {
        const isKept = this.shouldKeepAlive() || this.allows(LENIENT.KEEP_ALIVE);
        const hasSwitched = this.status === 101 && !this.upgrade;
        this.state = hasSwitched ? states.switched : isKept ? states.begin : states.closed;
        if (this.upgrade || this.status === 101) this.stop();
        this.sink.onMessageComplete();
      }
    };
    module.exports = { MessageParser };
  },
});

// node-lib:bindings/timers
var require_timers = __commonJS({
  "node-lib:bindings/timers"() {
    init_buffer();
  },
});

// node-lib:bindings/http_parser
var require_http_parser = __commonJS({
  "node-lib:bindings/http_parser"(exports, module) {
    "use strict";
    init_buffer();
    var { LENIENT, ParseFailure } = require_grammar();
    var { MessageParser } = require_messages();
    var METHODS =
      "DELETE GET HEAD POST PUT CONNECT OPTIONS TRACE COPY LOCK MKCOL MOVE PROPFIND PROPPATCH SEARCH UNLOCK BIND REBIND UNBIND ACL REPORT MKACTIVITY CHECKOUT MERGE M-SEARCH NOTIFY SUBSCRIBE UNSUBSCRIBE PATCH PURGE MKCALENDAR LINK UNLINK SOURCE";
    var RTSP_METHODS =
      "PRI DESCRIBE ANNOUNCE SETUP PLAY PAUSE TEARDOWN GET_PARAMETER SET_PARAMETER REDIRECT RECORD FLUSH QUERY";
    var methods = [...METHODS.split(" "), "QUERY"];
    var allMethods = [...METHODS.split(" "), ...RTSP_METHODS.split(" ")];
    var [REQUEST, RESPONSE] = [1, 2];
    var [ON_BEGIN, ON_HEADERS, ON_HEADERS_COMPLETE, ON_BODY, ON_COMPLETE, ON_EXECUTE, ON_TIMEOUT] = [
      0, 1, 2, 3, 4, 5, 6,
    ];
    var MOST_HEADERS = 32;
    var USUAL_HEADER_SIZE = 16 * 1024;
    var now = () => require_timers().getLibuvNow();
    var ConnectionsList = class {
      #all = /* @__PURE__ */ new Set();
      add(parser) {
        this.#all.add(parser);
      }
      remove(parser) {
        this.#all.delete(parser);
      }
      all() {
        return [...this.#all];
      }
      idle() {
        return this.all().filter((parser) => parser.startedAt === void 0);
      }
      active() {
        return this.all().filter((parser) => parser.startedAt !== void 0 && !parser.isExpired);
      }
      /** Those whose message takes longer than that many milliseconds, each only once. */
      expired(headersTimeout, requestTimeout) {
        const isLate = (parser, limit) => limit > 0 && parser.duration() > limit;
        const late = this.active().filter(
          (parser) => (!parser.headersCompleted() && isLate(parser, headersTimeout)) || isLate(parser, requestTimeout),
        );
        for (const parser of late) parser.isExpired = true;
        return late;
      }
    };
    var HTTPParser = class {
      #parser = new MessageParser(this.#sink(), allMethods);
      #headers = [];
      #url = "";
      #fieldCount = 0;
      #mostFields = 0;
      #hasFlushed = false;
      #hasHeaders = false;
      #isExecuting = false;
      #willPause = false;
      #connections;
      /** When the message on its way began, for `ConnectionsList`. */
      startedAt;
      isExpired = false;
      #sink() {
        return {
          onMessageBegin: () => {
            this.#headers = [];
            this.#url = "";
            this.#fieldCount = 0;
            this.#hasFlushed = false;
            this.#hasHeaders = false;
            this.startedAt = now();
            this.isExpired = false;
            this[ON_BEGIN]?.();
          },
          onHeader: (name, value) => {
            if (this.#fieldCount === 0) this.#mostFields = this.maxHeaderPairs;
            this.#fieldCount += 2;
            if (typeof this.#mostFields === "number" && this.#mostFields > 0 && this.#fieldCount > this.#mostFields)
              this.#parser.failForSize();
            if (this.#headers.length === 2 * (MOST_HEADERS - 1)) this.#flush();
            this.#headers.push(name, value);
          },
          onHeadersComplete: () => this.#endHeaders(),
          onBody: (start, end) => {
            const { bytes } = this.#parser;
            this[ON_BODY]?.(bytes.subarray(start, end));
          },
          onMessageComplete: () => {
            this.startedAt = void 0;
            if (this.#headers.length > 0) this.#flush();
            this[ON_COMPLETE]?.();
          },
        };
      }
      #flush() {
        if (!this.#hasHeaders && !this.#hasFlushed) this.#url = this.#parser.url;
        this[ON_HEADERS]?.(this.#headers, this.#url);
        this.#headers = [];
        this.#url = "";
        this.#hasFlushed = true;
      }
      #endHeaders() {
        const parser = this.#parser;
        const isRequest = parser.isRequest;
        let headers;
        let url;
        if (this.#hasFlushed) this.#flush();
        else {
          headers = this.#headers;
          this.#url = parser.url;
          if (isRequest) url = this.#url;
        }
        this.#headers = [];
        this.#fieldCount = 0;
        this.#hasHeaders = true;
        return this[ON_HEADERS_COMPLETE]?.(
          parser.major,
          parser.minor,
          headers,
          isRequest ? allMethods.indexOf(parser.method) : void 0,
          url,
          isRequest ? void 0 : parser.status,
          isRequest ? void 0 : parser.statusMessage,
          parser.upgrade,
          parser.shouldKeepAlive(),
        );
      }
      initialize(type, resource, largestHeaders, leniency = 0, connections = void 0) {
        this.#parser.start(type === REQUEST, leniency, largestHeaders || USUAL_HEADER_SIZE);
        this.#willPause = false;
        this.#hasHeaders = false;
        this.#connections = connections;
        this.startedAt = connections && now();
        this.isExpired = false;
        connections?.add(this);
      }
      /** What `work` answers, or the error that Node's functions expect for a message that is wrong. */
      #attempt(work) {
        this.#isExecuting = true;
        try {
          return work();
        } catch (reason) {
          if (!(reason instanceof ParseFailure)) throw reason;
          const { code, at } = reason;
          if (this.#parser.upgrade) return at;
          const error = new Error("Parse Error");
          return Object.assign(error, { bytesParsed: at, code, reason: reason.reason });
        } finally {
          this.#isExecuting = false;
          if (this.#willPause) this.#parser.isPaused = true;
          this.#willPause = false;
        }
      }
      execute(buffer) {
        if (this.#isExecuting) {
          this.#parser.readNext(buffer);
          return buffer.length;
        }
        return this.#attempt(() => this.#parser.execute(buffer));
      }
      finish() {
        return this.#attempt(() => this.#parser.finish());
      }
      /** Of what it reads now. */
      getCurrentBuffer() {
        return this.#isExecuting ? this.#parser.bytes : void 0;
      }
      pause() {
        if (this.#isExecuting) this.#willPause = true;
        else this.#parser.isPaused = true;
      }
      resume() {
        this.#willPause = false;
        this.#parser.isPaused = false;
      }
      duration() {
        return this.startedAt === void 0 ? 0 : now() - this.startedAt;
      }
      headersCompleted() {
        return this.#hasHeaders;
      }
      remove() {
        this.#connections?.remove(this);
      }
      close() {
        this.remove();
        this.free();
      }
      free() {
        this.#parser.stop();
      }
    };
    var leniencies = {
      kLenientNone: 0,
      kLenientHeaders: LENIENT.HEADERS,
      kLenientChunkedLength: LENIENT.CHUNKED_LENGTH,
      kLenientKeepAlive: LENIENT.KEEP_ALIVE,
      kLenientTransferEncoding: LENIENT.TRANSFER_ENCODING,
      kLenientVersion: LENIENT.VERSION,
      kLenientDataAfterClose: LENIENT.DATA_AFTER_CLOSE,
      kLenientOptionalLFAfterCR: LENIENT.OPTIONAL_LF_AFTER_CR,
      kLenientOptionalCRLFAfterChunk: LENIENT.OPTIONAL_CRLF_AFTER_CHUNK,
      kLenientOptionalCRBeforeLF: LENIENT.OPTIONAL_CR_BEFORE_LF,
      kLenientSpacesAfterChunkSize: LENIENT.SPACES_AFTER_CHUNK_SIZE,
      kLenientHeaderValueRelaxed: LENIENT.HEADER_VALUE_RELAXED,
    };
    var kLenientAll = LENIENT.HEADER_VALUE_RELAXED - 1;
    Object.assign(HTTPParser, {
      REQUEST,
      RESPONSE,
      kOnMessageBegin: ON_BEGIN,
      kOnHeaders: ON_HEADERS,
      kOnHeadersComplete: ON_HEADERS_COMPLETE,
      kOnBody: ON_BODY,
      kOnMessageComplete: ON_COMPLETE,
      kOnExecute: ON_EXECUTE,
      kOnTimeout: ON_TIMEOUT,
      ...leniencies,
      kLenientAll,
    });
    module.exports = { HTTPParser, ConnectionsList, methods, allMethods };
  },
});

// node-lib:lean/http/strict
var require_strict = __commonJS({
  "node-lib:lean/http/strict"(exports, module) {
    "use strict";
    init_buffer();
    var { MessageParser } = require_messages();
    var { allMethods } = require_http_parser();
    var { Buffer: Buffer3 } = (init_buffer(), __toCommonJS(buffer_exports));
    var { Head } = require_head();
    var LARGEST_HEADERS = 16384;
    var MOST_FIELDS = 2e3;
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
            if (method !== "CONNECT") parser.upgrade = false;
            const head = new Head(method, url, rawHeaders, major, minor);
            rawHeaders = [];
            head.keepsAlive = parser.shouldKeepAlive();
            head.length = -1;
            head.expects = expects;
            onHead(head);
            return 0;
          },
          onBody: (start, end) => onBody(parser.bytes.toString("latin1", start, end)),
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
    StrictReader.prototype.read = function (bytes) {
      return this.parser.execute(Buffer3.from(bytes, "latin1"));
    };
    StrictReader.prototype.finish = function () {
      this.parser.finish();
    };
    module.exports = { StrictReader };
  },
});

// node-lib:lean/http/connection
var require_connection = __commonJS({
  "node-lib:lean/http/connection"(exports, module) {
    "use strict";
    init_buffer();
    var { Emitter, emitError } = require_events();
    var { readHead } = require_head();
    var { later } = require_jobs();
    var { IncomingMessage, abort, addToBody, completeBody, dump } = require_request();
    var { ServerResponse, abandon } = require_response();
    var { StrictReader } = require_strict();
    var ROOM = 65536;
    var refusal = (status) => "HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n";
    var REFUSALS = {
      HPE_HEADER_OVERFLOW: refusal("431 Request Header Fields Too Large"),
      HPE_CHUNK_EXTENSIONS_OVERFLOW: refusal("413 Payload Too Large"),
      ERR_HTTP_REQUEST_TIMEOUT: refusal("408 Request Timeout"),
    };
    var BAD_REQUEST = refusal("400 Bad Request");
    function Connection(server, remoteAddress, remotePort) {
      Emitter.call(this);
      this.server = server;
      this.remoteAddress = remoteAddress;
      this.remotePort = remotePort;
      this.remoteFamily = remoteAddress.includes(":") ? "IPv6" : "IPv4";
      this.destroyed = false;
      this.input = "";
      this.output = "";
      this.request = void 0;
      this.response = void 0;
      this.missing = 0;
      this.strict = void 0;
      this.isLast = false;
      this.hasEnded = false;
      this.isHostReady = true;
      this.waitsSince = Date.now();
      this.index = 0;
    }
    Connection.prototype = Object.create(Emitter.prototype);
    Connection.prototype.constructor = Connection;
    Connection.prototype.receive = function (bytes) {
      if (this.destroyed || this.hasEnded) return;
      this.input = this.input === "" ? bytes : this.input + bytes;
      advance(this);
    };
    Connection.prototype.receiveEnd = function () {
      if (this.destroyed || this.hasEnded) return;
      this.hasEnded = true;
      if (this.strict !== void 0 || this.missing > 0) refuse(this, "HPE_INVALID_EOF_STATE");
      else {
        if (this.request !== void 0) abort(this.request);
        this.destroy();
      }
    };
    Connection.prototype.take = function () {
      const output = this.output;
      this.output = "";
      const response = this.response;
      if (this.isHostReady && response !== void 0 && response.needsDrain) {
        response.needsDrain = false;
        later(() => response.emit("drain"));
      }
      return output;
    };
    Connection.prototype.send = function (bytes) {
      if (this.destroyed) return;
      this.output = this.output === "" ? bytes : this.output + bytes;
    };
    Connection.prototype.hasRoom = function () {
      return this.isHostReady && this.output.length < ROOM;
    };
    Connection.prototype.keepAliveLines = function () {
      return this.server.keepAliveLines();
    };
    Connection.prototype.endAnswer = function () {
      dump(this.request);
      this.response = void 0;
      this.waitsSince = Date.now();
      if (this.isLast) this.destroy();
      else if (this.input !== "") later(() => advance(this));
    };
    Connection.prototype.destroy = function (error) {
      if (this.destroyed) return this;
      this.destroyed = true;
      if (this.request !== void 0 && !this.request.complete) abort(this.request);
      if (this.response !== void 0) abandon(this.response);
      this.server.remove(this);
      if (this.entries !== void 0)
        later(() => {
          if (error) emitError(this, error);
          this.emit("close", error !== void 0);
        });
      return this;
    };
    Connection.prototype.destroySoon = Connection.prototype.destroy;
    Connection.prototype.setTimeout = function () {
      return this;
    };
    Connection.prototype.setNoDelay = Connection.prototype.setTimeout;
    Connection.prototype.setKeepAlive = Connection.prototype.setTimeout;
    function advance(connection2) {
      while (!connection2.destroyed && connection2.input !== "")
        if (connection2.strict !== void 0) readStrictly(connection2);
        else if (connection2.missing > 0) readBody(connection2);
        else if (connection2.response !== void 0 || !readNext(connection2)) return;
    }
    function readNext(connection2) {
      let start = 0;
      const input = connection2.input;
      while (start < input.length && (input.charCodeAt(start) === 13 || input.charCodeAt(start) === 10)) start++;
      if (start > 0) connection2.input = input.slice(start);
      if (connection2.input === "") return false;
      const head = readHead(connection2.input);
      if (head === void 0) {
        connection2.strict = new StrictReader(
          (found) => begin(connection2, found),
          (bytes) => addToBody(connection2.request, bytes),
          () => {
            connection2.strict = void 0;
            completeBody(connection2.request);
          },
        );
        return true;
      }
      connection2.input = connection2.input.slice(head.end);
      connection2.missing = head.length;
      begin(connection2, head);
      return true;
    }
    function readBody(connection2) {
      const input = connection2.input;
      const missing = connection2.missing;
      const request = connection2.request;
      const part = input.length <= missing ? input : input.slice(0, missing);
      connection2.input = input.slice(part.length);
      connection2.missing = missing - part.length;
      addToBody(request, part);
      if (connection2.missing === 0) completeBody(request);
    }
    function readStrictly(connection2) {
      const input = connection2.input;
      connection2.input = "";
      try {
        const taken = connection2.strict.read(input);
        connection2.input = input.slice(taken);
      } catch (reason) {
        if (reason.code === void 0) throw reason;
        refuse(connection2, reason.code);
      }
    }
    function refuse(connection2, code) {
      const response = connection2.response;
      if (response === void 0 || !response.isHeadSent) connection2.send(REFUSALS[code] ?? BAD_REQUEST);
      connection2.destroy();
    }
    function begin(connection2, head) {
      const server = connection2.server;
      const request = new IncomingMessage(connection2, head);
      const response = new ServerResponse(request, connection2, head.keepsAlive);
      connection2.request = request;
      connection2.response = response;
      if (head.method === "CONNECT") connection2.destroy();
      else if (head.length < 0 && !isAcceptable(request, head.expects, response)) return;
      else server.emitTwo("request", request, response);
      if (head.length === 0) completeBody(request);
    }
    function isAcceptable(request, expects, response) {
      if (request.httpVersion !== "1.1") return true;
      if (request.headers.host === void 0) {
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
    function checkTime(connection2, now) {
      const server = connection2.server;
      const request = connection2.request;
      const response = connection2.response;
      const waited = now - connection2.waitsSince;
      const isReading = connection2.strict !== void 0 || connection2.missing > 0;
      if (isReading) {
        const limit = request === void 0 || request.complete ? server.headersTimeout : server.requestTimeout;
        if (limit > 0 && waited > limit) refuse(connection2, "ERR_HTTP_REQUEST_TIMEOUT");
      } else if (response === void 0 && server.keepAliveTimeout > 0) {
        if (waited > server.keepAliveTimeout + server.keepAliveTimeoutBuffer) connection2.destroy();
      }
    }
    module.exports = { Connection, checkTime };
  },
});

// node-lib:lean/http
var require_http = __commonJS({
  "node-lib:lean/http"(exports, module) {
    "use strict";
    init_buffer();
    var { coded } = require_errors();
    var { Connection, checkTime } = require_connection();
    var { ServerEmitter } = require_events();
    var { later } = require_jobs();
    var { IncomingMessage } = require_request();
    var { ServerResponse } = require_response();
    var { STATUS_CODES } = require_status_codes();
    var TIME_BETWEEN_CHECKS = 1e3;
    var listening2 = [];
    function Server(options) {
      ServerEmitter.call(this);
      this.listening = false;
      this.port = 0;
      this.host = "::";
      this.requestTimeout = options.requestTimeout ?? 3e5;
      this.headersTimeout = options.headersTimeout ?? Math.min(6e4, this.requestTimeout);
      this.keepAliveTimeout = options.keepAliveTimeout ?? 5e3;
      this.keepAliveTimeoutBuffer = options.keepAliveTimeoutBuffer ?? 1e3;
      this.timeout = 0;
      this.connections = [];
      this.clock = void 0;
      this.keepAliveText = "";
      this.keepAliveTextFor = -1;
    }
    Server.prototype = Object.create(ServerEmitter.prototype);
    Server.prototype.constructor = Server;
    Server.prototype.listen = function (port, ...rest) {
      if (this.listening)
        throw coded(
          Error,
          "ERR_SERVER_ALREADY_LISTEN",
          "Listen method has been called more than once without closing.",
        );
      const options = typeof port === "object" && port !== null ? port : { port, host: rest[0] };
      this.port = Number(options.port) || 0;
      if (typeof options.host === "string") this.host = options.host;
      const callback = rest.find((value) => typeof value === "function") ?? port;
      if (typeof callback === "function") this.once("listening", callback);
      this.listening = true;
      listening2.push(this);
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
          callback(wasListening ? void 0 : coded(Error, "ERR_SERVER_NOT_RUNNING", "Server is not running.")),
        );
      this.listening = false;
      const index = listening2.indexOf(this);
      if (index >= 0) listening2.splice(index, 1);
      this.closeIdleConnections();
      if (this.connections.length === 0) later(() => this.emit("close"));
      return this;
    };
    Server.prototype.closeIdleConnections = function () {
      for (const connection2 of [...this.connections]) if (connection2.response === void 0) connection2.destroy();
    };
    Server.prototype.closeAllConnections = function () {
      for (const connection2 of [...this.connections]) connection2.destroy();
    };
    Server.prototype.setTimeout = function (milliseconds) {
      this.timeout = milliseconds;
      return this;
    };
    Server.prototype.accept = function (address, port) {
      const connection2 = new Connection(this, address, port);
      connection2.index = this.connections.length;
      this.connections.push(connection2);
      this.clock ??= setInterval(() => this.checkTimes(), TIME_BETWEEN_CHECKS);
      return connection2;
    };
    Server.prototype.checkTimes = function () {
      const now = Date.now();
      for (let index = this.connections.length - 1; index >= 0; index--) checkTime(this.connections[index], now);
    };
    Server.prototype.remove = function (connection2) {
      const last = this.connections.pop();
      if (last !== connection2) {
        last.index = connection2.index;
        this.connections[last.index] = last;
      }
      if (this.connections.length > 0) return;
      clearInterval(this.clock);
      this.clock = void 0;
      if (!this.listening) later(() => this.emit("close"));
    };
    Server.prototype.keepAliveLines = function () {
      if (this.keepAliveTextFor !== this.keepAliveTimeout) {
        this.keepAliveTextFor = this.keepAliveTimeout;
        const seconds = Math.floor(this.keepAliveTimeout / 1e3);
        const limit =
          this.keepAliveTimeout > 0
            ? `Keep-Alive: timeout=${seconds}\r
`
            : "";
        this.keepAliveText = `Connection: keep-alive\r
${limit}`;
      }
      return this.keepAliveText;
    };
    function createServer(options, listener) {
      const server = new Server(typeof options === "object" && options !== null ? options : {});
      const onRequest = typeof options === "function" ? options : listener;
      if (onRequest !== void 0) server.on("request", onRequest);
      return server;
    }
    module.exports = {
      IncomingMessage,
      METHODS: require_http_parser().methods.toSorted(),
      STATUS_CODES,
      Server,
      ServerResponse,
      createServer,
      listening: listening2,
      maxHeaderSize: 16384,
    };
  },
});

// examples/http-server/server.cjs
var require_server = __commonJS({
  "examples/http-server/server.cjs"(exports, module) {
    "use strict";
    init_buffer();
    var http = require_http();
    var products = /* @__PURE__ */ new Map([
      [1, { id: 1, name: "Trail shoes", cents: 8900 }],
      [2, { id: 2, name: "Rain jacket", cents: 12900 }],
    ]);
    function sendJson(response, status, value) {
      const body = JSON.stringify(value);
      response.writeHead(status, { "content-type": "application/json", "content-length": Buffer2.byteLength(body) });
      response.end(body);
    }
    function readBody(request, limit, done) {
      const chunks = [];
      let size = 0;
      request.on("data", (chunk) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
      });
      request.on("end", () =>
        size > limit ? done(new Error("too large")) : done(null, Buffer2.concat(chunks).toString()),
      );
    }
    function addProduct(request, response) {
      readBody(request, 1e4, (error, body) => {
        if (error) return sendJson(response, 413, { error: error.message });
        let product;
        try {
          product = JSON.parse(body);
        } catch {
          return sendJson(response, 400, { error: "the body is no JSON" });
        }
        const added = { id: products.size + 1, name: String(product.name), cents: Number(product.cents) };
        products.set(added.id, added);
        sendJson(response, 201, added);
      });
    }
    function streamEvents(response) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      let count = 0;
      const timer = setInterval(() => {
        response.write(`data: event ${++count}

`);
        if (count < 3) return;
        clearInterval(timer);
        response.end();
      }, 20);
    }
    var server = http.createServer((request, response) => {
      const { method, url } = request;
      if (method === "GET" && url === "/") {
        response.setHeader("content-type", "text/plain; charset=utf-8");
        response.end("Hello from node:http \u2713\n");
      } else if (method === "GET" && url === "/products") sendJson(response, 200, [...products.values()]);
      else if (method === "POST" && url === "/products") addProduct(request, response);
      else if (method === "GET" && url === "/events") streamEvents(response);
      else sendJson(response, 404, { error: `nothing at ${url}` });
    });
    server.listen(Number("8080") || 8080, () => console.log(`listening on port ${server.address().port}`));
    module.exports = server;
  },
});

// <stdin>
init_buffer();

// scripts/edge-demo/server.js
init_buffer();
var import_server = __toESM(require_server(), 1);
var import_http = __toESM(require_http(), 1);
var import_bytes2 = __toESM(require_bytes(), 1);
var import_jobs = __toESM(require_jobs(), 1);
var connection;
var take = () => Buffer2.from(connection.take(), "latin1").toString().replaceAll("\r\n", "\n");
function answer(text) {
  (0, import_jobs.enter)(() => {
    connection?.destroy();
    connection = import_http.listening[0].accept("127.0.0.1", 1);
    const [head, ...body] = text.split("\n\n");
    connection.receive(`${head.trimEnd().replaceAll("\n", "\r\n")}\r
\r
${(0, import_bytes2.utf8)(body.join("\n\n"))}`);
  });
  return take();
}
export { answer, take };
