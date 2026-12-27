// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4612: `Parser.tokenizer = function () { return new this(...) }`, called through an ordinary function, gives an
// instance of `Parser`. The shape is acorn's.

import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const FNCTOR_RETURN = `
var Parser = function Parser(options, input) {
  this.options = options;
  this.input = input;
  this.pos = 0;
};

Parser.prototype.advance = function () {
  this.pos = this.pos + 1;
};

Parser.tokenizer = function tokenizer (input, options) {
  return new this(options, input)
};

Parser.countOf = function countOf (input) {
  return input.length
};

function tokenizer(input, options) {
  return Parser.tokenizer(input, options)
}

function countOf(input) {
  return Parser.countOf(input)
}

/** @returns {number} */
export function run() {
  var p = tokenizer("abc", 1);
  p.advance();
  return p.pos + countOf("abcd");
}
`;

it("an instance made by `new this` in a static method keeps its fields and methods", async () => {
  const run = await bothAnswers(FNCTOR_RETURN, "run");
  // One `advance()` on a fresh instance, plus `"abcd".length`.
  expect(run).toEqual({ js2: 5, node: 5 });
});
