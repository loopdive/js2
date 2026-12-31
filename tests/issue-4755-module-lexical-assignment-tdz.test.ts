// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #4755 — the transitional direct frontend must perform PutValue's module-
 * lexical TDZ check after evaluating the assignment value, including the
 * already-live object/array destructuring sinks. Every runtime row deliberately
 * pins `experimentalIR: false` in both WasmGC lanes so an IR-owned body cannot
 * hide a legacy-body failure.
 */
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4755 ", () => {
  itAnswersAsNode([
    [
      "runs the exact class-setter prerequisite and catches a real ReferenceError",
      `function trigger(): void {
  const C = class {
    set value(next) {
      target = next;
    }
  };
  new C().value = 42;
}

var verdict: number = 0;
try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;

export function run(): number {
  return verdict;
}`,
      {},
    ],
    [
      "evaluates the setter RHS once before PutValue and stops at the TDZ throw",
      `var setterCalls: number = 0;
var rhsCalls: number = 0;
var afterAssignment: number = 0;
var verdict: number = 0;

function rhs(next: any): any {
  rhsCalls += 1;
  return next;
}
function trigger(): void {
  const C = class {
    set value(next) {
      setterCalls += 1;
      target = rhs(next);
      afterAssignment = 1;
    }
  };
  new C().value = 42;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (setterCalls === 1) score += 2;
  if (rhsCalls === 1) score += 4;
  if (afterAssignment === 0) score += 8;
  if (storageClean === 1) score += 16;
  return score;
}`,
      {},
    ],
    [
      "allows the same ambiguous setter write after the lexical is initialized",
      `var setterCalls: number = 0;
var afterAssignment: number = 0;
function trigger(): void {
  const C = class {
    set value(next) {
      setterCalls += 1;
      target = next;
      afterAssignment = 1;
    }
  };
  new C().value = 42;
}

let target: any;
trigger();
var stored: number = target === 42 ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (setterCalls === 1) score += 1;
  if (stored === 1) score += 2;
  if (afterAssignment === 1) score += 4;
  return score;
}`,
      {},
    ],
    [
      "keeps a present value-cell write off the uninitialized module lexical",
      `var rhsCalls: number = 0;
var afterAssignment: number = 0;
var verdict: number = 0;
var observed: any = 0;

function join(parts: string[]): string {
  var out = "";
  for (var i = 0; i < parts.length; i += 1) out = out + parts[i];
  return out;
}
function rhs(): any {
  rhsCalls += 1;
  return 41;
}
function trigger(): any {
  eval(join(["install-", "target"]));
  target = rhs();
  afterAssignment = 1;
  return target;
}

try {
  observed = trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (rhsCalls === 1) score += 1;
  if (verdict === 0) score += 2;
  if (observed === 41) score += 4;
  if (afterAssignment === 1) score += 8;
  if (storageClean === 1) score += 16;
  return score;
}`,
      {},
    ],
    [
      "evaluates a value-cell miss RHS once before the guarded module-lexical throw",
      `var rhsCalls: number = 0;
var afterAssignment: number = 0;
var verdict: number = 0;
var observed: any = 0;

function join(parts: string[]): string {
  var out = "";
  for (var i = 0; i < parts.length; i += 1) out = out + parts[i];
  return out;
}
function rhs(): any {
  rhsCalls += 1;
  return 41;
}
function trigger(): any {
  eval(join(["leave-", "empty"]));
  target = rhs();
  afterAssignment = 1;
  return target;
}

try {
  observed = trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (rhsCalls === 1) score += 1;
  if (verdict === 1) score += 2;
  if (observed === 0) score += 4;
  if (afterAssignment === 0) score += 8;
  if (storageClean === 1) score += 16;
  return score;
}`,
      {},
    ],
    [
      "'typed object / plain identifier target'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function firstValue(): number {
    firstWork += 1;
    return 41;
  }
  function makeValue(): { first: number; second: number } {
    rhsCalls += 1;
    return { first: firstValue(), second: 99 };
  }


function trigger(): void {
  ({ first: target, second: later } = makeValue());
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 0) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'typed object / defaulted identifier t…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function makeValue(): { first: any; second: number } {
    rhsCalls += 1;
    firstWork += 1;
    return { first: undefined, second: 99 };
  }


function trigger(): void {
  ({ first: target = defaultValue(), second: later } = makeValue());
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 1) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'any externref object / plain identifi…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function makeValue(): any {
    rhsCalls += 1;
    return {
      get first(): any { firstWork += 1; return 41; },
      get second(): any { laterReads += 1; return 99; }
    } as any;
  }


function trigger(): void {
  ({ first: target, second: later } = makeValue());
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 0) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'any externref object / defaulted iden…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function makeValue(): any {
    rhsCalls += 1;
    return {
      get first(): any { firstWork += 1; return undefined; },
      get second(): any { laterReads += 1; return 99; }
    } as any;
  }


function trigger(): void {
  ({ first: target = defaultValue(), second: later } = makeValue());
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 1) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'typed tuple array / plain identifier …'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function firstValue(): number {
    firstWork += 1;
    return 41;
  }
  function makeValue(): [number, number] {
    rhsCalls += 1;
    return [firstValue(), 99];
  }


function trigger(): void {
  [target, later] = makeValue();
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 0) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'typed tuple array / defaulted identif…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function makeValue(): [any, number] {
    rhsCalls += 1;
    firstWork += 1;
    return [undefined, 99];
  }


function trigger(): void {
  [target = defaultValue(), later] = makeValue();
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 1) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'any externref array / plain identifie…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function firstValue(): number {
    firstWork += 1;
    return 41;
  }
  function makeValue(): any {
    rhsCalls += 1;
    return [firstValue(), 99] as any;
  }


function trigger(): void {
  [target, later] = makeValue();
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 0) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "'any externref array / defaulted ident…'",
      `var rhsCalls: number = 0;
var firstWork: number = 0;
var laterReads: number = 0;
var defaultCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

function defaultValue(): any {
  defaultCalls += 1;
  return 41;
}

  function makeValue(): any {
    rhsCalls += 1;
    firstWork += 1;
    return [undefined, 99] as any;
  }


function trigger(): void {
  [target = defaultValue(), later] = makeValue();
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (firstWork === 1) score += 4;
  if (defaultCalls === 1) score += 8;
  if (laterReads === 0) score += 16;
  if (later === 7) score += 32;
  if (afterAssignment === 0) score += 64;
  if (storageClean === 1) score += 128;
  return score;
}`,
      {},
    ],
    [
      "drives an isolated Array.prototype[@@iterator] override before the first target guard",
      `var rhsCalls: number = 0;
var iteratorCalls: number = 0;
var later: any = 7;
var afterAssignment: number = 0;
var verdict: number = 0;

Array.prototype[Symbol.iterator] = function* () {
  iteratorCalls += 1;
  yield 41;
  yield 99;
};

function makeValue(): number[] {
  rhsCalls += 1;
  return [1, 2];
}
function trigger(): void {
  [target, later] = makeValue();
  afterAssignment = 1;
}

try {
  trigger();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: any;
var storageClean: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (iteratorCalls === 1) score += 4;
  if (later === 7) score += 16;
  if (afterAssignment === 0) score += 32;
  if (storageClean === 1) score += 64;
  return score;
}`,
      {},
    ],
    [
      "keeps same-named parameter and local writes off the module lexical",
      `function writeParameter(target: any): any {
  target = 17;
  return target;
}
function writeLocal(): any {
  let target: any = 3;
  target = 23;
  return target;
}

var parameterResult: any = writeParameter(0);
var localResult: any = writeLocal();
let target: any;
var moduleUntouched: number = target === undefined ? 1 : 0;

export function run(): number {
  var score: number = 0;
  if (parameterResult === 17) score += 1;
  if (localResult === 23) score += 2;
  if (moduleUntouched === 1) score += 4;
  return score;
}`,
      {},
    ],
    [
      "does not attach a foreign lexical's guard to a same-spelled import binding",
      {
        "./entry.ts": `import "./lexical";
import { providerValue as target } from "./provider";
export function writeImported4755(): number {
  target = 9;
  return 1;
}`,
        "./lexical.ts": "export let target: number;",
        "./provider.ts": "export var providerValue: number = 3;",
      },
      {},
    ],
    [
      "does not attach a lexical guard to a same-spelled var in another source",
      {
        "./entry.ts": `import "./lexical";
export { writeForeign4755 } from "./foreign";`,
        "./lexical.ts": "export let target: number;",
        "./foreign.ts": `var target: number = 3;
export function writeForeign4755(): number {
  target = 9;
  return 1;
}`,
      },
      {},
    ],
    [
      "keeps a genuinely unresolvable collision on the strict GlobalEnvironmentRecord route",
      {
        "./entry.ts": `import { lexicalStorageClean4755 } from "./lexical";
var rhsCalls: number = 0;
var afterAssignment: number = 0;

function rhs(): any { rhsCalls += 1; return 41; }
function trigger(): void {
  "use strict";
  genuinelyUnresolvable4755 = rhs();
  afterAssignment = 1;
}

export function run(): number {
  var verdict: number = 0;
  try { trigger(); }
  catch (error) { verdict = error instanceof ReferenceError ? 1 : 2; }
  var score: number = 0;
  if (verdict === 1) score += 1;
  if (rhsCalls === 1) score += 2;
  if (afterAssignment === 0) score += 4;
  if (lexicalStorageClean4755() === 1) score += 8;
  if (!("genuinelyUnresolvable4755" in globalThis)) score += 16;
  return score;
}`,
        "./lexical.ts": `export let genuinelyUnresolvable4755: number = -7;
export function lexicalStorageClean4755(): number {
  return genuinelyUnresolvable4755 === -7 ? 1 : 0;
}`,
      },
      {},
    ],
    [
      "re-resolves a shifted module-global index after emitting a real TDZ guard",
      `let preceding: number = 9;
let target: number = 0;
function updateInFinally(): number {
  try { return 1; }
  finally { target = target * 10 + 3; }
}
export function run(): number {
  return updateInFinally() * 1000 + target;
}`,
      {},
    ],
    [
      "keeps the live provider but makes initialized-let and var writes ReferenceError-neutral",
      `var rhsCalls: number = 0;
var verdict: number = 0;
function rhs(): number { rhsCalls += 1; return 42; }
try {
  target = rhs();
} catch (error) {
  verdict = error instanceof ReferenceError ? 1 : 2;
}
let target: number;
export function run(): number { return verdict * 10 + rhsCalls; }`,
      {},
    ],
    [
      "keeps the live provider but makes initialized-let and var writes ReferenceError-neutral (2)",
      `var observed: number = 0;
let target: number = 1;
target = 42;
observed = target;
export function run(): number { return observed; }`,
      {},
    ],
    [
      "keeps the live provider but makes initialized-let and var writes ReferenceError-neutral (3)",
      `var observed: number = 0;
var target: number = 1;
target = 42;
observed = target;
export function run(): number { return observed; }`,
      {},
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "keeps a HasBinding hit on the object without consulting the uninitialized module lexical": `var rhsCalls = 0;
var afterAssignment = 0;
var verdict = 0;
var scope = { target: 5, marker: 7 };
function rhs() {
    rhsCalls += 1;
    return 41;
}
function trigger(dynamicScope) {
    with (dynamicScope) {
        target = rhs();
        afterAssignment = 1;
    }
}
try {
    trigger(scope);
}
catch (error) {
    verdict = error instanceof ReferenceError ? 1 : 2;
}
let target;
var storageClean = target === undefined ? 1 : 0;
function run() {
    var score = 0;
    if (rhsCalls === 1)
        score += 1;
    if (verdict === 0)
        score += 2;
    if (scope.target === 41)
        score += 4;
    if (afterAssignment === 1)
        score += 8;
    if (storageClean === 1)
        score += 16;
    if (scope.marker === 7)
        score += 32;
    return score;
}`,
  "evaluates the HasBinding miss RHS once before the guarded module-lexical throw": `var rhsCalls = 0;
var afterAssignment = 0;
var verdict = 0;
var scope = { marker: 7 };
function rhs() {
    rhsCalls += 1;
    return 41;
}
function trigger(dynamicScope) {
    with (dynamicScope) {
        target = rhs();
        afterAssignment = 1;
    }
}
try {
    trigger(scope);
}
catch (error) {
    verdict = error instanceof ReferenceError ? 1 : 2;
}
let target;
var storageClean = target === undefined ? 1 : 0;
function run() {
    var score = 0;
    if (rhsCalls === 1)
        score += 1;
    if (verdict === 1)
        score += 2;
    if (!("target" in scope))
        score += 4;
    if (afterAssignment === 0)
        score += 8;
    if (storageClean === 1)
        score += 16;
    if (scope.marker === 7)
        score += 32;
    return score;
}`,
};

describe("#4755  (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
