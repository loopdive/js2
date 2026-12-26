// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7609 A1 (review r1) — the global object passed as data to a kernel routine: a property descriptor
// (ToPropertyDescriptor), a descriptor map's entry, a prototype a read walks into. The object holds the Script's vars,
// so these agree with node. A key the kernel cannot resolve (a function declaration's) still ends at the abort of its
// own-property find; (#9603) the whole key list is the object's key table; an ordinary object is the twin that answers.
import { runInNewContext } from "node:vm";
import { afterEach, describe, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const LIVE_FUNCTIONS = "var lf = function(){ return 1; }; lf();";
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#7609 A1 — the global object passed to the realm kernel as data", () => {
  it(
    "twin: ordinary descriptor objects define their property",
    () =>
      agrees(
        `${LIVE_FUNCTIONS} var d = {value: 5}; var o = {}; Object.defineProperty(o, 'k', d); var q = {};` +
          " Object.defineProperties(q, {k: d}); var r = Object.create({}, {k: d}); var out = String(o.k) + String(q.k) + String(r.k);",
      ),
    SLOW,
  );

  // Two programs: (#7671) one that calls Object.create aborts at the conversion `o + 1`.
  it.each([
    [
      "instanceof, isPrototypeOf, a valueOf's result",
      "function F(){} var p = {}; var g = this; var o = {}; o.valueOf = function(){ return g; };" +
        " var out = String(this instanceof F) + String(p.isPrototypeOf(this)) + (o + 1);",
    ],
    [
      "a getter slot, a prototype link",
      "function F(){} var out = '';" +
        " try { Object.defineProperty({}, 'k', {get: this}); } catch (e) { out = out + (e instanceof TypeError ? 'T' : 'n'); }" +
        " F.prototype = this; var n = new F(); out = out + typeof n; var c = Object.create(this); out = out + typeof c;",
    ],
  ])(
    "agrees where the answer reads none of its properties: %s",
    (_label, body) => agrees(`${LIVE_FUNCTIONS} ${body}`),
    SLOW,
  );

  // (#7915, #8143) The object holds the Script's vars, so a kernel routine reads the fields node reads.
  it.each([
    ["a descriptor", "var value = 5; var o = {}; Object.defineProperty(o, 'k', this); var out = shape(o);"],
    [
      "a descriptor map's entry",
      "var value = 5; var o = {}; Object.defineProperties(o, {k: this}); var out = shape(o);",
    ],
    ["Object.create's descriptor", "var value = 5; var o = Object.create({}, {k: this}); var out = shape(o);"],
    [
      "the prototype of a constructed object",
      "function F(){} F.prototype = this; var w = 3; var n = new F();" +
        " var out = String(n.x) + String(n.w) + String(n.hasOwnProperty('w'));",
    ],
  ])(
    "agrees where it is %s",
    (_label, body) =>
      agrees(
        `${LIVE_FUNCTIONS} function shape(o){ var d = Object.getOwnPropertyDescriptor(o, 'k');` +
          ` return [d.value, d.writable, d.enumerable, d.configurable, typeof d.get].join(); } ${body}`,
      ),
    SLOW,
  );

  it.each([
    [
      "a descriptor with a script `get`",
      "function get(){ return 7; } var o = {}; Object.defineProperty(o, 'k', this);",
    ],
  ])(
    "ends %s at the run-time abort",
    (_label, source) =>
      abortsAtRunTime(`${LIVE_FUNCTIONS} ${source}`, runnerOptions(), undefined, (body) => runInNewContext(body, {})),
    SLOW,
  );

  // (#9603) Its enumerable keys are read from its key table, each value a descriptor (`out` is one when it is read).
  // Node answers in a process of its own: the worker's V8 flags add an enumerable `gc` to every realm.
  it(
    "agrees where it is a descriptor map: Object.defineProperties(o, this)",
    () =>
      agreesWithNode(
        `${LIVE_FUNCTIONS} var o = {}; var out = {}; Object.defineProperties(o, this);` +
          " out = Object.getOwnPropertyNames(o).sort().join();",
        true,
        runnerOptions(),
        scriptRealmOut,
      ),
    SLOW,
  );
});
