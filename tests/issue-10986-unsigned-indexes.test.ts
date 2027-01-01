// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10986: a number that is a uint32 and only makes an index goes to the array as the word it is. Past int32 that word is
 * below no length, so it needs no saturating conversion.
 */
import { describe, expect, it } from "vitest";
import { describeNumberPrograms, loopOf, type ProgramWithFunctions } from "./helpers/integer-programs.js";

const LIST = `function List() { this.items = []; }
List.prototype.add = function (x) { this.items.push(x); };
List.prototype.at = function (i) { return this.items[i]; };
List.prototype.put = function (i, x) { this.items[i] = x; };
List.prototype.size = function () { return this.items.length; };
function listOf(count) { const list = new List(); for (let i = 0; i < count; i++) list.add(i * 3 + 1); return list; }
`;

/** What a loop does with each place, some of which have the high bit. */
const eachPlace = (body: string): ProgramWithFunctions => [
  LIST,
  `const places = new Uint32Array([0, 1, 6, 7, 8, 2147483646, 2147483647, 2147483648, 2147483649, 2147483655, 4294967294, 4294967295]); const list = listOf(8); let n = 0; for (let k = 0; k < 12; k++) { const at = places[k] >>> 0; ${body} } return n;`,
];
const mix = (value: string): string => `{ const s = ${value}; n = (n * 3 + (s === undefined ? 1 : s)) % 1000003; }`;

const LOOPS: Record<string, ProgramWithFunctions> = {
  "a loop over a list": [
    LIST,
    "const l = listOf(9); let n = 0; for (let i = 0; i < l.size(); i++) n += l.at(i); return n;",
  ],
  "a list in a loop that changes it": [
    LIST,
    "const l = listOf(9); let n = 0; for (let i = 0; i < l.size(); i++) { l.put(i, i + 2); n += l.at(i); } return n;",
  ],
};

describe("#10986 the index of a loop over a list", () => {
  it.each(Object.entries(LOOPS))("needs no choice in %s", (_, [functions, body]) => {
    const loop = loopOf(body, functions);
    expect(loop).toContain("i32.lt_u");
    expect(loop).not.toContain("2147483647");
  });
});

describeNumberPrograms("#10986 the elements that the JS engine finds", {
  ...LOOPS,
  "a place of a list": eachPlace(mix("list.at(at)")),
  "a place of a typed array": eachPlace(mix("INTS[at]")),
  "a place behind and before another": eachPlace(mix("list.at(at - 1)") + mix("list.at(at + 1)")),
  "a place of a list of int32s": [
    `${LIST}List.prototype.sum = function () { let n = 0; for (let i = 0; i < this.items.length; i++) n = (n + (this.items[i] | 0)) | 0; return n; };\n`,
    "const list = new List(); for (let i = 0; i < 9; i++) list.add(INTS[i]); return list.sum();",
  ],
  "a place that is used as a number too": eachPlace(`${mix("list.at(at)")} if (at > 2147483647) n += at % 7;`),
  "a place that a bitwise operator reads too": eachPlace(`${mix("list.at(at)")} n += at & 5;`),
  "a store to a typed array": eachPlace(`INTS[at] = k; ${mix("INTS[at]")} ${mix("INTS[at & 7]")}`),
  "a store to a place of a list": eachPlace(
    `if (at < 9 || at > 4294967294) list.put(at, k); ${mix("list.at(at)")} n += list.size();`,
  ),
  "a place asked for twice": eachPlace(`if (at < list.size()) n += 5; ${mix("list.at(at)")} ${mix("list.at(at)")}`),
});
