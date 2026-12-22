// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";

afterEach(() => vi.restoreAllMocks());

it.each(["", '"use strict";'])(
  "installs live accessor closures at the eval site %s",
  async (directive) => {
    await agreesWithNode(
      `${directive}
    var source = "before", dest = "", obj;
    eval("obj = {get key(){return source}, set key(v){dest=v}};");
    var out = obj.key;
    source = "after";
    obj.key = "written";
    out += "|" + obj.key + "|" + dest;
  `,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it.each([
  'eval("obj = {get key(){return 1}}")',
  'var obj = 1; eval("obj = {get key(){return 1}}")',
  'var obj; (0,eval)("obj = {get key(){return 1}}")',
  'function f(){var obj; eval("obj = {get key(){return 1}}")}',
  'var obj; eval("obj = {get [probe()](){return 1}}")',
  'var obj; eval("obj = {set key(x){missing = x}}")',
  'var obj; eval("obj = {get key(){return eval(x)}}")',
  'var obj; eval("obj = {get key(){return 1}}; other();")',
  'var obj; eval("obj = {get key(){return 1}, data: 2}")',
  'var obj; eval("obj = {get key(){return arguments}}")',
])("declines an unproven accessor assignment in %s", (source) => {
  expect(literalDynamicCodeTexts("test.js", source, true).filter((row) => row.kind === "eval")).toEqual([]);
});
