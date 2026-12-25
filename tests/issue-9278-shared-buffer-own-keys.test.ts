// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9278) SharedArrayBuffer and its prototype list every own key, and functions of theirs print as native.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("lists the own properties of SharedArrayBuffer and its prototype", async () => {
  await agreesWithNode(
    `
    var out = "";
    [SharedArrayBuffer, SharedArrayBuffer.prototype].forEach(function (object) {
      var descriptors = Object.getOwnPropertyDescriptors(object);
      Reflect.ownKeys(descriptors).map(String).sort().forEach(function (key) {
        var found = descriptors[key] || descriptors[Symbol[key.slice(14, -1)]];
        out += key + (found.writable ? "w" : "") + (found.enumerable ? "e" : "") + (found.configurable ? "c" : "");
        out += [found.value, found.get, found.set].map(function (part) { return typeof part; }).join() + ";";
      });
    });
    out += SharedArrayBuffer.missing + /native code/.test(SharedArrayBuffer.prototype.grow);`,
    true,
    runnerOptions(),
  );
}, 120_000);

it("keeps a member the program adds to SharedArrayBuffer", async () => {
  await agreesWithNode(
    `SharedArrayBuffer.extend = 1; var out = SharedArrayBuffer.extend + Object.keys(SharedArrayBuffer).join();`,
    true,
    runnerOptions(),
  );
}, 60_000);
