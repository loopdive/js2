// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9502 — a switch over integers that lie far apart asks a few tables, and unpacks its value once.
import { describe, expect, it } from "vitest";
import { i32SwitchTables, unmatchedI32 } from "../src/ir/core/switch-table.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 120_000;
/** The clause that the tables select, and null for none. */
const selected = (tests: readonly (number | null)[], key: number): number | null => {
  for (const { min, clauses } of i32SwitchTables(tests)!) {
    const clause = clauses[key - min];
    if (clause !== undefined && clause !== null) return clause;
  }
  return null;
};

describe("#9502 the tables of a switch", () => {
  const limits = [-0x80000000, 0x7fffffff];
  it.each<[string, (number | null)[], number]>([
    ["characters", [13, 10, 9, 11, 12, 32, null, 47, 60, 124, 160, 5760, 8192, 8232, 65279], 7],
    ["syntax kinds over a span of 200", [220, 227, 233, 237, 242, null, 250, 280, 307, 354, 420], 3],
    ["a dense switch", [3, 1, null, 2, 1, 128], 1],
    ["both limits of an i32", [...limits, 0, 1, 2, 3], 3],
    ["the same test twice, and both zeros", [5000, 5000, -0, 0, null], 2],
  ])("%s", (_, tests, tables) => {
    expect(i32SwitchTables(tests)).toHaveLength(tables);
    const first = (key: number) => {
      const clause = tests.findIndex((test) => test !== null && test === key);
      return clause < 0 ? null : clause;
    };
    const keys = tests.flatMap((test) => (test === null ? [] : [test - 1, test, test + 1]));
    const free = unmatchedI32(tests)!;
    for (const key of [...keys, ...limits, free]) expect(selected(tests, key), String(key)).toBe(first(key));
    expect(tests).not.toContain(free);
    expect(free).toBe(free | 0);
  });

  it("never select a test that no i32 equals, and an i32 stands for the value only if all tests are integers", () => {
    expect(i32SwitchTables([1.5, 2 ** 31, NaN, null])).toEqual([]);
    expect(i32SwitchTables([1.5, 7])).toEqual([{ min: 7, clauses: [1] }]);
    for (const tests of [
      [1.5, 2, 3],
      [1, 2 ** 31],
      [7, null],
      [7, 7],
      [1, NaN],
    ])
      expect(unmatchedI32(tests)).toBeNull();
  });
});

describe("#9502 against node", () => {
  const SPARSE = `switch (ch) {
    case 13: case 10: case 9: score += "line"; case 32: score += "blank"; break;
    case 47: return "slash"; case 60: score += "less"; default: score += "other"; case 124: return score + "bar";
    case 160: return "nbsp"; case 5760: return "ogham"; case 8232: case 8233: score += "sep"; break; case 65279: return "bom";
    case -5: return "minus"; case 8232: return "never";
  } return score;`;
  const VALUES = `[13, 10, 9, 32, 47, 60, 61, 124, 160, 161, 5760, 5759, 8232, 8233, 8234, 65279, 65280, -5, -6, -0, 0, 0.5, 47.5, NaN,
    Infinity, -Infinity, 4294967309, -2147483649, 2147483648]`;

  it(
    "a sparse switch over any value, over a number, and over the code of a character",
    async () => {
      await agreesWithNode(
        `var reads = 0, trap = { valueOf: function () { throw "unexpected"; } };
function any(value) { var score = "", ch = value; reads++; ${SPARSE} }
function num(value) { var score = "", ch = +value; ${SPARSE} }
function code(text, at) { var score = "", ch = text.charCodeAt(at); ${SPARSE} }
var list = ${VALUES}, out = "";
for (var i = 0; i < list.length; i++) out += any(list[i]) + "," + num(list[i]) + ";";
var others = [true, false, null, undefined, "13", "", trap, [47], function () {}];
for (var i = 0; i < others.length; i++) out += any(others[i]) + ";";
var text = "\\r\\n\\t /<=|\\u00a0\\u1680\\u2028\\ufeffz";
for (var i = 0; i <= text.length; i++) out += code(text, i) + ";";
out += reads;`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );

  it(
    "break, continue and return leave a switch with several tables inside loops",
    async () => {
      await agreesWithNode(
        `function run(list) { var log = "";
  outer: for (var i = 0; i < list.length; i++) {
    for (var j = 0; j < 2; j++) switch (list[i] + j) {
      case 1: case 2: case 3: case 4: log += "a"; continue;
      case 1000: log += "b"; continue outer; case 2000: log += "c"; break outer; case 3000: case 3001: case 3002: case 3004: log += "d"; break;
      case 9000: return log + "!";
    }
    log += "|";
  }
  return log; }
var out = run([1, 4, 1000, 999, 3003, 7, 9000]) + run([3, 2000, 1]) + run([]);`,
        true,
        runnerOptions(),
      );
    },
    SLOW,
  );
});
