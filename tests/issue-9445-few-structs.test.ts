// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9445: a program whose instances are nearly all general objects makes structs for none of its constructors. */
import { describe, it } from "vitest";
import { check } from "./helpers/sealed-programs.js";

/** A getter without a body for direct calls keeps the instances of `Reader` general objects. */
const program = (...reads: readonly string[]): string => `
class Token { constructor(start, end) { this.start = start; this.end = end; } }
class Reader {
  constructor(text) { this.text = text; this.at = 0; this.end = text.length; }
  get rest() { return this.end - this.at + arguments.length; }
  next() { return new Token(this.at, ++this.at); }
}
function test() { var reader = new Reader("abc"), token = reader.next(); return [${reads.join()}].join(); }`;

const TOKEN = "token.start, token.end";

describe("#9445 structs only where they take enough of the accesses", () => {
  it("makes none for a small class beside a general one with three times as many accesses", () =>
    check(program(TOKEN, ...Array<string>(3).fill("reader.end - reader.at")), []));

  it("makes them where a general class is not that much larger", () =>
    check(program(TOKEN, TOKEN, "reader.rest"), ["Token"]));
});
