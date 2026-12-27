// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4376 the order of the reactions of promises", () => {
  itAnswersAsNode([
    [
      "a function of the program named notify",
      `export function notify():void {}
    export function register():void { Promise.resolve(42).then(value => value); }`,
      { notify: [], register: [] },
    ],
    [
      "the reactions of one fulfilled promise",
      `let log=0;
let settle:any;
const p=new Promise((resolve,reject) => { settle=resolve; });
export function register():void {
  p.then(() => { log=log*10+1; });
  p.then(() => { log=log*10+2; });
  p.then(() => { log=log*10+3; });
}
export function complete():void { settle(42); }
export function observed():number { return log; }`,
      { register: [], complete: [], observed: [] },
    ],
    [
      "the reactions of one rejected promise",
      `let log=0;
let settle:any;
const p=new Promise((resolve,reject) => { settle=reject; });
export function register():void {
  p.catch(() => { log=log*10+1; });
  p.catch(() => { log=log*10+2; });
  p.catch(() => { log=log*10+3; });
}
export function complete():void { settle(42); }
export function observed():number { return log; }`,
      { register: [], complete: [], observed: [] },
    ],
    [
      "a chain of reactions",
      `let log=0;
export function register() {
  return Promise.resolve(42).then(v => { log=log*10+1; return v; })
    .then(v => { log=log*10+2; return v; })
    .then(v => { log=log*10+3; return log; });
}
export function observed():number { return log; }`,
      { register: [], observed: [] },
    ],
    [
      "many promises at once",
      `let count=0;
export function register():void {
  for(let i=0;i<300;i++) Promise.resolve(42).then(() => { count++; });
}
export function observed():number { return count; }`,
      { register: [], observed: [] },
    ],
  ]);
});
