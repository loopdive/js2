// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "exposes four distinct URI functions and their global descriptors",
  () =>
    agreesWithNode(
      `
var out = "", g = this;
var a = decodeURI, b = decodeURIComponent, c = encodeURI, d = encodeURIComponent;
var desc = Object.getOwnPropertyDescriptor(g, "decodeURI");
out += desc.value === a;
out += desc.writable;
out += desc.enumerable;
out += desc.configurable;
out += a.name + a.length + b.name + b.length + c.name + c.length + d.name + d.length;
out += a !== b && b !== c && c !== d && a !== c && a !== d && b !== d;
out += Object.getPrototypeOf(d) === Function.prototype;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes replacement and deletion of a URI global",
  () =>
    agreesWithNode(
      `
var out = "", g = globalThis, original = g.encodeURIComponent;
g.encodeURIComponent = 17;
out += encodeURIComponent;
out += typeof original;
delete g.encodeURIComponent;
out += typeof encodeURIComponent;
try { out += encodeURIComponent; } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "keeps a local URI function parameter distinct from the global property",
  () =>
    agreesWithNode(
      `
var out = "";
function local(encodeURIComponent) { return encodeURIComponent; }
out += local(42);
out += typeof globalThis.encodeURIComponent;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "exposes distinct legacy global functions with ordinary configurable data properties",
  () =>
    agreesWithNode(
      `
var out = "", g = this, a = escape, b = unescape;
var desc = Object.getOwnPropertyDescriptor(g, "escape");
out += desc.value === a;
out += desc.writable;
out += desc.enumerable;
out += desc.configurable;
out += a.name + a.length + b.name + b.length;
out += a !== b;
out += b === g.unescape;
out += Object.getPrototypeOf(a) === Function.prototype;
g.unescape = 42;
out += unescape;
delete g.unescape;
out += typeof unescape;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
