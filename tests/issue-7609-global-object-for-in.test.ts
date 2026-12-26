// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  runnerOptions,
  runPrepared,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const probes = {
  declared: 'function declA(){} function declB(){} var out=""; var declZ; for (var k in this) out+=k+",";',
  inherited:
    'var out=""; Object.prototype.parentOnly=1; Object.prototype.NaN=1; Object.prototype.parseInt=1; for(var k in this)out+=k+",";',
  declaredShadow:
    'var out=""; var own; Object.prototype.own=1; Object.prototype.later=2; for(var k in this)out+=k+",";',
  deletedInherited:
    'var out=""; Object.prototype.p=1; Object.prototype.q=2; for(var k in this){if(k==="p")delete Object.prototype.q;out+=k+",";}',
  helper: 'function collect(obj){var keys="";for(var k in obj)keys+=k+",";return keys;}var out=collect(this);',
  // A var that names one of the realm's globals leaves its property as it is: not enumerable.
  declaredIntrinsic: 'var parseInt; var out=""; for(var k in this)out+=k+",";',
  // Properties a write creates follow the declarations, in creation order; a deleted one is gone.
  created: 'var out=""; this.userAdded=1; later=2; made=3; delete made; for(var k in this)out+=k+",";',
  // A declared or hidden key is present, any other is inherited or absent.
  // A host-only name is no property of the standalone global object; a realm global like `console` is a hidden one.
  hostNames:
    'var out=""; var print; Object.prototype.window=1; Object.prototype.console=1; for(var k in this)out+=k+",";',
  // (#9394) Node lists the realm's global before the declared names, this realm after them.
  reconfigured:
    'var names=[]; Object.defineProperty(this,"parseInt",{enumerable:true}); for(var k in this)names.push(k); var out=names.sort().join();',
  hasAndRead:
    'var out=""; Object.prototype.p=1; var r=("parseInt" in this)+","+("out" in this)+","+("zz" in this)+","+this.p; for(var k in this)out+=k+","; out+=r;',
};

describe("enumerating the standalone Script global object", () => {
  for (const [name, program] of Object.entries(probes)) {
    it(
      name,
      async () => {
        await agreesWithNode(program, true, runnerOptions(), scriptRealmOut);
      },
      120_000,
    );
  }

  it("installs an ordinary global's functions before its vars, including an unused var", async () => {
    // ECMA-262 GlobalDeclarationInstantiation installs functionsToInitialize before declaredVarNames.
    const program = 'var out="";function f0(){}var z;function f1(){}for(var k in this)out+=k+",";';
    expect(await runPrepared(program + 'if(out!=="f0,f1,out,z,k,")throw 1;', runnerOptions())).toBe("returned");
    expect(await runPrepared(program + 'if(out==="f0,f1,out,z,k,")throw 1;', runnerOptions())).toBe("threw");
  }, 120_000);

  it("installs an Annex B block function's binding first", async () => {
    // ECMA-262 GlobalDeclarationInstantiation creates it before functionsToInitialize; node lists it last.
    const program = 'var out="";if(true){function fresh(){}}function f(){}for(var k in this)out+=k+",";';
    expect(await runPrepared(program + 'if(out!=="fresh,f,out,k,")throw 1;', runnerOptions())).toBe("returned");
    expect(await runPrepared(program + 'if(out==="fresh,f,out,k,")throw 1;', runnerOptions())).toBe("threw");
  }, 120_000);

  it("keeps top-level this undefined in an explicit Module goal", async () => {
    const source = 'function f(){} var out="";for(var k in this)out+=k+",";';
    const module = { ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true };
    expect(await runPrepared(source + 'if(out!=="")throw 1;', module)).toBe("returned");
    expect(await runPrepared(source + 'if(out==="")throw 1;', module)).toBe("threw");
  }, 120_000);

  it("reports a catchable TypeError when a dynamic callee is the global object", async () => {
    const program =
      'function id(x){return x;} var yes=id(function(){return 1;}); yes(); var value=id(this); var out=""; try{value()}catch(e){out=e.name;} for(var k in this){}';
    await agreesWithNode(program, true, runnerOptions(), scriptRealmOut);
  }, 120_000);

  // Node lists `globalThis` before the declared names; the program lists it after them, so the row asks for the name only.
  it("(#9199) lists globalThis once it is enumerable", async () => {
    const program =
      'Object.defineProperty(this,"globalThis",{enumerable:true}); var out=""; for(var k in this)if(k==="globalThis")out+=k;';
    await agreesWithNode(program, true, runnerOptions(), scriptRealmOut);
  }, 120_000);

  const unproved = {
    // (#9011, #9394) The keys are listed; the symbols alone are not.
    ownSymbols: "for(var k in this) {} Object.getOwnPropertySymbols(this);",
    derivedFromGlobal: "var obj=Object.create(this); for(var k in obj) {}",
    // An array index would precede the declared keys, and a global object reached as a prototype is not walked.
    indexOnGlobal: "this[0]=1; for(var k in this) {}",
  };
  for (const [name, program] of Object.entries(unproved)) {
    it(
      name,
      async () => {
        await abortsAtRunTime(program, runnerOptions(), undefined, (script) => runInNewContext(script, {}));
      },
      120_000,
    );
  }
});
