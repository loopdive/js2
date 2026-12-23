// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("retains a dispatched number result across lexical reads and reassignment", async () => {
  await agreesWithNode(
    `
    const first = "abc".search("b");
    let next = ("abc".indexOf("c"));
    function read(){return first + "|" + next;}
    var out = read();
    next = 7;
    out += "|" + read();
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("preserves object identity when a method with a scalar signature is replaced", async () => {
  await agreesWithNode(
    `
    var token = {}, calls=0;
    String.prototype.indexOf = function(){ calls++; return token; };
    const position = "abc".indexOf("a");
    String.prototype.includes = function(){ calls++; return token; };
    const answer = "abc".includes("c");
    function same(){ return position === token && answer === token; }
    var out = "" + same() + "|" + calls;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
