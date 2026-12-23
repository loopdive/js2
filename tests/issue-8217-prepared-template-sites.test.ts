// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, refusal } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out; var obj={tag:function(t,v){var d=Object.getOwnPropertyDescriptor(t,'raw');out=String(this===obj && t[0]==='a\\n' && t.raw[0]==='a\\\\n' && t[1]==='z' && v===3 && !d.writable && !d.enumerable && !d.configurable && Object.isFrozen(t) && Object.isFrozen(t.raw));}}; obj.tag`a\\n${3}z`;",
  "var out=''; var obj={get tag(){out+='g';return function(t,x){out+=x}}}; function sub(){out+='s';return 'v'} obj.tag`x${sub()}`;",
  "var out=''; function tag(t){out+=t.raw[0]} tag`foo`; tag`bar`;",
  "var out; var obj={tag:function(t){out=String(t[0]===undefined && t.raw[0]==='\\\\xZZ')}}; obj.tag`\\xZZ`;",
])(
  "observes the template arrays and tag receiver as Node does in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);

it("does not create fresh arrays at a repeated loop site", async () => {
  const script = "var o={tag:function(t){return t}}; for(var i=0;i<2;i++){o.tag`x`}";
  expect(await refusal(script, runnerOptions())).toContain("TaggedTemplateExpression");
}, 180000);
