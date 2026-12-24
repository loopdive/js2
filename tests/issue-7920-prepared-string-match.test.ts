// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7920 — on the Prepared path `String.prototype.match(<RegExp>)` is RegExp.prototype[@@match] for the realm's own
// protocol: for a non-global RegExp, ToString(this) then RegExpBuiltinExec from its `lastIndex`. acorn reads an octal
// escape with `input.substr(pos, 3).match(/^[0-7]+/)[0]`. (#7845 stack) A global RegExp, a non-RegExp argument, a RegExp
// with an own property besides `lastIndex` and named groups follow the full protocol. Each compile takes seconds, so
// the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  preparedOptions,
  runPrepared,
  throwsAsNode,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;
const deferred = () => ({ ...preparedOptions(), deferTopLevelInit: true });

it(
  "acorn's octal-escape read returns",
  async () => {
    const source = `function octal(input, pos) { return input.substr(pos, 3).match(/^[0-7]+/)[0]; }
if (octal("a\\\\102b", 2) !== "102") throw new Error("bad");`;
    expect(await abortBodies(source)).toEqual([]);
    expect(await runPrepared(source)).toBe("returned");
  },
  SLOW,
);

it(
  "the match Array, a miss, captures, sticky and lastIndex agree with node, through a function and on a literal",
  async () =>
    agreesWithNode(`function m(s, re) { return s.match(re); }
function show(a) { return a === null ? "null" : a.length + ":" + a.join("|") + "@" + a.index + "/" + a.input; }
var out = show(m("a102b", /[0-7]+/)) + "," + show("a102b".match(/[0-7]+/)) + "," + show(m("abc", /z/));
out += "," + show(m("2026-12-08", /(\\d+)-(\\d+)-(x)?/));
var n = /b/;
n.lastIndex = 3;
out += "," + show(m("abcb", n)) + n.lastIndex;
var y = /a/y;
out += "," + show(m("baa", y)) + y.lastIndex;
y.lastIndex = 1;
out += "," + show(m("baa", y)) + y.lastIndex;`),
  SLOW,
);

it(
  "a null or undefined receiver throws as in node",
  async () => {
    await throwsAsNode(`function m(s) { return s.match(/a/); } m(undefined);`);
    await throwsAsNode(`function m(s) { return s.match(/a/); } m(null);`);
  },
  SLOW,
);

it(
  "a global RegExp, a non-RegExp argument, an own property on the RegExp and a named group agree with node",
  async () =>
    agreesWithNode(`function m(s, re) { return s.match(re); }
function show(a) { return a === null ? "null" : a.join("|") + (a.groups ? "#" + a.groups.x : ""); }
var re = /a/; re.extra = 1;
var out = show(m("aa", /a/g)) + "," + show(m("aa", "a")) + "," + show(m("aa", re)) + "," + show(m("ba", /(?<x>a)/));`),
  SLOW,
);

it(
  "a literal key makes a RegExp of its argument as a name does",
  async () => agreesWithNode(`var s = "aab"; var out = s["match"]("b").index + "|" + s["search"]("b");`),
  SLOW,
);

it(
  "(#8903) a program that may override Symbol.match agrees with node",
  async () =>
    agreesWithNode(
      `function unused() { return Symbol.match; } function m(t) { return t.match(/a/); } var out = m("aa").join();`,
      true,
      deferred(),
    ),
  SLOW,
);

it(
  "a match taken off a string by an object pattern agrees with node (#9085)",
  async () =>
    agreesWithNode(
      `var s = "aa"; for (var c of s); var { match } = s; function call(f) { return f.call(s, "a"); } var out = String(call(match));`,
    ),
  SLOW,
);

it(
  "a program that does not hold RegExp aborts at run time",
  async () => {
    await abortsAtRunTime(
      `var s = "aa"; for (var c of s); function take(v) { var { match } = v; return match; } function call(f) { return f.call(s, "a"); } var out = String(call(take(s)));`,
      deferred(),
      "String.prototype.match in a program that does not hold RegExp",
    );
  },
  SLOW,
);
