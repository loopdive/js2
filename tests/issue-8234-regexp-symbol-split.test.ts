// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, freshRealmOut } from "./helpers/prepared-node-agreement.js";

it("splits with a private sticky matcher, captures and a live limit without changing lastIndex", async () => {
  await agreesWithNode(
    `
    var rx = /(b)/g, split = RegExp.prototype[Symbol.split];
    rx.lastIndex = 5;
    var parts = split.call(rx,"abcbd",3);
    var out = [split.name,split.length,rx.lastIndex,parts.length,parts[0],parts[1],parts[2]].join("|");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("coerces the subject before constructor and species lookup and checks invalid receivers first", async () => {
  await agreesWithNode(
    `
    var trace = "", split = RegExp.prototype[Symbol.split];
    var text = {toString:function(){trace+="S";return "abc";}};
    var holder = {};
    Object.defineProperty(holder,Symbol.species,{get:function(){trace+="P";throw 42;}});
    var obj = {get constructor(){trace+="C";return holder;}};
    try {split.call(1,text);} catch(e){ trace+=e instanceof TypeError ? "T":"!"; }
    try {split.call(obj,text);} catch(e){trace+=String(e);}
    var out=trace;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("uses a replacement protocol and refuses an unproven private matcher after mutation", async () => {
  await agreesWithNode(
    `
    var p=RegExp.prototype,k=Symbol.split,split=p[k],rx=/b/;
    var parts=split.call(rx,"abc");
    p[k]=function(text){return this===rx ? text : "wrong";};
    var out=rx[k]("replaced")+"|"+parts.length+"|"+parts[1];
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
  // Every prototype write currently invalidates the private matcher guard.
  await abortsAtRunTime(
    `
    var p=RegExp.prototype,k=Symbol.split,split=p[k],rx=/b/;
    p[k]=function(){return "replaced";};
    var parts=split.call(rx,"abc");
    var out=parts[1];
  `,
    { ...runnerOptions(), deferTopLevelInit: true },
    "RegExp.prototype[Symbol.split] on a RegExp with an own property besides lastIndex",
    freshRealmOut,
  );
}, 180000);
