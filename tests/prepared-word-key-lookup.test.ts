// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";

it("rechecks the actual subject, table and descriptor on computed word reads", async () => {
  const subject =
    scanner +
    `
methods.checkMethods = function() {
      return this.current && this.unit && this.dispatch && this.skip && this.other && this.input && this.options && this.context && this.next && this.finish && this.word;
    };
    ${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
var names={case:2,else:3,foo:4,bar:5};
var trace=0;
function lookup(re, table, word) { if (re.test(word)) return table[word]; return -1; }
export function checked(row) {
  var scan=new Scanner(); if(!scan.checkMethods()) throw 77; scan.next();
  var re=/^(?:case|else|foo|bar)$/;
  for(var i=0;i<3;i++) lookup(re,names,"case");
  var key="!case;".slice(1,5);
  if(row===1) names.case=19;
  if(row===2) Object.defineProperty(names,"case",{get:function(){trace++;return 10;}});
  if(row===3){delete names.case;Object.setPrototypeOf(names,{case:11});}
  if(row===4) re.test=function(){trace++;names.case=22;return true;};
  if(row===5) re.test=function(){trace++;return false;};
  if(row===6){key={toString:function(){trace++;return "else";}};re.test=function(){trace++;return true;};}
  if(row===7){key="xπ";names[key]=31;re.test=function(){return true;};}
  if(row===8){for(var j=0;j<90;j++)names["s"+j]=j;}
  if(row===9){names.case=null;}
  if(row===10){key="bar";}
  // "key50" and "case" agree in the eight low bits of the property hash.
  if(row===11){names.key50=43;key="key50";re.test=function(){return true;};}
  if(row===12){key="";names[key]=17;re.test=function(){return true;};}
  if(row===13){re.test=function(){Object.defineProperty(names,"case",{get:function(){trace++;return 13;}});return true;};}
  if(row===14){re.test=function(){delete names.case;Object.setPrototypeOf(names,{get case(){trace++;return 16;}});return true;};}
  return +(lookup(re,names,key)+trace*100);
}
`;
  const result = await compileFixture(
    subject,
    'import {checked} from "./scanner.mjs"; export function probe(row:number):number{return +checked(row);}',
  );
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  const wasm = new WebAssembly.Module(result.binary as BufferSource);
  for (let row = 0; row < 15; row++) {
    const expected = runInNewContext(
      '"use strict";\n' + subject.replace("export function", "function") + "\nchecked(" + row + ")",
    );
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports.probe as (row: number) => number)(row), "row " + row).toBe(expected);
  }
}, 60000);
