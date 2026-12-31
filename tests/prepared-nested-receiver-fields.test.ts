// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { walkChildren, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr } from "../src/ir/types.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const script = `
  "use strict";
  ${ORDINARY_INSTANCES}
  var out = "";
  function note(value) { out += "|" + value; }
  function read(o) { return o.foo; }
  note(read(new Number(1))); note(read(new Boolean(false))); note(read(new String("s")));
  function C(o) { this.config = o; }
  // Three own fields on an ordinary instance exercise the compact-record
  // path that combines the nested load with its truth test.
  function Settings(level) { this.active = false; this.extra = false; this.level = level; }
  function settings(level) { return new Settings(level); }
  ${Array.from({ length: 132 }, (_, i) => `C.prototype.f${i} = ${i};`).join("\n")}
  C.prototype.touch = function() {
    note(this.f0); note(this.f1); note(this.f2); note(this.f3); note(this.f4); note(this.f5);
  };
  ${Array.from(
    { length: 10 },
    (_, i) => `C.prototype.check${i} = function() {
    if (this.config.active) note("yes");
    note(this.config.level); note(this.config.level); note(this.config.detail);
  };`,
  ).join("\n")}
  C.prototype.current = function() { return this.config.level; };
  // Keep the receiver and the selected method on the caller's stack. Recursion
  // stops the compiler from copying the entire callee over the argument read.
  C.prototype.accept = function(flag) {
    if (this.f0) return this.accept(false);
    if (flag) { note("original"); return true; }
    note("other"); return false;
  };
  C.prototype.send = function() { return this.accept(this.config.policy !== "never"); };
  C.prototype.emit = function() {
    if (this.config.notify) { note("present"); this.config.notify(this); }
  };
  C.prototype.end = function(x) {
    if (this.config.active) note("first");
    if (this.config.extra) note("second");
    return x;
  };
  var parent = {level: 77}, child = Object.create(parent);
  child.active = null; child.extra=false; child.level = 1;
  var host = new C(child);
  // Check the compact object first. Reflecting its descriptor materializes
  // the property table used by the nested view. Both reads must agree.
  host.touch(); host.check0(); note(Object.getOwnPropertyDescriptor(child,"active").value);
  host.check0(); host.check1(); note(host.end(1)); note(host.end(2)); child.extra=true; note(host.end(3));
  var alias = child; alias.level = 2; alias.active = true; host.check2();
  for(var i=0;i<60;i++) alias["grow"+i]=i;
  host.check3();
  delete child.level; host.check4(); child.level = 5; host.check5();
  var next = {active:false,level:6}; host.config=next; host.check6();
  Object.defineProperty(next,"active",{configurable:true,get:function(){
    note("leaf"); host.config=child; host.check7(); return false;
  }});
  host.check8();
  Object.defineProperty(host,"config",{configurable:true,get:function(){
    note("root"); delete this.config; this.config=child; return {active:false,level:81};
  }});
  host.check9();
  C.prototype.check0.call({config: {active:true,level:91}});
  C.prototype.check0.call({config: {active:false,level:92}});
  var stable = settings(103);
  host.config = stable; host.check0();
  Object.defineProperty(stable, "level", {value:104}); host.check0();
  Object.defineProperty(stable, "extra", {get:function(){note("extra");return true;}});
  note(host.end(4));
  Object.freeze(stable); host.check0(); note(host.end(5));
  host.config = null; try { host.check0(); } catch(e) { note(e instanceof TypeError); }
  var mutable=Object.create(parent);
  mutable.active=false; mutable.extra=false; mutable.level=17;
  Object.defineProperty(mutable,"policy",{value:"yes",writable:true,configurable:true});
  var fresh=new C(mutable);
  note(fresh.current()); note(fresh.current());
  // Exercise live values and argument reads while both predicates remain false.
  mutable.level = 18; note(fresh.current());
  mutable.level = 17; note(fresh.current());
  note(fresh.send()); mutable.policy="never"; note(fresh.send());
  mutable.policy="yes"; note(fresh.send()); Object.defineProperty(mutable,"policy",{value:"never"}); note(fresh.send());
  delete mutable.policy; Object.defineProperty(parent,"policy",{value:"yes"}); note(fresh.send());
  Object.defineProperty(mutable,"policy",{get:function() {
    note("argument"); fresh.accept=function(flag){note("new");return !flag;};
    fresh.config={active:false, extra:false, level:21, policy:"yes"};
    note(fresh.current()); return "never";
  }});
  // The earlier method lookup must survive re-entry while evaluating its argument.
  note(fresh.send()); note(fresh.send()); fresh.config=mutable;
  mutable.level=18; note(fresh.current());
  delete mutable.level; note(fresh.current());
  var rebound={active:false, extra:false, level:19};
  fresh.config=rebound; note(fresh.current()); note(fresh.current());
  Object.defineProperty(rebound,"level",{get:function(){note("value-get");return 20;}});
  note(fresh.current());
  var inherited = new C(child);
  delete inherited.config;
  C.prototype.config = {active:false,level:109};
  inherited.check0(); inherited.check0();
  Object.defineProperty(C.prototype, "config", {configurable:true,get:function() {
    note("inherited-root"); host.config = child; host.check1(); return stable;
  }});
  inherited.check0(); delete C.prototype.config;
  function callback(self) { note("called"); note(self.config.level); self.config.notify = null; }
  function options(v, notify) {
    var o = Object.create({notify:callback});
    o.active=false; o.extra=false; o.level=v; o.notify=notify;
    return o;
  }
  var a=options(31,null), b=options(32,false);
  function warmed(o) {
    var instance=new C(o);
    instance.touch(); note(instance.current()); note(instance.current());
    instance.emit(); instance.emit(); instance.emit(); instance.emit();
    return instance;
  }
  var emitter=warmed(a);
  a.level=34; a.notify=callback; emitter.emit(); emitter.emit();
  emitter=warmed(b);
  delete b.notify; emitter.emit(); emitter.emit();
  var c=options(33,false);
  emitter=warmed(c);
  Object.defineProperty(c,"notify",{configurable:true,get:function(){
    note("leaf"); emitter.config=a; a.notify=callback; return callback;
  }});
  emitter.emit(); emitter.emit();
  var d=options(41,null);
  emitter=warmed(d);
  Object.defineProperty(emitter,"config",{configurable:true,get:function(){
    note("root"); delete this.config; this.config=b; b.notify=callback; a.notify=callback; return a;
  }});
  emitter.emit(); emitter.emit();
  var e=options(50,null), f=options(51,callback);
  emitter=warmed(e);
  emitter.config=f; emitter.emit(); emitter.emit();
`;

it("retains live nested own data across rehash and resumes at the leaf on mutations", async () => {
  const expected = runInNewContext(script + "\nout;");
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(emission));
    if (!mod) throw new Error("Missing compiled module");

    const hits = counter(mod, "hits"),
      misses = counter(mod, "misses");
    const readers = mod.functions.filter(
      (fn) => fn.name?.startsWith("__test_nested_field") || fn.name?.startsWith("__read_nested_field"),
    );
    expect(readers.length).toBeGreaterThanOrEqual(2);
    for (const fn of readers) {
      const first = fn.body[0];
      if (first?.op !== "block") throw Error("missing probe");
      first.body.splice(-1, 0, ...hits);
      fn.body.splice(1, 0, ...misses);
    }
    const grouped = counter(mod, "grouped");
    const bind = mod.functions.find((fn) => fn.name === "__bind_nested_fields");
    const refill = bind?.body[0];
    if (refill?.op !== "block") throw Error("missing nested refill");
    const writes = refill.body.filter((o) => o.op === "struct.set");
    const marker = writes.at(-1);
    if (!marker) throw Error("missing owner marker");
    const fast = counter(mod, "fast"),
      slow = counter(mod, "slow");
    const active = mod.globals.findIndex((g) => g.name === "checkedNestedView");
    expect(active).toBeGreaterThanOrEqual(0);
    let groups = 0;
    for (const fn of mod.functions)
      for (const op of fn.body) {
        if (
          op.op !== "block" ||
          op.body.at(-1)?.op !== "return" ||
          !op.body.some((o) => o.op === "global.get" && o.index === active)
        )
          continue;
        const test = op.body.find((o) => o.op === "if");
        if (test?.op !== "if") throw Error("missing group test");
        const fallback = test.else?.[0];
        if (fallback?.op !== "block") throw Error("missing group fallback");
        const fields = fallback.body.filter((o) => o.op === "struct.get" && o.typeIdx === marker.typeIdx);
        expect(fields).toHaveLength(4);
        expect(fields.some((o) => o.op === "struct.get" && o.fieldIdx === marker.fieldIdx)).toBe(true);
        test.then.unshift(...fast);
        fallback.body.unshift(...slow);
        op.body.splice(-1, 0, ...grouped);
        groups++;
      }
    expect(groups).toBeGreaterThan(0);
    const values = counter(mod, "values");
    const checkedArgument = counter(mod, "checkedArgument");
    const retiredArgument = counter(mod, "retiredArgument");
    const knownFalse = counter(mod, "knownFalse");
    const checkAgain = counter(mod, "checkAgain");
    const inlineHits = counter(mod, "inlineHits"),
      inlineMisses = counter(mod, "inlineMisses");
    const cold = mod.functions.flatMap((fn, i) => (fn.name?.startsWith("__module_cold_chunk_nested_") ? [i] : []));
    const callsCold = (op: Instr | undefined) =>
      op?.op === "call" && cold.includes(physicalFunctionIndex(mod, op.funcIdx));
    let inlined = 0;
    for (const fn of mod.functions)
      walkInstructionDag(fn.body, (op) => {
        if (
          op.op === "if" &&
          op.then.at(-1)?.op === "i32.eqz" &&
          op.then.at(-2)?.op === "i32.and" &&
          op.then.some((o) => o.op === "struct.get" && o.typeIdx === marker.typeIdx)
        )
          op.then.push({
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [...checkedArgument, { op: "i32.const", value: 1 }],
            else: [...retiredArgument, { op: "i32.const", value: 0 }],
          });
        if (
          op.op === "if" &&
          op.then.some((o) => o.op === "struct.get" && o.typeIdx === marker.typeIdx) &&
          op.else?.some((o) => o.op === "block" && callsCold(o.body.at(-1)))
        ) {
          const result = op.then.at(-1);
          if (result?.op === "i32.const" && result.value === 0) {
            op.then.unshift(...knownFalse);
            op.else.unshift(...checkAgain);
          } else op.then.unshift(...values);
        }
        if (op.op !== "block" || !callsCold(op.body.at(-1))) return;
        const probe = op.body[0];
        if (probe?.op !== "block") return;
        const last = probe.body.at(-1);
        if (last?.op !== "br" || last.depth !== 1) return;
        expect(
          probe.body.some(
            (i) => i.op === "struct.get" && i.typeIdx === marker.typeIdx && i.fieldIdx === marker.fieldIdx,
          ),
        ).toBe(true);
        probe.body.splice(-1, 0, ...inlineHits);
        op.body.splice(1, 0, ...inlineMisses);
        inlined++;
      });
    expect(inlined).toBeGreaterThan(0);
    const mask = mod.globals.findIndex((g) => g.name === "checkedNestedPredicates");
    expect(mask).toBeGreaterThanOrEqual(0);
    const optionalHits = counter(mod, "optionalHits"),
      optionalMisses = counter(mod, "optionalMisses");
    const index = mod.globals.length;
    counter(mod, "optionalTrace");
    const record = (value: number): Instr[] => [
      { op: "global.get", index },
      { op: "i32.const", value: 1 },
      { op: "i32.shl" },
      { op: "i32.const", value },
      { op: "i32.or" },
      { op: "global.set", index },
    ];
    const visited = new Set<Instr[]>();
    const countChecks = (ops: Instr[]) => {
      if (visited.has(ops)) return;
      visited.add(ops);
      for (const [i, op] of ops.entries()) {
        const load = ops[i - 4];
        if (op.op === "if" && load?.op === "global.get" && load.index === mask && op.else) {
          op.then.unshift(...optionalHits, ...record(1));
          op.else.unshift(...optionalMisses, ...record(0));
        }
        walkChildren(op, countChecks);
      }
    };
    for (const fn of mod.functions) countChecks(fn.body);
    const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const exports = new WebAssembly.Instance(wasm).exports;
    (exports.__module_init as () => void)();
    // A cold binding, three warm hits and two post-mutation misses per case.
    const trace = (exports.optionalTrace as WebAssembly.Global).value as number;
    expect(trace.toString(2).padStart(30, "0")).toBe("011100".repeat(5));
    expect((exports.optionalHits as WebAssembly.Global).value).toBe(15);
    expect((exports.optionalMisses as WebAssembly.Global).value).toBe(15);
    expect((exports.values as WebAssembly.Global).value).toBeGreaterThanOrEqual(3);
    expect((exports.checkedArgument as WebAssembly.Global).value).toBeGreaterThanOrEqual(2);
    expect((exports.retiredArgument as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.knownFalse as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.checkAgain as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.fast as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.slow as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.grouped as WebAssembly.Global).value).toBe(2);
    expect((exports.inlineHits as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.inlineMisses as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.hits as WebAssembly.Global).value).toBeGreaterThan(0);
    expect((exports.misses as WebAssembly.Global).value).toBeGreaterThan(0);
  } finally {
    emission.mockRestore();
  }
}, 120_000);
