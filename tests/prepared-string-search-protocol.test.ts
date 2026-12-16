// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  [
    "restores a global or sticky RegExp's cursor after a hit or miss",
    `
    var rx = /b/g, sticky = /a/y;
    rx.lastIndex = 99; sticky.lastIndex = 1;
    var out = String.prototype.search.call("abc", rx) + "," + rx.lastIndex +
      "," + String.prototype.search.call("ba", sticky) + "," + sticky.lastIndex;`,
  ],
  [
    "uses the restored cursor before getting the index and preserves the returned value",
    `
    var rx = /b/g, log = "";
    rx.lastIndex = -0;
    rx.exec = function(subject) {
      log += (1/this.lastIndex) + ":" + subject;
      this.lastIndex = 19;
      return { get index(){ log += ":" + (1/rx.lastIndex); return "property"; } };
    };
    var out = String.prototype.search.call("ab", rx) + "/" + log;`,
  ],
  [
    "propagates an exec exception before restoring the cursor",
    `
    var rx = /a/; rx.lastIndex = 17;
    rx.exec = function(){ this.lastIndex = 23; throw 42; };
    var caught; try {String.prototype.search.call("a", rx);} catch(e){caught=e;}
    var out = String(caught) + ":" + rx.lastIndex;`,
  ],
  [
    "coerces the subject before constructing a pattern and treats undefined as the empty pattern",
    `
    var log = "", s = {toString(){log+="s";return "abc";}}, p={toString(){log+="p";return "b";}};
    var out=String.prototype.search.call(s,p)+":"+log+":"+String.prototype.search.call(s,undefined);`,
  ],
])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);
