// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// The Vitest runner exposes an enumerable host-only gc. Compare with V8's fresh ordinary Script context.
function cleanRealmOut(body: string): string {
  const oracle =
    'const src=require("node:fs").readFileSync(0,"utf8");process.stdout.write(String(require("node:vm").runInNewContext(src)));';
  return execFileSync(process.execPath, ["--no-expose-gc", "-e", oracle], {
    input: body + "\n;out;",
    encoding: "utf8",
  });
}

const probes = {
  declared: 'function declA(){} function declB(){} var out=""; var declZ; for (var k in this) out+=k+",";',
  inherited:
    'var out=""; Object.prototype.parentOnly=1; Object.prototype.NaN=1; Object.prototype.parseInt=1; for(var k in this)out+=k+",";',
  declaredShadow:
    'var out=""; var own; Object.prototype.own=1; Object.prototype.later=2; for(var k in this)out+=k+",";',
  deletedInherited:
    'var out=""; Object.prototype.p=1; Object.prototype.q=2; for(var k in this){if(k==="p")delete Object.prototype.q;out+=k+",";}',
  helper: 'function collect(obj){var keys="";for(var k in obj)keys+=k+",";return keys;}var out=collect(this);',
};

describe("enumerating the sealed standalone Script global", () => {
  for (const [name, program] of Object.entries(probes)) {
    it(
      name,
      async () => {
        await agreesWithNode(program, true, runnerOptions(), cleanRealmOut);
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

  it("keeps top-level this undefined in an explicit Module goal", async () => {
    const source = 'function f(){} var out="";for(var k in this)out+=k+",";';
    const module = { ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true };
    expect(await runPrepared(source + 'if(out!=="")throw 1;', module)).toBe("returned");
    expect(await runPrepared(source + 'if(out==="")throw 1;', module)).toBe("threw");
  }, 120_000);

  it("reports a catchable TypeError when a dynamic callee is the global object", async () => {
    const program =
      'function id(x){return x;} var yes=id(function(){return 1;}); yes(); var value=id(this); var out=""; try{value()}catch(e){out=e.name;} for(var k in this){}';
    await agreesWithNode(program, true, runnerOptions(), cleanRealmOut);
  }, 120_000);

  const unproved = {
    allOwnKeys: "for(var k in this) {} Object.getOwnPropertyNames(this);",
    derivedFromGlobal: "var obj=Object.create(this); for(var k in obj) {}",
    ambiguousHostName: "Object.prototype.window=1; for(var k in this) {}",
    undeclaredHostConsole: "Object.prototype.console=1; for(var k in this) {}",
    declaredIntrinsic: "var parseInt; for(var k in this) {}",
    dynamicGlobalWrite: "this.userAdded=1; for(var k in this) {}",
    reconfigure: 'Object.defineProperty(this,"globalThis",{enumerable:true});for(var k in this){}',
    annexB: "if(true){function fresh(){}} for(var k in this) {}",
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
