// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9271) An eval text with an invalid regular expression literal throws a SyntaxError before any of it runs.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const outcomeOf = (call: string) => `
  var out = "", ran = 0;
  try { ${call}; out += "returned"; }
  catch (error) { out += error instanceof SyntaxError ? "SyntaxError" : "other"; }
  out += " " + ran;`;

it.each([
  'eval("ran = 1; /(/")',
  '(0, eval)("ran = 1; /[b-a]/")',
  'eval("/a/gg")',
  'eval("/(?<a\\uD801>.)/")',
  'eval("/(?<a\\uDCA4>.)/u")',
  'eval("(function () { return /(?<a>.)(?<a>.)/; })")',
])(
  "%s",
  async (call) => {
    await agreesWithNode(outcomeOf(call), true, runnerOptions());
  },
  60_000,
);
