// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8665) What the IR says about the indices of the element accesses of a program, and the same program without it.
import { NeutralEmitter } from "../../src/ir/backend/neutral-emitter.js";

/**
 * What `compile` answers, and how many of its element accesses claim to be in bounds and how many leave the test to the
 * backend. With `keepTests` the backend hears of no claim: a wrong one then traps on linear memory.
 */
export async function elementAccesses<T>(compile: () => Promise<T>, keepTests = false) {
  const { emitElemGet, emitElemSet } = NeutralEmitter.prototype;
  const accesses = { claimed: 0, tested: 0 };
  const heard = (inBounds: true | undefined): true | undefined => {
    accesses[inBounds ? "claimed" : "tested"]++;
    return keepTests ? undefined : inBounds;
  };
  NeutralEmitter.prototype.emitElemGet = function (layout, out, inBounds) {
    emitElemGet.call(this, layout, out, heard(inBounds));
  };
  NeutralEmitter.prototype.emitElemSet = function (layout, valueScratchLocal, out, inBounds) {
    emitElemSet.call(this, layout, valueScratchLocal, out, heard(inBounds));
  };
  try {
    return { result: await compile(), accesses };
  } finally {
    Object.assign(NeutralEmitter.prototype, { emitElemGet, emitElemSet });
  }
}
