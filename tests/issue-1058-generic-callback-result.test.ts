// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile, wrapExports } from "../src/index.js";

async function compileAndInstantiate(source: string) {
  const result = await compile(source, {
    fileName: "issue-1058-generic-callback-result.ts",
    platform: "node",
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const imports = result.importObject ?? {};
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  (imports as { __setInstance?: (value: WebAssembly.Instance) => void }).__setInstance?.(instance);
  return wrapExports(instance, { signatures: result.exportSignatures });
}

describe("#1058 boolean-first generic parser callback result", () => {
  it("materializes a stable nested function value on every conditional read path", async () => {
    const exports = await compileAndInstantiate(`
function apply(callback: () => number): number {
  return callback();
}

export function test(mode: number): number {
  let seed = 40;
  let result = 0;
  if (mode === 1) result = apply(named);
  if (mode === 2) result = apply(named);
  return result;

  function named(): number {
    return seed + 2;
  }
}
`);

    expect(exports.test(2)).toBe(42);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("keeps later scalar and TypeNode callback results behind the same local wrapper", async () => {
    const exports = await compileAndInstantiate(`
interface TypeNode {
  kind: number;
  detail: number;
}

let currentToken = 150;

interface Scanner {
  lookAhead<T>(callback: () => T): T;
  tryScan<T>(callback: () => T): T;
}

function createScanner(): Scanner {
  function scannerSpeculationHelper<T>(callback: () => T, isLookahead: boolean): T {
    const saveToken = currentToken;
    const result = callback();
    if (!result || isLookahead) currentToken = saveToken;
    return result;
  }

  function scannerLookAhead<T>(callback: () => T): T {
    return scannerSpeculationHelper(callback, true);
  }

  function scannerTryScan<T>(callback: () => T): T {
    return scannerSpeculationHelper(callback, false);
  }

  const scannerImpl = {
    lookAhead: scannerLookAhead,
    tryScan: scannerTryScan,
  };
  Object.defineProperty(scannerImpl, "__debugShowCurrentPositionInText", { value: 1 });
  return scannerImpl;
}

const scanner = createScanner();

function speculationHelper<T>(callback: () => T, isLookahead: boolean): T {
  const saveToken = currentToken;
  const result = isLookahead ? scanner.lookAhead(callback) : scanner.tryScan(callback);
  if (!result || isLookahead) currentToken = saveToken;
  return result;
}

function tryParse<T>(callback: () => T): T {
  return speculationHelper(callback, false);
}

function lookAhead<T>(callback: () => T): T {
  return speculationHelper(callback, true);
}

function isStartOfType(): boolean {
  return currentToken === 150;
}

function parseScalar(): number {
  return 42;
}

function parseKeywordAndNoDot(): TypeNode | undefined {
  const node: TypeNode = { kind: currentToken, detail: 42 };
  currentToken = 151;
  return currentToken === 25 ? undefined : node;
}

function fallback(): TypeNode {
  return { kind: 0, detail: 1 };
}

export function scalarCase(): number {
  const predicate = tryParse(() => lookAhead(isStartOfType));
  const scalar = tryParse(parseScalar);
  return (predicate ? 1000 : 0) + scalar;
}

export function referenceCase(): number {
  currentToken = 150;
  const predicate = tryParse(() => lookAhead(isStartOfType));
  const node = tryParse(parseKeywordAndNoDot) || fallback();
  return (predicate ? 1000 : 0) + node.kind + node.detail;
}
`);

    expect(exports.scalarCase()).toBe(1042);
    expect(exports.referenceCase()).toBe(1192);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("keeps a lifted two-layer parser helper result after a void call and unary scanner read", async () => {
    const exports = await compileAndInstantiate(`
interface TypeNode {
  kind: number;
  detail: number;
}

interface Scanner {
  lookAhead<T>(callback: () => T): T;
  tryScan<T>(callback: () => T): T;
  hasPrecedingLineBreak(): boolean;
}

function createScanner(): Scanner {
  function scannerSpeculationHelper<T>(callback: () => T, isLookahead: boolean): T {
    const result = callback();
    return result;
  }
  function scannerLookAhead<T>(callback: () => T): T {
    return scannerSpeculationHelper(callback, true);
  }
  function scannerTryScan<T>(callback: () => T): T {
    return scannerSpeculationHelper(callback, false);
  }
  function hasPrecedingLineBreak(): boolean {
    return false;
  }
  const scanner = { lookAhead: scannerLookAhead, tryScan: scannerTryScan, hasPrecedingLineBreak };
  return scanner;
}

function runNestedParserCase(reference: boolean): number {
  let currentToken = 150;
  const scanner = createScanner();

  // These are lifted FunctionDeclarations in the real compiler, unlike the
  // module-level helper exercised above. The first textual call deliberately
  // has a void callback, matching TypeScript's incremental-parser reset path.
  function resetState(): void {
    speculationHelper((): void => {
      currentToken = 150;
    }, true);
  }

  function speculationHelper<T>(callback: () => T, isLookahead: boolean): T {
    const saveToken = currentToken;
    const result = isLookahead ? scanner.lookAhead(callback) : scanner.tryScan(callback);
    if (!result || isLookahead) currentToken = saveToken;
    return result;
  }

  function lookAhead<T>(callback: () => T): T {
    return speculationHelper(callback, true);
  }

  function tryParse<T>(callback: () => T): T {
    return speculationHelper(callback, false);
  }

  function isStartOfType(): boolean {
    return !scanner.hasPrecedingLineBreak() && currentToken === 150;
  }

  function parseKeywordAndNoDot(): TypeNode | undefined {
    const node: TypeNode = { kind: currentToken, detail: 42 };
    currentToken = 151;
    return node;
  }

  resetState();
  const predicate = tryParse(() => lookAhead(isStartOfType));
  if (!reference) {
    const scalar = tryParse(() => 42);
    return (predicate ? 1000 : 0) + scalar;
  }
  const node = tryParse(parseKeywordAndNoDot);
  return (predicate ? 1000 : 0) + node.kind + node.detail;
}

export function nestedScalarCase(): number {
  return runNestedParserCase(false);
}

export function nestedReferenceCase(): number {
  return runNestedParserCase(true);
}
`);

    expect(exports.nestedScalarCase()).toBe(1042);
    expect(exports.nestedReferenceCase()).toBe(1192);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("keeps a runtime namespace helper result after a first void instantiation", async () => {
    const exports = await compileAndInstantiate(`
interface TypeNode {
  kind: number;
  detail: number;
}

namespace Parser {
  let currentToken = 150;

  function resetState(): void {
    speculationHelper((): void => {
      currentToken = 150;
    }, true);
  }

  function speculationHelper<T>(callback: () => T, isLookahead: boolean): T {
    const saveToken = currentToken;
    const result = callback();
    if (!result || isLookahead) currentToken = saveToken;
    return result;
  }

  function parseKeywordAndNoDot(): TypeNode {
    const node: TypeNode = { kind: currentToken, detail: 42 };
    currentToken = 151;
    return node;
  }

  export function scalarCase(): number {
    resetState();
    return speculationHelper(() => 42, false);
  }

  export function referenceCase(): number {
    resetState();
    const node = speculationHelper(parseKeywordAndNoDot, false);
    return node.kind + node.detail;
  }
}

export function namespaceScalarCase(): number {
  return Parser.scalarCase();
}

export function namespaceReferenceCase(): number {
  return Parser.referenceCase();
}
`);

    expect(exports.namespaceScalarCase()).toBe(42);
    expect(exports.namespaceReferenceCase()).toBe(192);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("invokes a later nested optional-parameter callback without an argument", async () => {
    const exports = await compileAndInstantiate(`
interface Identifier {
  kind: number;
}

type DiagnosticMessage = object;

let optionalParameterWasUndefined = false;
let returnedKind = 0;

function invokeCallback<T>(callback: () => T): T {
  return callback();
}

export function runOptionalParameterCase(): void {
  const identifierKind = 42;
  const identifier = invokeCallback(createIdentifier);
  returnedKind = identifier.kind;

  function createIdentifier(diagnosticMessage?: DiagnosticMessage): Identifier {
    optionalParameterWasUndefined = diagnosticMessage === undefined;
    return { kind: identifierKind };
  }
}

export function observedUndefinedOptionalParameter(): boolean {
  return optionalParameterWasUndefined;
}

export function optionalParameterResultKind(): number {
  return returnedKind;
}
`);

    exports.runOptionalParameterCase();
    expect(exports.observedUndefinedOptionalParameter()).toBeTruthy();
    expect(exports.optionalParameterResultKind()).toBe(42);
  });

  it("dispatches a cached optional-parameter declaration through a zero-argument callback", async () => {
    const exports = await compileAndInstantiate(`
interface Identifier {
  kind: number;
}

type DiagnosticMessage = object;

const requiredSameAbi = (_diagnosticMessage: DiagnosticMessage): Identifier => ({ kind: 7 });

namespace Parser {
  let optionalParameterWasUndefined = false;

  function parseIdentifierName(diagnosticMessage?: DiagnosticMessage): Identifier {
    optionalParameterWasUndefined = diagnosticMessage === undefined;
    return { kind: 42 };
  }

  function parseModuleExportName(parseName: () => Identifier): Identifier {
    return parseName();
  }

  function invokeRequiredAsZero(callback: () => number): number {
    return callback();
  }

  function requiredDiagnosticMessage(_diagnosticMessage: DiagnosticMessage): number {
    return 99;
  }

  export function runModuleExportNameCase(): number {
    return parseModuleExportName(parseIdentifierName).kind;
  }

  export function observedModuleExportNameOptionalParameter(): boolean {
    return optionalParameterWasUndefined;
  }

  export function runRequiredParameterCase(): number {
    return invokeRequiredAsZero(requiredDiagnosticMessage as unknown as () => number);
  }
}

export function runModuleExportNameCase(): number {
  return Parser.runModuleExportNameCase();
}

export function observedModuleExportNameOptionalParameter(): boolean {
  return Parser.observedModuleExportNameOptionalParameter();
}

export function runRequiredParameterCase(): number {
  return Parser.runRequiredParameterCase();
}

export function callRequiredSameAbi(message: DiagnosticMessage): number {
  return requiredSameAbi(message).kind;
}
`);

    expect(exports.callRequiredSameAbi({})).toBe(7);
    expect(exports.runModuleExportNameCase()).toBe(42);
    expect(exports.observedModuleExportNameOptionalParameter()).toBeTruthy();
    expect(exports.runRequiredParameterCase()).toBe(99);
  });

  it("retains optional arity after a later same-ABI closure replaces the live registry entry", async () => {
    const exports = await compileAndInstantiate(`
interface Identifier {
  kind: number;
}

type DiagnosticMessage = object;

let optionalParameterWasUndefined = false;

function parseIdentifierName(diagnosticMessage?: DiagnosticMessage): Identifier {
  optionalParameterWasUndefined = diagnosticMessage === undefined;
  return { kind: 42 };
}

// Compiled first: its callback call pre-registers parseIdentifierName and
// observes that the single externref parameter is optional.
function warmOptionalRegistration(callback: () => Identifier): Identifier {
  return callback();
}

// Compiled next: this required-parameter arrow has the exact same lowered
// funcref ABI and replaces the base wrapper's live ClosureInfo record.
function overwriteLiveRegistryEntry(message: DiagnosticMessage): number {
  const requiredSameAbi = (requiredMessage: DiagnosticMessage): Identifier => ({
    kind: requiredMessage === undefined ? -1 : 7,
  });
  return requiredSameAbi(message).kind;
}

// Compiled after the overwrite. Its zero-argument callback dispatcher must
// still retain the optional one-parameter parseIdentifierName candidate.
function parseModuleExportName(parseName: () => Identifier): Identifier {
  return parseName();
}

function invokeRequiredAsZero(callback: () => number): number {
  return callback();
}

function requiredDiagnosticMessage(_diagnosticMessage: DiagnosticMessage): number {
  return 99;
}

export function runOptionalCase(): number {
  if (overwriteLiveRegistryEntry({}) !== 7) return -1;
  // Keep the early dispatcher live as well as compile-order-relevant.
  if (warmOptionalRegistration(() => ({ kind: 1 })).kind !== 1) return -2;
  return parseModuleExportName(parseIdentifierName).kind;
}

export function observedUndefinedOptionalParameter(): boolean {
  return optionalParameterWasUndefined;
}

export function runRequiredParameterCase(): number {
  return invokeRequiredAsZero(requiredDiagnosticMessage as unknown as () => number);
}
`);

    expect(exports.runOptionalCase()).toBe(42);
    expect(exports.observedUndefinedOptionalParameter()).toBeTruthy();
    expect(exports.runRequiredParameterCase()).toBe(99);
  });

  // #8896 gap: an export that takes or returns a function is refused
  it.fails("upgrades an early source latch to a later nested declaration's exact callback ABI", async () => {
    const exports = await compileAndInstantiate(`
let optionalParameterWasUndefined = false;

// This top-level body compiles before runParserCase. Its dynamic callback call
// performs the source-wide conservative scan while the nested Identifier class
// below has no physical struct ABI yet.
export function latchParserSource(callback: () => number): number {
  return callback();
}

function invokeRequiredAsZero(callback: () => number): number {
  return callback();
}

function requiredParameter(_value: object): number {
  return 99;
}

export function runParserCase(): number {
  class Identifier {
    kind: number;

    constructor(kind: number) {
      this.kind = kind;
    }
  }

  function parseIdentifierName(diagnosticMessage?: object): Identifier {
    optionalParameterWasUndefined = diagnosticMessage === undefined;
    return new Identifier(42);
  }

  function parseModuleExportName(parseName: () => Identifier): Identifier {
    return parseName();
  }

  return parseModuleExportName(parseIdentifierName).kind;
}

export function observedUndefinedOptionalParameter(): boolean {
  return optionalParameterWasUndefined;
}

export function runRequiredParameterCase(): number {
  return invokeRequiredAsZero(requiredParameter as unknown as () => number);
}
`);

    expect(exports.runParserCase()).toBe(42);
    expect(exports.observedUndefinedOptionalParameter()).toBeTruthy();
    expect(exports.runRequiredParameterCase()).toBe(99);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("keeps sibling node layouts across a constraint-backed current-node fallback", async () => {
    const exports = await compileAndInstantiate(`
interface Node {
  kind: number;
}

interface Statement extends Node {
  statementValue: number;
}

interface Declaration extends Node {
  declarationValue: number;
}

function parseListElement<T extends Node | undefined>(current: Node | undefined, callback: () => T): T {
  if (current) return current as T;
  return callback();
}

function parseStatement(): Statement {
  return { kind: 1, statementValue: 19 };
}

function parseDeclaration(): Declaration {
  return { kind: 2, declarationValue: 23 };
}

export function runConstraintBackedCallbackCase(): number {
  const statement = parseListElement(undefined, parseStatement);
  const declaration = parseListElement(undefined, parseDeclaration);
  return statement.statementValue + declaration.declarationValue;
}
`);

    expect(exports.runConstraintBackedCallbackCase()).toBe(42);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it("keeps a later AST node after the parser context helper first returns an array", async () => {
    const exports = await compileAndInstantiate(`
interface Node {
  kind: number;
}

interface Expression extends Node {
  value: number;
}

namespace Parser {
  function doOutsideOfContext<T>(context: number, callback: () => T): T {
    if (context) {
      const result = callback();
      return result;
    }
    return callback();
  }

  function doOutsideOfAwaitContext<T>(callback: () => T): T {
    return doOutsideOfContext(1, callback);
  }

  function parseModifiers(): Node[] {
    return [{ kind: 7 }];
  }

  function parseExpression(): Expression {
    return { kind: 11, value: 23 };
  }

  export function runArrayThenExpressionCase(): number {
    const modifiers = doOutsideOfAwaitContext(parseModifiers);
    const expression = doOutsideOfAwaitContext(parseExpression);
    return modifiers[0]!.kind + expression.kind + expression.value;
  }
}

export function runArrayThenExpressionCase(): number {
  return Parser.runArrayThenExpressionCase();
}
`);

    expect(exports.runArrayThenExpressionCase()).toBe(41);
  });
});
