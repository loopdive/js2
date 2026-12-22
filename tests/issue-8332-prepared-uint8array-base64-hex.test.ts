// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8332 — on the Prepared path a Uint8Array has its ES2026 text forms (§23.3): Uint8Array.fromBase64 and .fromHex, and
// Uint8Array.prototype's setFromBase64, setFromHex, toBase64 and toHex. The expected strings are written out: this
// repository's Node (22) has no such built-in to agree with. Each was compared once with Bun 1.4.4 (JavaScriptCore),
// 2026-12-21, which detaches through `structuredClone`. Bun is not the authority where it differs from §23.3.3:
// `new Uint8Array(3).setFromBase64("ZXhh$$$")` there throws the SyntaxError, where the specification stops at the
// full target with { read: 4, written: 3 } before it reads the "$". No expected string here depends on that case.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
/** `body`'s `out` is `expected`, and a program asserting another `out` throws. */
const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);
const KIND = `function kind(f) { try { f(); return "none"; } catch (e) {
  return e instanceof TypeError ? "T" : e instanceof RangeError ? "R" : e instanceof SyntaxError ? "S" : "?"; } }
`;
/** The Test262 host's DetachArrayBuffer entry on a host without `structuredClone`. */
const DETACH = "function detach(b) { __js2wasm_detach_array_buffer(b); }\n";

it(
  "toHex and toBase64 encode the receiver's bytes, a view's own window, with the alphabet and the padding asked for",
  async () =>
    answers(
      `var hello = new Uint8Array([72, 101, 108, 108, 111]); var high = new Uint8Array([251, 255, 191]);
var view = new Uint8Array(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, 2, 3);
var out = [hello.toHex(), hello.toBase64(), hello.toBase64({ omitPadding: true }), hello.toBase64({ omitPadding: 0 }),
  high.toBase64(), high.toBase64({ alphabet: "base64url" }), high.toBase64({ alphabet: "base64" }),
  new Uint8Array(0).toBase64() + new Uint8Array(0).toHex(), new Uint8Array([1]).toBase64(),
  new Uint8Array([1]).toBase64({ omitPadding: true }), new Uint8Array([0, 255, 16]).toHex(), view.toHex(),
  view.toBase64(), hello.toBase64(undefined)].join();`,
      "48656c6c6f,SGVsbG8=,SGVsbG8,SGVsbG8=,+/+/,-_-_,+/+/,,AQ==,AQ,00ff10,030405,AwQF,SGVsbG8=",
    ),
  SLOW,
);

it(
  "toBase64 validates the receiver, then reads alphabet and omitPadding once each, then tests the bounds",
  async () =>
    answers(
      `${KIND}${DETACH}var log = "";
var options = { get alphabet() { log += "a"; return "base64url"; }, get omitPadding() { log += "o"; return 1; } };
var out = new Uint8Array([251]).toBase64(options) + "|" + log; log = "";
var toBase64 = Uint8Array.prototype.toBase64; var toHex = Uint8Array.prototype.toHex;
out += "|" + kind(function () { toBase64.call(new Int8Array(2), options); }) +
  kind(function () { toBase64.call(new Uint8ClampedArray(2), options); }) + kind(function () { toBase64.call([], options); }) +
  kind(function () { toBase64(options); }) + kind(function () { toHex.call(new Uint16Array(1)); }) +
  kind(function () { toHex.call("ff"); }) + "|" + log;
out += "|" + kind(function () { new Uint8Array(1).toBase64({ alphabet: "other" }); }) +
  kind(function () { new Uint8Array(1).toBase64({ alphabet: Object("base64") }); }) +
  kind(function () { new Uint8Array(1).toBase64(1); }) + kind(function () { new Uint8Array(1).toBase64(null); });
var gone = new Uint8Array(2); detach(gone.buffer);
var detaching = new Uint8Array(2);
out += "|" + kind(function () { gone.toBase64(options); }) + log + kind(function () { gone.toHex(); }) +
  kind(function () { detaching.toBase64({ get alphabet() { detach(detaching.buffer); return "base64"; } }); });`,
      "-w|ao|TTTTTT||TTTT|TaoTT",
    ),
  SLOW,
);

it(
  "fromBase64 decodes both alphabets, skips ASCII whitespace only, and handles a last chunk in its three modes",
  async () =>
    answers(
      `${KIND}var strict = { lastChunkHandling: "strict" }; var stop = { lastChunkHandling: "stop-before-partial" };
var bytes = function (text, options) { return Uint8Array.fromBase64(text, options).join("."); };
var out = [bytes("SGVsbG8="), bytes("x+/y"), bytes("x-_y", { alphabet: "base64url" }), bytes(""), bytes("  "),
  bytes(" Z\\tg\\n=\\f=\\r "), bytes("Zg"), bytes("Zh=="), bytes("ZXhhZg"), bytes("ZXhhZg", stop), bytes("ZXhhZg=", stop),
  bytes("ZXhhZg==", stop), bytes("ZXhhZg==", strict), bytes("ZXhh", strict), bytes("ZXg=", strict),
  bytes("Zg==", { lastChunkHandling: "loose" }), Uint8Array.fromBase64("SGVsbG8=").buffer.byteLength,
  kind(function () { bytes("x+/y", { alphabet: "base64url" }); }) + kind(function () { bytes("x-_y"); }) +
  kind(function () { bytes("Z"); }) + kind(function () { bytes("Zg="); }) + kind(function () { bytes("Zg==="); }) +
  kind(function () { bytes("=Zg="); }) + kind(function () { bytes("Zg==Zg"); }) + kind(function () { bytes("Zm.9v"); }) +
  kind(function () { bytes("Zg\\u00a0=="); }) + kind(function () { bytes("Zg\\u2028=="); }) +
  kind(function () { bytes("ZXhhZg", strict); }) + kind(function () { bytes("Zh==", strict); }) +
  kind(function () { bytes("ZXh=", strict); }) + kind(function () { bytes("Z", stop); }) +
  kind(function () { bytes("Zg=x", stop); })].join();`,
      "72.101.108.108.111,199.239.242,199.239.242,,,102,102,102,101.120.97.102,101.120.97,101.120.97," +
        "101.120.97.102,101.120.97.102,101.120.97,101.120,102,5,SSSSSSSSSSSSSnoneS",
    ),
  SLOW,
);

it(
  "fromBase64 and fromHex take a String only, read the options in order without converting them, and ignore `this`",
  async () =>
    answers(
      `${KIND}var log = ""; var calls = 0;
var touchy = { toString: function () { calls++; return "Zg=="; } };
var options = { get alphabet() { log += "a"; return "base64"; }, get lastChunkHandling() { log += "l"; return "strict"; } };
var out = Uint8Array.fromBase64("Zg==", options).join() + "|" + log; log = "";
out += "|" + kind(function () { Uint8Array.fromBase64(touchy, options); }) + kind(function () { Uint8Array.fromBase64(); }) +
  kind(function () { Uint8Array.fromBase64(Object("Zg==")); }) + kind(function () { Uint8Array.fromHex(touchy); }) +
  kind(function () { Uint8Array.fromHex(255); }) + "|" + calls + log;
out += "|" + kind(function () { Uint8Array.fromBase64("Zg==", { alphabet: touchy }); }) +
  kind(function () { Uint8Array.fromBase64("Zg==", { lastChunkHandling: Object("loose") }); }) +
  kind(function () { Uint8Array.fromBase64("Zg==", { lastChunkHandling: "Strict" }); }) +
  kind(function () { Uint8Array.fromBase64("Zg==", "base64"); }) + kind(function () { Uint8Array.fromBase64("Zg==", null); }) +
  kind(function () { Uint8Array.fromBase64("Zg==", function () {}); }) + "|" + calls;
var made = Uint8Array.fromBase64.call(Array, "AQI="); var hex = Uint8Array.fromHex.call(undefined, "deadBEEF");
out += "|" + (made instanceof Uint8Array) + (Object.getPrototypeOf(hex) === Uint8Array.prototype) + made.join() + "|" +
  hex.join() + "|" + Uint8Array.fromHex("").length + kind(function () { Uint8Array.fromHex("abc"); }) +
  kind(function () { Uint8Array.fromHex("ag"); }) + kind(function () { Uint8Array.fromHex("a b0"); }) +
  kind(function () { Uint8Array.fromHex("0x"); });`,
      "102|al|TTTTT|0|TTTTTnone|0|truetrue1,2|222,173,190,239|0SSSS",
    ),
  SLOW,
);

it(
  "setFromBase64 and setFromHex write at most the receiver's length and answer { read, written }",
  async () =>
    answers(
      `var into = function (length, text, options) { var t = new Uint8Array(length); t.fill(255);
  var r = t.setFromBase64(text, options); return r.read + "/" + r.written + ":" + t.join("."); };
var hex = function (length, text) { var t = new Uint8Array(length); t.fill(255);
  var r = t.setFromHex(text); return r.read + "/" + r.written + ":" + t.join("."); };
var result = new Uint8Array(4).setFromBase64("ZXhhZg==");
var view = new Uint8Array(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, 2, 3); var viewed = view.setFromHex("ffeeddcc");
var out = [into(5, "MjYyZg"), into(5, "ZXhhbXBsZQ=="), into(8, "ZXhhbXBsZQ=="), into(4, "ZXhhbXBsZQ=="),
  into(3, "ZXhhbXBsZQ=="), into(2, "ZXhhbXBsZQ=="), into(0, "ZXhh"), into(0, "!"), into(4, "  ZXhh  Zg = = "),
  into(3, "ZXhhZg", { lastChunkHandling: "stop-before-partial" }), into(5, "x-_y", { alphabet: "base64url" }),
  hex(2, "aabbcc"), hex(4, "AAbb"), hex(0, "zz"), hex(1, ""),
  Object.keys(result).join("+") + (Object.getPrototypeOf(result) === Object.prototype) + typeof result.read,
  viewed.read + "/" + viewed.written + ":" + new Uint8Array(view.buffer).join(".")].join();`,
      "6/4:50.54.50.102.255,4/3:101.120.97.255.255,12/7:101.120.97.109.112.108.101.255,4/3:101.120.97.255," +
        "4/3:101.120.97,0/0:255.255,0/0:,0/0:,15/4:101.120.97.102,4/3:101.120.97,4/3:199.239.242.255.255," +
        "4/2:170.187,4/2:170.187.255.255,0/0:,0/0:255,read+writtentruenumber,6/3:1.2.255.238.221.6",
    ),
  SLOW,
);

it(
  "setFromBase64 and setFromHex keep the bytes written before a SyntaxError, and test receiver, String and bounds in order",
  async () =>
    answers(
      `${KIND}${DETACH}var failing = function (method, text, options) { var t = new Uint8Array(5); t.fill(255);
  return kind(function () { t[method](text, options); }) + t.join("."); };
var log = "";
var options = { get alphabet() { log += "a"; return "base64"; }, get lastChunkHandling() { log += "l"; return "loose"; } };
var set = Uint8Array.prototype.setFromBase64; var setHex = Uint8Array.prototype.setFromHex;
var out = [failing("setFromBase64", "MjYyZm.9v"), failing("setFromBase64", "MjYyZg", { lastChunkHandling: "strict" }),
  failing("setFromBase64", "MjYyZg==="), failing("setFromHex", "aabbc"), failing("setFromHex", "aabbgg"),
  failing("setFromHex", "aa bbb"),
  kind(function () { set.call(new Int8Array(4), 1, options); }) + kind(function () { set.call({}, "Zg==", options); }) +
    kind(function () { setHex.call(new Uint8ClampedArray(4), "aa"); }) + kind(function () { new Uint8Array(4).setFromBase64(1, options); }) +
    kind(function () { new Uint8Array(4).setFromHex(Object("aa")); }) + kind(function () { new Uint8Array(4).setFromBase64("Zg==", 1); }) + log].join();
var gone = new Uint8Array(3); detach(gone.buffer); var detaching = new Uint8Array(3);
out += "," + kind(function () { gone.setFromBase64("Zg==", options); }) + log + kind(function () { gone.setFromHex("aa"); }) +
  kind(function () { gone.setFromBase64(1); }) +
  kind(function () { detaching.setFromBase64("Zg==", { get alphabet() { detach(detaching.buffer); return "base64"; } }); });`,
      "S50.54.50.255.255,S50.54.50.255.255,S50.54.50.255.255,S255.255.255.255.255,S170.187.255.255.255," +
        "S170.255.255.255.255,TTTTTT,TalTTT",
    ),
  SLOW,
);

it(
  "the six built-ins are own function properties of Uint8Array and its prototype, and no constructors",
  async () =>
    answers(
      `${KIND}var describe = function (object, name) { var d = Object.getOwnPropertyDescriptor(object, name);
  return name + d.value.length + d.value.name + (d.writable && !d.enumerable && d.configurable); };
var out = [describe(Uint8Array, "fromBase64"), describe(Uint8Array, "fromHex"),
  describe(Uint8Array.prototype, "setFromBase64"), describe(Uint8Array.prototype, "setFromHex"),
  describe(Uint8Array.prototype, "toBase64"), describe(Uint8Array.prototype, "toHex"),
  Object.getOwnPropertyNames(Uint8Array.prototype).sort().join("+"),
  Int8Array.prototype.hasOwnProperty("toHex") + "" + Uint8Array.hasOwnProperty("fromHex"),
  kind(function () { new Uint8Array.fromBase64(""); }) + kind(function () { new Uint8Array.fromHex(""); }) +
    kind(function () { new (new Uint8Array(1).toHex)(); })].join();`,
      "fromBase641fromBase64true,fromHex1fromHextrue,setFromBase641setFromBase64true,setFromHex1setFromHextrue," +
        "toBase640toBase64true,toHex0toHextrue,BYTES_PER_ELEMENT+constructor+setFromBase64+setFromHex+toBase64+toHex," +
        "falsetrue,TTT",
    ),
  SLOW,
);

it(
  "a program that spells none of the six names, or one, still lists every own key of Uint8Array and its prototype",
  async () => {
    await answers(
      `var out = [Object.getOwnPropertyNames(Uint8Array.prototype).sort().join("+"),
  Object.getOwnPropertyNames(Uint8Array).sort().join("+"), Reflect.ownKeys(Uint8Array.prototype).length,
  Reflect.ownKeys(Uint8Array).length, Object.getOwnPropertyNames(Int8Array.prototype).sort().join("+")].join();`,
      "BYTES_PER_ELEMENT+constructor+setFromBase64+setFromHex+toBase64+toHex," +
        "BYTES_PER_ELEMENT+fromBase64+fromHex+length+name+prototype,6,6,BYTES_PER_ELEMENT+constructor",
    );
    await answers(`var out = new Uint8Array([171, 205]).toHex();`, "abcd");
  },
  SLOW,
);

it(
  "Object.freeze and Object.seal walk every own key of Uint8Array and its prototype",
  async () => {
    await answers(
      `var out = [Object.freeze(Uint8Array.prototype) === Uint8Array.prototype, Object.isFrozen(Uint8Array.prototype),
  Object.seal(Uint8Array) === Uint8Array, Object.isSealed(Uint8Array), Object.isExtensible(Uint8Array)].join();`,
      "true,true,true,true,false",
    );
    await answers(
      `var out = ""; [Uint8Array.prototype, {}].forEach(function (o) { out += Object.isFrozen(Object.freeze(o)); });`,
      "truetrue",
    );
  },
  SLOW,
);

it(
  "a Proxy as the options argument answers each Get by its get trap, in order, and forwards where it has none",
  async () =>
    answers(
      `var log = []; var bytes = new Uint8Array([251, 255]);
var url = new Proxy({}, { get: function (target, key) { log.push(key); return key === "alphabet" ? "base64url" : undefined; } });
var out = [bytes.toBase64(url), Uint8Array.fromBase64("-_8=", url).join("."),
  new Uint8Array(2).setFromBase64("-_8=", url).written, bytes.toHex(url), log.join("+"),
  bytes.toBase64(new Proxy({ omitPadding: 1 }, {})), bytes.toBase64(new Proxy(function () {}, {}))].join();`,
      "-_8=,251.255,2,fbff,alphabet+omitPadding+alphabet+lastChunkHandling+alphabet+lastChunkHandling,+/8,+/8=",
    ),
  SLOW,
);
