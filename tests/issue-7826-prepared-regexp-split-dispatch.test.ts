// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7826 — String.prototype.split with a RegExp separator checks the realm's own protocol at run time (no own property
// besides lastIndex, `constructor` %RegExp%, the realm's `exec`), not by a whole-program proof. A program that spells
// `source`, `flags`, `exec` or `constructor` on its own objects, or calls Object.create, still splits; each protocol
// change is the named site abort, never an abort body.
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
  "a replaced constructor or an object inheriting RegExp.prototype's @@split aborts at the site",
  async () => {
    await abortsAtRunTime(
      `RegExp.prototype.constructor = function () {}; var out = "a,b".split(/,/).length;`,
      deferred(),
      "String.prototype.split through a RegExp whose constructor the program replaced",
      freshRealmOut,
    );
    await abortsAtRunTime(
      // An inheritor needs its own source and flags, or node's flags getter throws for it.
      `var s = Object.create(/,/); Object.defineProperty(s, "source", { value: "," });
       Object.defineProperty(s, "flags", { value: "" }); var out = "a,b".split(s).length;`,
      deferred(),
      "String.prototype.split with an object that inherits RegExp.prototype's @@split",
      freshRealmOut,
    );
  },
  SLOW,
);
