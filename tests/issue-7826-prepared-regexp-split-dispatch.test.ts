// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7826 — String.prototype.split with a RegExp separator checks the realm's protocol at run time, not by a whole-program
// proof: a realm RegExp whose only own property is lastIndex uses %RegExp.prototype%'s, which the kernel's fixed mark
// keeps unchanged. A program that spells `source`, `flags`, `exec` or `constructor` on its own objects, or calls
// Object.create, still splits; an own property is the named site abort and a write to the prototype aborts at the
// write, never an abort body.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const deferred = () => ({ ...preparedOptions(), deferTopLevelInit: true });

it(
  "splits with a RegExp in a program that spells the protocol's names on its own objects (acorn L536)",
  async () => {
    const source = `
      var lineBreak = /\\r\\n?|\\n|\\u2028|\\u2029/;
      function State(flags, source) { this.flags = flags; this.source = source; this.exec = null; }
      State.prototype.constructor = State;
      var proto = Object.create(State.prototype);
      var state = new State("u", "a+");
      function Parser(input, startPos) {
        this.input = input;
        this.curLine = startPos ? this.input.slice(0, startPos).split(lineBreak).length : 1;
      }
      var p = new Parser("a\\nb\\r\\nc\\u2028d", 9);
      var out = p.curLine + ":" + state.flags + state.source + ":" + "a1b22c".split(/(\\d)/).join("|")
        + ":" + (proto instanceof State);
    `;
    expect(await abortBodies(source)).toEqual([]);
    await agreesWithNode(source);
  },
  SLOW,
);

it(
  "an object inheriting RegExp.prototype's @@split aborts at the site",
  async () => {
    await abortsAtRunTime(
      // An inheritor needs its own source and flags, or node's flags getter throws for it.
      `var s = Object.create(/,/, { source: { value: "," }, flags: { value: "" } });
       var out = "a,b".split(s).length + "";`,
      deferred(),
      "String.prototype.split with an object that inherits RegExp.prototype's @@split",
      freshRealmOut,
    );
  },
  SLOW,
);

// The realm's RegExp VM reads the flags from the matcher, not through `Get(rx, "flags")`, so %RegExp.prototype% is
// guarded (#8150 `NativeRealmIntrinsic.guarded`): a write that changes it takes effect and clears its guard mark.
// (#9774) Split and replace then run the steps that read an `exec` and the flags; a constructor is their site abort.
it.each([
  [
    "a flags getter",
    `Object.defineProperty(RegExp.prototype, "flags", { get: function () { return "i"; } });
     var out = "xAy".split(/a/).length + "";`,
  ],
  [
    "an ignoreCase getter",
    `Object.defineProperty(RegExp.prototype, "ignoreCase", { get: function () { return true; } });
     var out = "xAy".split(/a/).length + "";`,
  ],
  [
    "an exec getter",
    `var n = 0, orig = RegExp.prototype.exec;
     Object.defineProperty(RegExp.prototype, "exec", { get: function () { n++; return orig; } });
     var out = "a,b,c".split(/,/).length + ":" + n;`,
  ],
  [
    "an assigned exec",
    `RegExp.prototype.exec = function () { return null; }; var out = "abc".split(RegExp.prototype).length + "";`,
  ],
  // A non-global answer: Node 25's @@replace takes globality from `flags`, and "g" on a non-global RegExp never ends.
  [
    "a flags getter before replace",
    `Object.defineProperty(RegExp.prototype, "flags", { get: function () { return "i"; } });
     var out = "aXa".replace(/a/, "b");`,
  ],
  ["a deleted global getter", `delete RegExp.prototype.global; var out = "a,b".split(/,/).length + "";`],
])(
  "%s on RegExp.prototype takes effect in split and replace",
  async (_, source) => agreesWithNode(source, true, deferred(), freshRealmOut),
  SLOW,
);

it(
  "a replaced constructor of RegExp.prototype is the site abort of split",
  () =>
    abortsAtRunTime(
      `RegExp.prototype.constructor = function () {}; var out = "a,b".split(/,/).length + "";`,
      deferred(),
      "String.prototype.split on a RegExp with an own property besides lastIndex",
      freshRealmOut,
    ),
  SLOW,
);
