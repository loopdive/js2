// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10747: a loop over a list of unknown kind counts its index as an integer, and reads elements by it. */
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionVersions } from "./helpers/wat-functions.js";

const COUNTING = `
  function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i].x; return s; }
  function next(a) { let s = 0; for (let i = 0; i < a.length - 1; i++) s += a[i + 1].x; return s; }
  function before(a) { let s = 0; let i = -1; while (i < a.length - 1) s += a[++i].x; return s; }
  function weighed(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i].x * i + i / 2; return s; }
  var lists = JSON.parse('{"a":[{"x":1},{"x":2.5}],"b":[]}');
  var out = [sum, next, before, weighed].map((f) => f(lists.a) + ":" + f(lists.b)).join();
`;

/** (#10937) Behind such writes any list may be a text, whose characters are read by the same index. */
const WRITES = `
  var bag = JSON.parse('{"a":{"b":1}}');
  for (var k in bag) { var into = globalThis[k]; if (into) for (var j in bag[k]) into[j] = bag[k]; }
`;

// The length of a text is converted, so there only the test that a number is an integer must be gone.
it.each([
  [COUNTING, /i32\.trunc_sat_f64/],
  [WRITES + COUNTING, /f64\.convert_i32_s\s+local\.get \d+\s+f64\.eq/],
])(
  "counts the index as an i64 beside a length of unknown kind",
  async (source, conversion) => {
    const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    for (const name of ["sum", "next", "before", "weighed"]) {
      const loop = watFunctionVersions(result.wat!, name);
      expect(loop, name).toMatch(/i64\.add/);
      expect(loop, name).not.toMatch(conversion);
    }
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  120_000,
);

const PLACES = `
  var out = "";
  function put(value) { out += String(value) + ";"; }
  function at(a, i) { return a[+i]; }
  function up(a, from, to, step) { for (let i = from; i < to; i += step) put(a[i]); }
  function down(a, from) { for (let i = from; i > -3; i--) put(a[i]); }
  function ahead(a, from) { for (let i = from; i < 5; i++) put(a[i + 1]); let j = from; while (j < 4) put(a[++j]); }
  function shown(a) { for (let i = 0; i < a.length; i++) { put(a[i]); put(i); put(1 / (i * -1)); } }
  var a = JSON.parse('[1,null,"t",{"x":2}]');
  a[-1] = "minus"; a[1.5] = "half"; a[NaN] = "nan"; a[2147483648] = "far"; a[4294967295] = "key";
  for (var i of [0, -0, 3, 4, -1, 1.5, NaN, Infinity, -Infinity, 2147483647, 2147483648, 4294967295, 4294967296, 1e300])
    put(at(a, i));
  up(a, 0, 5, 1); up(a, 0, 3, 0.5); up(a, 2147483646, 2147483650, 1); up(a, 4294967294, 4294967297, 1);
  down(a, 4); ahead(a, -3); ahead(a, 0.5); ahead(a, NaN);
  shown([5, , 7]); shown("ab"); shown({ length: 2, 0: "p", get 1() { return "g"; } }); shown(new Uint8Array([8, 9]));
  var grown = [1, 2]; for (var v of grown) { put(v); if (grown.length < 5) grown.push(v * 2); }
  var cut = [1, 2, 3, 4]; for (var w of cut) { put(w); cut.pop(); }
`;

it.each([false, true])(
  "answers as Node for every kind of index (each fast read misses: %s)",
  async (forced) => {
    const options = { ...runnerOptions(), ...(forced && { forcedMisses: { every: 1, first: 0 } }) };
    await agreesWithNode(PLACES, true, options, freshRealmOut);
  },
  120_000,
);
