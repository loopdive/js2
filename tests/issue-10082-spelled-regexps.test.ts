// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10082) `new RegExp("…", "…")` of spelled texts is compiled as the literal it stands for, whose matcher is built
// ahead and knows every pattern.
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

it(
  "matches a property of strings, which the pattern compiler of the program does not know",
  () =>
    printsAsNode(String.raw`
const emoji = new RegExp("^(?:\\p{RGI_Emoji}|\\p{Regional_Indicator}{1,2}|[\\d#*]\\u{FE0F})", "v");
for (const text of ["👨‍👩‍👧 family", "🇩", "1\u{FE0F}", "a"]) print(String(emoji.exec(text)?.[0].length));
print(emoji.flags + emoji.source);
new RegExp("^\\p{RGI_Emoji}$", "v").test("👨‍👩‍👧") ? print("yes") : print("no");
print(new RegExp(/* a flag */ "^\\p{RGI_Emoji}+$", "v").test("a"));
`),
  240_000,
);

it(
  "keeps what a construction says and where it stands",
  () =>
    printsAsNode(String.raw`
print(new RegExp("a/b[/]\n", "g").source + new RegExp("").source + new RegExp().flags);
const x = 8;
print(x/new RegExp("a").source.length);
const y = x
new RegExp("b").test("b")
print(y);
print("source"in new RegExp("a"));
try { print(new RegExp("a")in {}); } catch (thrown) { print(thrown.name); }
const make = () => new RegExp("c", "g");
print(make() === make());
print(String(make));
make().lastIndex = 5;
print(make().lastIndex);
for (const invalid of [() => new RegExp("("), () => new RegExp("x{1}{1,}"), () => new RegExp("a", "gg")]) {
  try { print(invalid()); } catch (thrown) { print(thrown.name); }
}
`),
  240_000,
);

it(
  "leaves a constructor of the program's own alone",
  () =>
    printsAsNode(`
class RegExp { constructor(text) { this.text = text; } }
print(new RegExp("a").text);
print(typeof new RegExp("a").source);
`),
  240_000,
);

it(
  "asks the constructor that the program put in place of the built-in",
  () =>
    printsAsNode(`
print(new RegExp("a").source);
RegExp = function (text) { return { source: "own " + text }; };
print(new RegExp("a").source);
`),
  240_000,
);
