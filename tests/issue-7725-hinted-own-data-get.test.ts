// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { abortIfUnmodelled } from "../src/runtime/wasmgc/values/builtin-function-property-bodies.js";
import * as hints from "../src/runtime/wasmgc/values/hinted-data-get.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";

it("keeps the original getter receiver after an own data shadow is removed", async () => {
  await agreesWithNode(
    `
      function read(receiver) { return receiver.slotValue; }
      var parent = {}, calls = 0;
      Object.defineProperty(parent, "slotValue", { get: function () { calls++; return this.receiverValue; } });
      var child = Object.create(parent);
      child.receiverValue = 9;
      Object.defineProperty(child, "slotValue", {value: 7, configurable: true});
      var out = "" + read(child) + read(child);
      delete child.slotValue;
      out += ":" + read(child) + ":" + calls;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("reads the current parent data and preserves the receiver through a new accessor or shadow", async () => {
  await agreesWithNode(
    `
      function read(receiver, key) { return receiver[key]; }
      var base = { property: 11 }, child = Object.create(base), hits = { value: 0 };
      child.ownMarker = 17;
      var out = "" + read(child, "property") + ":" + read(child, "property");
      base.property = 12;
      out += ":" + read(child, "prop" + "erty");
      Object.defineProperty(base, "property", {configurable:true, get:function () { hits.value++; return this.ownMarker; }});
      out += ":" + read(child, "property");
      Object.defineProperty(child, "property", {value:undefined, configurable:true});
      out += ":" + String(read(child, "property"));
      delete child.property;
      out += ":" + read(child, "property") + ":" + hits.value;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("finds a displaced own shadow when the last hint points at the parent's home slot", async () => {
  // These three FNV hashes share the low eight bits. The initial eight-slot table places added5 after both collisions.
  await agreesWithNode(
    `
      function read(o) { return o.added5; }
      var parent = {added5: 11}, child = Object.create(parent);
      child.added32 = 1; child.added87 = 2; child.added5 = 17;
      var out = "" + read(parent) + ":" + read(child);
      delete child.added5;
      out += ":" + read(child);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("rechecks cached properties after a colliding key reuses a deleted slot", async () => {
  await agreesWithNode(
    `
      function read(o) { return o.added5; }
      var base = {added5: 41}, o = Object.create(base);
      o.added5 = 3; o.added32 = 7;
      var out = "" + read(o) + ":" + read(o);
      delete o.added5;
      o.added32 = 8; o.added87 = 9;
      out += ":" + read(o) + ":" + Object.keys(o)[0] + ":" + Object.keys(o)[1];
      Object.defineProperty(o, "added5", {configurable: true, enumerable: true, get: function () { return this.added87; }});
      out += ":" + read(o) + ":" + Object.keys(o)[2];
      delete o.added5;
      o.added5 = 12;
      out += ":" + read(o) + ":" + Object.keys(o)[2];
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("looks up exec after subject coercion installs and removes a RegExp shadow", async () => {
  await agreesWithNode(
    `
      var re = /a/, conversions = 0, calls = 0;
      var subject = { toString: function () {
        if (++conversions === 1) {
          re.exec = function (text) {
            if (this !== re || text !== "a" || conversions !== 1) throw 1;
            calls++;
            return null;
          };
        } else delete re.exec;
        return "a";
      } };
      var out = "" + re.test("a") + ":" + re.test(subject) + ":" + re.test(subject);
      if (conversions !== 2 || calls !== 1) throw 2;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

const unmodelledRegExp = /:builtins:unmodelled:%RegExp\.prototype%$/;

it("uses the hinted data hit on a partially modelled RegExp prototype", async () => {
  const source = `var re = /a/; if (typeof re.exec !== "function" || re.exec !== re.exec) throw 1;`;
  expect(await runPrepared(source, runnerOptions())).toBe("returned");

  // At a successful hint only, ask the realm to identify a marked holder by its named trap.
  const build = hints.buildHintedDataGet;
  const spy = vi.spyOn(hints, "buildHintedDataGet").mockImplementation((d, entry, base, found) =>
    build(d, entry, base, () => [
      ...abortIfUnmodelled(d, [
        { op: "local.get", index: base },
        { op: "ref.cast", typeIdx: d.objectTypeIdx },
      ]),
      ...found(),
    ]),
  );
  try {
    expect(await abortsAtRunTime(source, runnerOptions())).toMatch(unmodelledRegExp);
  } finally {
    spy.mockRestore();
  }
}, 180_000);

it("refuses an omitted RegExp.prototype method before a replacement of the same name on its parent", async () => {
  const frame = await abortsAtRunTime(
    `Object.prototype.compile = function () { return 73; }; var out = typeof /a/.compile;`,
    runnerOptions(),
    undefined,
    freshRealmOut,
  );
  expect(frame).toMatch(unmodelledRegExp);
}, 180_000);

it("reads the held Date method before the identically named method on its parent", async () => {
  await agreesWithNode(
    `var out = typeof Date.prototype.toString + ":" + (Date.prototype.toString === Object.prototype.toString);`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("honors an own descriptor beyond a cluster of colliding keys before reading the parent", async () => {
  // All ten names share the low eight FNV-1a bits through each table growth.
  await agreesWithNode(
    `
      function read(o) { return o.added5; }
      var parent = {added5: 31}, child = Object.create(parent);
      child.added32 = 1; child.added87 = 2; child.added276 = 3;
      var out = "" + read(parent) + ":" + read(child);
      child.added342 = 4; child.added481 = 5; child.added526 = 6;
      child.added715 = 7; child.added760 = 8; child.added812 = 9;
      Object.defineProperty(child, "added5", {configurable: true, get: function () { return this.added812; }});
      out += ":" + read(parent) + ":" + read(child);
      delete child.added87;
      out += ":" + read(child);
      delete child.added5;
      out += ":" + read(child);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("reads live String prototype data and calls a replacement getter with the original receiver", async () => {
  await agreesWithNode(
    `
      function read(v) { return v.marker; }
      var s = "ab", wrapper = new String(s);
      String.prototype.marker = 7;
      var out = "" + read(s) + ":" + read(s) + ":" + read(wrapper);
      String.prototype.marker = 8;
      out += ":" + read(s);
      Object.defineProperty(String.prototype, "marker", { configurable: true, get: function () {
        "use strict";
        return typeof this;
      } });
      out += ":" + read(s) + ":" + read(wrapper);
      delete String.prototype.marker;
      out += ":" + typeof read(s) + ":" + s.length + ":" + wrapper.length;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("rechecks the function bag before reading a live inherited property", async () => {
  await agreesWithNode(
    `
      function F() {}
      function read(f) { return f.added5; }
      var calls = 0;
      Function.prototype.added5 = 11;
      var out = "" + read(F) + ":" + read(F);
      F.added32 = 1; F.added87 = 2; F.added5 = 17;
      Function.prototype.added5 = 12;
      out += ":" + read(Function.prototype) + ":" + read(F);
      delete F.added5;
      out += ":" + read(F);
      Object.defineProperty(Function.prototype, "added5", {configurable: true, get: function() {
        calls++;
        if (this !== F) throw 1;
        Object.defineProperty(F, "added5", {value: null, configurable: true});
        return 21;
      }});
      out += ":" + read(F) + ":" + (read(F) === null) + ":" + calls;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);
