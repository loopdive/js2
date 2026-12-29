// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import {
  collectPropertyReadProfile,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS, type Backend } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

async function checkProfile(backend: Backend, source: string, startup: "deferred" | "eager") {
  const deferTopLevelInit = startup === "deferred";
  const build = (propertyReadProfiling?: PropertyReadProfiling) =>
    compileAfterRpc(source, { ...runnerOptions(), ...laneOptions(backend), deferTopLevelInit, propertyReadProfiling });
  const execute = (result: Awaited<ReturnType<typeof build>>) => {
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    expect(result.startedWhileCompiling ?? false).toBe(!deferTopLevelInit);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod, {});
    if (deferTopLevelInit) (instance.exports.__module_init as () => void)();
    return instance;
  };
  const plain = await build();
  const baseline = execute(plain);
  expect(() => collectPropertyReadProfile(baseline)).toThrow(/training exports/);
  const training = execute(await build({ mode: "instrument" }));
  const profile = collectPropertyReadProfile(training);
  expect(profile.moduleSha256).toBe(createHash("sha256").update(plain.binary).digest("hex"));
  expect(profile.sites.some(([calls, hits]) => calls >= 256 && hits >= calls * 0.98)).toBe(true);
  const trained = await build({ mode: "use", profile });
  const result = execute(trained);
  expect(Object.keys(result.exports)).toEqual(Object.keys(baseline.exports));
  // With eager startup the whole loop can disappear from both modules.
  if (deferTopLevelInit)
    expect(createHash("sha256").update(trained.binary).digest("hex")).not.toBe(profile.moduleSha256);
  const unrelated = await build({ mode: "use", profile: { ...profile, moduleSha256: "0".repeat(64) } });
  expect(unrelated.success).toBe(false);
  expect(unrelated.errors.map((e) => e.message).join(" ")).toMatch(/different compiler output/);
}

it.each(BACKENDS)(
  "%s trains a constant-key read and preserves current descriptors, prototype receivers, collisions, primitives and numeric consumers",
  async (backend) => {
    const script = `
    function readLeft(value) { return value.left; }
    function readRight(value) { return value.right; }
    function readLength(value) { return value.length; }
    function readIndex(value) { return value[0]; }
    function scaleLeft(value) { return value.left * 2 + 1; }
    var input = {left:4,right:8,0:'first'};
    Object.defineProperty(Number.prototype, 'left', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'number' ? this : -10; }
    });
    Object.defineProperty(String.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'string' ? this : 'bad'; }
    });
    Object.defineProperty(Boolean.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'boolean' ? 'real' : 'bad'; }
    });
    var callable = function() {};
    callable.left = 12;
    var out = String(readLeft(input)) + ':' + readRight(input) + ':' + readLeft(9) + ':' + readRight('str') +
      ':' + readRight(true) + ':' + readLeft(callable) + ':' + readLength('str') + ':' + readIndex(input);
    Object.defineProperty(Number.prototype, 'left', { value:'later' });
    out += ':' + readLeft(9);
    try { readLeft(null); } catch (e) { out += ':' + e.name + ':' + e.message; }
    try { readRight(undefined); } catch (e) { out += ':' + e.name + ':' + e.message; }

    var pathSum=0;
    for(var i=0;i<512;i++) pathSum+=readLeft(input);
    var scaled=0;
    for(var j=0;j<512;j++) scaled+=scaleLeft(input);
    out += ":" + scaled + ":" + scaleLeft({left:'3'}) + ":" + scaleLeft({left:2.5}) + ":" + scaleLeft({});
    var parent = {left: 11}, child = Object.create(parent);
    child.collision674=1; child.collision1653=2; child.left=7; child.marker=17;
    out += ":" + pathSum + ":" + readLeft(parent) + ":" + readLeft(child);
    delete child.left;
    out += ":" + readLeft(child);
    var getters=0;
    Object.defineProperty(parent,"left",{configurable:true,get:function () {getters++;return this.marker;}});
    out += ":" + readLeft(child) + ":" + getters;
    Object.defineProperty(child,"left",{value:19,configurable:true});
    out += ":" + readLeft(child);
    Object.defineProperty(child,"left",{get:function () {getters++;return this.marker+4;}});
    out += ":" + readLeft(child) + ":" + getters;
  `;
    const source = script + "\nif(out!==" + JSON.stringify(runInNewContext(script + "\nout")) + ") throw 1;";
    await checkProfile(backend, source, "deferred");
  },
  180_000,
);

it.each(BACKENDS)(
  "#10447 %s fingerprints the module after eager startup",
  async (backend) => {
    const source = `
    function read(value) { return value.field; }
    var obj = { field: 7 }, sum = 0;
    for (var i = 0; i < 320; i++) sum += read(obj);
    if (sum !== 2240) throw 1;
  `;
    await checkProfile(backend, source, "eager");
  },
  180_000,
);
