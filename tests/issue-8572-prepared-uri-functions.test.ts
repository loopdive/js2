// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8572) `encodeURI`, `encodeURIComponent`, `decodeURI` and `decodeURIComponent` on the Prepared path: direct calls,
// the functions as values, and their URIError. The bodies are the ones the legacy
// standalone natives share (`tests/issue-2500-uri-encoding.test.ts`).
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** The runner's options: a script goal, and no diagnostics for an argument the lib does not admit. */
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());
/** For a program that changes a global: Node runs it in a realm of its own. */
const agreesInOwnRealm = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

const ADD = `var out = "";
function add(v) { out = out + v + ","; }
function attempt(f, v) {
  try { return f(v); } catch (e) { return (e instanceof URIError) + e.name + (e.constructor === URIError); }
}`;

describe("#8572 the URI functions on the Prepared path", () => {
  it("Encode: both unescaped sets, every UTF-8 length and the unpaired surrogates agree with node", async () => {
    await agrees(`${ADD}
function uri(v) { return encodeURI(v); }
function component(v) { return encodeURIComponent(v); }
var texts = ["azAZ09-_.!~*'()", ";/?:@&=+$,#", " \\"%<>[]^\`{|}\\\\", "\\x00\\x1f\\x7f", "\\x80\\u00e9\\u07ff",
  "\\u0800\\u20ac\\ud7ff\\ue000\\uffff", "\\ud800\\udc00\\ud834\\udf06\\udbff\\udfff", "",
  "\\ud800", "a\\udc00", "\\ud800\\ud800", "\\ud800a", "\\udbff"];
for (var i = 0; i < texts.length; i++) { add(attempt(uri, texts[i])); add(attempt(component, texts[i])); }`);
  }, 240_000);

  it("Decode: the octet sequences, the preserved set and every malformed form agree with node", async () => {
    await agrees(`${ADD}
function uri(v) { return decodeURI(v); }
function component(v) { return decodeURIComponent(v); }
var texts = ["%41%7a%7E", "%3B%2f%3F%3a%40%26%3D%2b%24%2C%23", "%25%20%00", "%C2%80%c3%A9%DF%BF",
  "%E0%A0%80%E2%82%AC%ED%9F%BF%EE%80%80%EF%BF%BF", "%F0%90%80%80%F0%9D%8C%86%F4%8F%BF%BF", "plain \\u20ac", "",
  "%", "%4", "%4G", "%G4", "%%41", "%80", "%BF", "%C0%80", "%C1%BF", "%C2", "%C2%", "%C2%8", "%C2%41", "%C2x80",
  "%E0%9F%BF", "%ED%A0%80", "%ED%BF%BF", "%E2%82", "%F0%8F%BF%BF", "%F4%90%80%80", "%F5%80%80%80", "%F8%80%80%80%80",
  "%FF", "%:1", "%1:"];
for (var i = 0; i < texts.length; i++) { add(attempt(uri, texts[i])); add(attempt(component, texts[i])); }`);
  }, 240_000);

  it("ToString of the first argument, after every argument, agrees with node", async () => {
    await agrees(`${ADD}
var log = "";
function arg(v, tag) { log = log + tag; return v; }
var spaced = { toString: function () { log = log + "s"; return "a b"; } };
var thrower = { toString: function () { throw "thrown"; } };
add(encodeURI()); add(decodeURIComponent()); add(encodeURIComponent(null)); add(decodeURI(-0)); add(encodeURI(1.5));
add(encodeURIComponent([1, "x y"])); add(encodeURI(arg(spaced, "1"), arg(0, "2"))); add(log);
try { decodeURI(thrower); } catch (e) { add(e); }`);
  }, 240_000);

  it("the functions as values: identity, own properties, call, apply, callbacks and `new` agree with node", async () => {
    await agrees(`${ADD}
var functions = [encodeURI, encodeURIComponent, decodeURI, decodeURIComponent];
var texts = ["a b/\\u20ac", "a b/\\u20ac", "%41%2F%e2%82%ac", "%41%2F%e2%82%ac"];
for (var i = 0; i < 4; i++) {
  var f = functions[i];
  add(typeof f); add(f.name); add(f.length); add(f.hasOwnProperty("prototype")); add(f(texts[i])); add(f());
  add(f.call(null, texts[i])); add(f.apply(undefined, [texts[i], 1])); add(attempt(f, i < 2 ? "\\udc00" : "%"));
}
add(encodeURI === encodeURIComponent); add(functions[2] === decodeURI); add(["x y", "z"].map(encodeURI).join("|"));
try { new encodeURI("a"); } catch (e) { add(e instanceof TypeError); }
add(delete encodeURI.length); add(encodeURI.length); add(encodeURI("a b"));`);
  }, 240_000);

  const mine = 'function (x) { return "mine"; }';
  it.each([
    ["a write", `var g = globalThis; g.encodeURIComponent = ${mine}; var out = encodeURIComponent("a b");`],
    ["a write through `this`", `var root = this; root.encodeURI = ${mine}; var out = encodeURI("a b");`],
    [
      "a write beside a read as a value",
      `var f = encodeURI, g = globalThis; g.encodeURI = ${mine}; var out = f("a b") + encodeURI("a b");`,
    ],
    ["a delete", `var g = globalThis; delete g.decodeURI; var out = typeof decodeURI;`],
    [
      "a define",
      `var g = globalThis; Object.defineProperty(g, "encodeURI", { value: ${mine} }); var out = encodeURI("a b");`,
    ],
    [
      "a define of a getter",
      `var g = globalThis; Object.defineProperty(g, "encodeURI", { get: ${mine} }); var out = encodeURI;`,
    ],
  ])("%s of the global object's property is what the name reads", (_route, body) => agreesInOwnRealm(body), 240_000);

  // A write that the compiler does not see: the bare name reads the intrinsic, so the program must not go on (#8679).
  it.each([
    ["a write in a function", `function patch(o) { o.decodeURI = ${mine}; } patch(globalThis); decodeURI("%41");`],
    ["a write under a computed key", `var g = globalThis, k = ["encodeURI"][0]; g[k] = ${mine}; encodeURI("a b");`],
  ])(
    "%s of the global object's property is the named abort, not a wrong answer",
    async (_route, source) => {
      const node = (body: string) => runInNewContext(body, {});
      const frame = await abortsAtRunTime(source, runnerOptions(), undefined, node);
      expect(frame).toContain("unmodelled:%GlobalObject%");
    },
    240_000,
  );

  // (#8897) A name spelled beside the global object, or (#9132) as a member of a name for it, is read from there.
  it.each([
    ["a write", `var g = globalThis; g.encodeURIComponent = ${mine}; add(encodeURIComponent("a b"));`],
    ["a write through `this`", `var root = this; root.encodeURI = ${mine}; add(encodeURI("a b"));`],
    [
      "a write beside a read as a value",
      `var f = encodeURI, g = globalThis; g.encodeURI = ${mine}; add(f("a b")); add(encodeURI("a b"));`,
    ],
    ["a delete", `var g = globalThis; delete g.decodeURI; add(typeof decodeURI);`],
    [
      "a define",
      `var g = globalThis; Object.defineProperty(g, "encodeURI", { value: ${mine} }); add(encodeURI("a b"));`,
    ],
    ["a define of a getter", `var g = this; Object.defineProperty(g, "encodeURI", { get: ${mine} }); add(encodeURI);`],
  ])(
    "%s of the global object's property is what the bare name reads",
    async (_route, body) => agreesWithNode(`${ADD}\n${body}`, true, runnerOptions(), scriptRealmOut),
    240_000,
  );

  it("keeps a program's own encodeURI", async () => {
    await agrees(`function own(s) { var encodeURI = function (v) { return "mine:" + v; }; return encodeURI(s); }
function param(decodeURI, s) { return decodeURI(s); }
var out = own("a b") + param(function (v) { return "p:" + v; }, "%41");`);
  }, 240_000);
});
