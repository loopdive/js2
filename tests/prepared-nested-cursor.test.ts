// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import * as emitter from "../src/emit/binary.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";

it("reuses live nested descriptors in native dispatch and probes again after a miss", async () => {
  // Each nested read must remain reachable for the receiver layout to be selected.
  const warm = Array.from({ length: 10 }, (_, i) => "s.warm" + i + "();").join("");
  const source =
    scanner.replace("methods.word = function() {", 'methods.word = function() { if (this.input === "az") return;') +
    Array.from({ length: 132 }, (_, i) => "methods.f" + i + " = " + i + ";").join("\n") +
    "function read(x){return x.foo;} read(new Number(1)); read(new Boolean(false)); read(new String('s'));" +
    Array.from(
      { length: 10 },
      (_, i) =>
        "methods.warm" + i + " = function(){ if(this.options.locations) this.trace++; return this.options.version; };",
    ).join("\n") +
    `
 methods.probe=function(){return this.options.version >= 6;};
 function mutate(alias, key, value) { alias[key] = value; }
 function exercise(row) {
   /** @type {any} */ var s=new Scanner();
   // Reflection keeps the receiver on the ordinary object path.
   if(Object.getOwnPropertyDescriptor(s,"options").value !== s.options) throw 77;
   if(row===21){s.options.version=-1073741824;s.options.locations=null;}
   if(row!==9){${warm}}else s.input="az";
   var alias=s.options;
   if(row===1)alias.locations=true;
   if(row===2)Object.defineProperty(alias,"version",{get:function(){s.trace+=2; return 6;}});
   if(row===3){var other=new Scanner();other.options.locations=true;s.options=other.options;}
   if(row===4){delete alias.locations;alias.locations=true;}
   if(row===5)Object.defineProperty(alias,"locations",{get:function(){s.trace++;s.options=alias;return true;}});
   if(row===6){for(var i=0;i<60;i++)alias["expand"+i]=+i;}
   if(row===7)Object.freeze(alias);
   if(row===8){delete alias.version;Object.defineProperty(alias,"version",{get:function(){s.trace+=5;return 6;}});}
   if(row===10)alias.version=4;
   if(row===11)mutate(alias,"version",4.5);
   if(row===12)mutate(alias,"version",null);
   if(row===13)Object.defineProperty(alias,"version",{get:function(){s.trace++;return 6;}});
   if(row===14) {
     var nested=new Scanner();
     nested.options.version=3;
     nested.warm0();
     nested.next();
   }
   if(row===15) {
     var calls = 0;
     s.context.override = function() {
       mutate(alias,"version",4);
       calls++;
       s.context.override = null;
       s.next();
     };
   }
   if(row===17)mutate(alias,"version",-1);
   if(row===18) {
     delete alias.version;
     Object.setPrototypeOf(alias,{version:3});
   }
   if(row===19)mutate(alias,"version",1073741824);
   if(row===20) {
     s.context.override = function() {
       Object.defineProperty(alias,"version",{get:function(){s.trace++;return 4;}});
       s.context.override = null;
       s.next();
     };
   }
   s.next();
   if(row===9||row===3||row===4){s.next();s.next();}
   if(row>=10) {
     var flag=s.probe() ? 1 : 0;
     return (+s.trace)*1000+flag*10+(row===15 ? calls : 0);
   }
   return (+s.trace)*1000+(+s.result)*10+(+s.start);
 }
 `;
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(
      source + "\nexport { exercise };",
      'import { exercise } from "./scanner.mjs"; export function test(row:number):number {return +exercise(row);}',
    );
    if (!result.success) throw Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(spy)!);
    expect(mod.functions.some((f) => f.name === "__bind_nested_fields")).toBe(true);
    const hits = counter(mod, "hits"),
      misses = counter(mod, "misses");
    const refill = mod.functions.findIndex((f) => f.name === "__bind_nested_fields");
    const refilled = counter(mod, "refilled"),
      sameOwner = counter(mod, "sameOwner"),
      newOwner = counter(mod, "newOwner");
    const bind = mod.functions[refill]!.body[0];
    if (bind?.op !== "block") throw Error("missing refill");
    const marker = bind.body.filter((o) => o.op === "struct.set").at(-1);
    if (!marker) throw Error("missing marker");
    expect(bind.body.some((o) => o.op === "struct.new")).toBe(false);
    const ownerCast = bind.body[bind.body.indexOf(marker) - 1];
    if (ownerCast?.op !== "ref.cast") throw Error("missing typed owner");
    const clear = mod.functions.find((f) => f.name === "__receiver_fields_clear");
    if (!clear) throw Error("missing view clear");
    const retired = clear.body.findIndex((op) => {
      if (op.op !== "call") return false;
      const write = mod.functions[physicalFunctionIndex(mod, op.funcIdx)]!.body.at(-1);
      return write?.op === "struct.set" && write.typeIdx === marker.typeIdx && write.fieldIdx === marker.fieldIdx;
    });
    const word = mod.globals.findIndex((g) => g.name === "checkedNestedInteger");
    expect(word).toBeGreaterThan(-1);
    const forwards = counter(mod, "forwards");
    for (const fn of mod.functions)
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "if" || !op.then.some((x) => x.op === "global.get" && x.index === word)) return;
        expect(op.then.some((x) => x.op === "ref.test" || x.op === "i31.get_s")).toBe(false);
        op.then.unshift(...forwards);
      });

    expect(clear.body[retired - 1]).toMatchObject({ op: "ref.null", typeIdx: ownerCast.typeIdx });
    bind.body.splice(-1, 0, ...refilled);
    let groups = 0;
    for (const fn of mod.functions) {
      if (!fn.name.includes("try-ascii-token-region")) continue;
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "loop") return;
        const test = op.body.at(-1);
        if (test?.op !== "if" || !test.then.some((o) => o.op === "call" && o.funcIdx === refill)) return;
        const eq = op.body.findIndex((o) => o.op === "ref.eq");
        const owner = op.body.slice(0, eq + 1);
        expect(
          owner.some((o) => o.op === "struct.get" && o.typeIdx === marker.typeIdx && o.fieldIdx === marker.fieldIdx),
        ).toBe(true);
        expect(owner.at(-2)).toMatchObject({ op: "struct.get", typeIdx: marker.typeIdx, fieldIdx: marker.fieldIdx });
        expect(op.body.filter((o) => o.op === "struct.get" && o.typeIdx === marker.typeIdx)).toHaveLength(3);
        expect(
          owner.every(
            (o) =>
              o.op === "local.get" ||
              o.op === "ref.as_non_null" ||
              o.op === "struct.get" ||
              o.op === "ref.cast_null" ||
              o.op === "ref.eq",
          ),
        ).toBe(true);
        op.body.unshift(...owner, { op: "if", blockType: { kind: "empty" }, then: sameOwner, else: newOwner });
        test.then.unshift(...misses);
        test.else = [...hits, ...(test.else ?? [])];
        groups++;
      });
    }
    expect(groups).toBeGreaterThan(0);
    const module = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    for (let row = 0; row < 22; row++) {
      const { exports } = new WebAssembly.Instance(module);
      (exports.__module_init as () => void)();
      expect((exports.test as (row: number) => number)(row), "row " + row).toBe(
        runInNewContext(source + "\nexercise(" + row + ");"),
      );
      const count = (name: string) => Number((exports[name] as WebAssembly.Global).value);
      if (row === 16 || row === 21) expect(count("forwards")).toBe(1);
      if (row === 10 || row === 14 || row === 15) expect(count("forwards")).toBe(0);
      if (row === 9) {
        expect(count("newOwner")).toBe(1);
        expect(count("refilled")).toBe(1);
        expect(count("misses")).toBe(1);
      }
      if (row === 0 || row === 6 || row === 16) {
        // An active view skips both data checks and the retry loop.
        expect(count("refilled")).toBe(1);
        expect(count("hits")).toBe(0);
        expect(count("misses")).toBe(0);
        expect(count("sameOwner")).toBe(0);
      }
      if (row === 3 || row === 4 || row === 9) {
        expect(count("hits")).toBe(3);
        expect(count("refilled")).toBeGreaterThan(0);
        expect(count("sameOwner")).toBeGreaterThanOrEqual(3);
        if (row !== 4) expect(count("newOwner")).toBeGreaterThan(0);
      }
      // Frozen objects fail the ordinary-flags guard before either nested lookup.
      if (row === 7) expect(count("hits") + count("misses")).toBe(0);
      if (row === 2 || row === 5 || row === 8) {
        expect(count("hits")).toBe(0);
        expect(count("misses")).toBe(2);
      }
    }
  } finally {
    spy.mockRestore();
  }
}, 60000);
