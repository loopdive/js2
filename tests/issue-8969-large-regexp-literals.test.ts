// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8969) RegExp literals whose program, class table or names table is longer than one constant array; each answer is
// Node's.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

/** he's table of entities: one alternative per name, about 9 words of program each. */
const NAMES = Array.from({ length: 1500 }, (_, i) => `w${i}x`).join("|");
/** A names table of exactly `words` words: the count, the group, the length and the name. */
const named = (words: number) => `(?<${"n".repeat(words - 3)}>q)`;
/** Every second code unit is a range of its own, two words of class table each. */
const CLASS = Array.from({ length: 4200 }, (_, i) => `\\u${(0x100 + 2 * i).toString(16).padStart(4, "0")}`).join("");
/** Three groups with names of 3001 code units. */
const GROUPS = ["a", "b", "c"].map((letter) => `(?<${letter.repeat(3000)}n>x)?`).join("");

describe("#8969 — RegExp literals beyond one constant array agree with node", () => {
  it.each([
    [
      "a program of many alternatives, read twice, and the same program under other flags",
      `function known(s) { return /^(?:${NAMES})$/.test(s); }
var out = [known("w0x"), known("w1499x"), known("w1500x"), known("w777x")].join();
var all = /^(?:${NAMES})$/g;
out += all.exec("w1498x")[0] + all.lastIndex + all.exec("w1498x") + all.source.length;`,
    ],
    [
      "a class of many ranges beside a short literal",
      `function member(s) { return /^[${CLASS}]$/.test(s); }
var out = [member("\\u0100"), member("\\u0101"), member("\\u21ce"), member("\\u21d0"), /^a$/.test("a")].join();`,
    ],
    [
      "long group names",
      `var groups = /^${GROUPS}y$/.exec("xxxy").groups;
var out = Object.keys(groups).map(function (k) { return k.length + k[0] + groups[k]; }).join();`,
    ],
    [
      "names tables of one chunk, of one word more, and of more words than a call has arguments",
      `function first(s) { return Object.keys(/${named(8192)}/.exec(s).groups)[0].length; }
function second(s) { return Object.keys(/${named(8193)}/.exec(s).groups)[0].length; }
var out = [first("q"), second("q"), second("q"), Object.keys(/${named(130_000)}/.exec("q").groups)[0].length].join();`,
    ],
    [
      "Unicode properties, as marked writes them",
      `var r = /^(?:\\p{L}|\\p{P}|\\p{S})+(?:\\p{L}|\\p{N})(?:\\p{L}|\\p{P}|\\p{S})+(?:\\p{L}|\\p{N})$/u;
var out = [r.test("ab1.b1"), r.test("a"), r.test("\\u{10400}1\\u{1F600}1")].join();`,
    ],
  ])("%s", (_, body) => agrees(body), SLOW);
});
