// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  ASCII_TOKEN_REGION_FIELDS,
  ASCII_TOKEN_REGION_WORD,
  ASCII_TOKEN_REGION_PUNCTUATION,
  type AsciiTokenRegionField,
} from "../../shared/contracts/ascii-token-region.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { ts } from "../../ts-api.js";
import {
  planAsciiPrefix,
  type planAsciiSwitch,
  planAsciiTerminatedLoop,
  planAsciiTokenRegion,
  planAsciiWordEnd,
  planAsciiWordEntry,
  type AsciiWordEntry,
  type AsciiTokenRegion,
  type PrefixPlan,
} from "../analysis/ascii-prefix-loop.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import {
  callNativeMemberWithValues,
  createsFunctionObjects,
  functionObjectDynamicValue,
  type FunctionObjectLoweringHost,
  type LaneResolver,
} from "../functions/function-object-lowering.js";
import { type LocalBinding, readLocal } from "../functions/entry-lexical-cells.js";
import { referenceStorage } from "../classes/sealed-values.js";
import { receiverToProbe } from "../functions/prepared-lane.js";
import type { SealedSites } from "../classes/sealed-instances.js";
import { emitTypedScan, indexOf } from "./typed-scan.js";
import { emitAsciiRadixReduction } from "./ascii-radix-lowering.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { asVal, forEachInstrDeep, irDynamic, irVal, type IrInstr, type IrType, type IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";

const IR_I32 = irVal({ kind: "i32" });
const IR_BOOL = irBool();

const EXTERNAL = irVal({ kind: "externref" });

function zero(b: IrFunctionBuilder): IrValueId {
  return b.emitConst({ kind: "i32", value: 0 }, IR_I32);
}

const ints = (b: IrFunctionBuilder, words: readonly number[]) =>
  words.map((value) => b.emitConst({ kind: "i32", value }, IR_I32));

function readCarrier(b: IrFunctionBuilder, binding: ScopeBinding | undefined): IrValueId | undefined {
  if (binding?.kind !== "local" && binding?.kind !== "slot") return;
  const type = binding.type;
  if (type.kind !== "dynamic" && type.kind !== "string" && asVal(type)?.kind !== "externref") return;
  const value = readLocal(binding, b);
  return asVal(b.typeOf(value))?.kind === "externref" ? value : b.emitCoerceToExternref(value);
}

function emitWordExit(
  b: IrFunctionBuilder,
  stmt: ts.WhileStatement,
  plan: PrefixPlan,
  operands: { source: readonly IrValueId[]; consume: readonly IrValueId[] },
  scope: ReadonlyMap<string, ScopeBinding>,
  returns: IrType | null,
  clear: () => void,
): void {
  if (!returns || (returns.kind !== "dynamic" && returns.kind !== "string" && asVal(returns)?.kind !== "externref"))
    return;
  const tail = planAsciiWordEnd(stmt, plan);
  if (!tail) return;
  const word = readCarrier(b, scope.get(tail.word.text));
  const chunkStart = readCarrier(b, scope.get(tail.chunkStart.text));
  if (word === undefined || chunkStart === undefined) return;
  const result = b.emitCall(
    irIntrinsicFuncRef("js.object.scan-ascii-word"),
    [...operands.source, word, chunkStart, ...operands.consume, ...ints(b, tail.exit)],
    EXTERNAL,
  )!;
  emitWordReturn(b, result, returns, clear);
}

function emitWordReturn(b: IrFunctionBuilder, result: IrValueId, returns: IrType, clear?: () => void): void {
  const found = b.emitUnary("i32.eqz", b.emitRefIsNull(result), IR_BOOL);
  const finish = b.collectBodyInstrs(() => {
    clear?.();
    const carried = returns.kind === "val" ? result : b.emitBox(result, irDynamic());
    b.emitEarlyReturn(returns.kind === "string" ? b.emitDynStringCarrier(carried) : carried);
  });
  b.emitIfStmt({ cond: found, then: finish, else: [] });
}

function emitWordEntry(b: IrFunctionBuilder, scanner: AsciiWordEntry, receiver: IrValueId, returns: IrType) {
  const { prefix } = scanner;
  const keys = [
    prefix.position,
    prefix.input,
    prefix.forward,
    prefix.forwardSource,
    prefix.reader,
    prefix.readerSource,
    scanner.flag,
    scanner.options,
    scanner.version,
  ];
  const result = b.emitCall(
    irIntrinsicFuncRef("js.object.try-ascii-word-entry"),
    [
      receiver,
      ...keys.map((key) => b.emitCoerceToExternref(b.emitStringConst(key))),
      ...ints(b, prefix.bitmap),
      ...ints(b, scanner.exit),
      zero(b),
    ],
    EXTERNAL,
  )!;
  emitWordReturn(b, result, returns);
}

/** What the scans ask of the function that they are emitted into. */
interface ScanHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
  readonly returnType: IrType | null;
  readonly sourceMap?: unknown;
  readonly noEarlyReturn?: boolean;
  readonly resolver?: LaneResolver & { readonly sealedSites?: SealedSites };
}

/** Run the word transaction before the first source store. Its miss is
 * private, leaving the full original statement list at its entry point. */
export function emitAsciiWordEntryAt(statement: ts.Statement, cx: ScanHost): void {
  const { builder: b, returnType, scope, sourceMap, noEarlyReturn, resolver } = cx;
  if (
    !returnType ||
    (returnType.kind !== "dynamic" && returnType.kind !== "string" && asVal(returnType)?.kind !== "externref") ||
    sourceMap ||
    noEarlyReturn ||
    !createsFunctionObjects(resolver)
  )
    return;
  const body = statement.parent;
  if (!body || !ts.isBlock(body) || body.statements[0] !== statement) return;
  const scanner = planAsciiWordEntry(body);
  if (!scanner || scope.has(scanner.prefix.predicate)) return;
  const receiver = readCarrier(b, receiverToProbe({ builder: b, scope }));
  if (receiver !== undefined) emitWordEntry(b, scanner, receiver, returnType);
}

function hasLexicalCall(body: readonly IrInstr[], predicate: string): boolean {
  let callsLexicalPredicate = false;
  for (const root of body) {
    forEachInstrDeep(root, (instruction) => {
      if (
        instruction.kind === "call" &&
        instruction.target.binding.kind === "unit" &&
        instruction.target.name === predicate
      )
        callsLexicalPredicate = true;
    });
  }
  return callsLexicalPredicate;
}

/** Try a complete checked word, then the existing prefix and original loop on a miss. The result proves a terminal read or EOF. */
export function emitAsciiPrefixPlan(
  stmt: ts.WhileStatement,
  { builder: b, scope, returnType, noEarlyReturn, resolver }: ScanHost,
  body: readonly IrInstr[],
): IrValueId | undefined {
  const receiver = scope.get("this");
  if (receiver?.kind !== "local" || !createsFunctionObjects(resolver)) return;
  const plan = planAsciiPrefix(stmt);
  if (
    !plan ||
    scope.has(plan.predicate) ||
    plan.passiveArguments.some((name) => {
      const binding = scope.get(name);
      return binding?.kind !== "local" && binding?.kind !== "slot";
    })
  )
    return;
  const flag = plan.lastFlag ? scope.get(plan.lastFlag) : undefined;
  if (plan.lastFlag && (flag?.kind !== "slot" || flag.type.kind !== "val" || flag.type.val.kind !== "i32")) return;
  if (forcesMiss()) return;
  const clear = () => {
    if (flag?.kind === "slot") b.emitSlotWrite(flag.slotIndex, b.emitConst({ kind: "bool", value: false }, IR_BOOL));
  };
  if (referenceStorage(b, receiver.value)) {
    const scan = emitTypedScan(b, resolver?.sealedSites, receiver.value, plan.cursor, {
      accepted: plan.bitmap,
      stops: plan.exit,
      endsAtEnd: true,
    });
    if (scan && flag) b.emitIfStmt({ cond: scan.hasMoved, then: b.collectBodyInstrs(clear), else: [] });
    return scan?.isDone;
  }
  if (!hasLexicalCall(body, plan.predicate)) return;
  const keys = [plan.position, plan.input, plan.forward, plan.forwardSource, plan.reader, plan.readerSource];
  const operands = {
    source: [
      b.emitCoerceToExternref(receiver.value),
      ...keys.map((key) => b.emitCoerceToExternref(b.emitStringConst(key))),
    ],
    consume: ints(b, plan.bitmap),
  };
  emitWordExit(b, stmt, plan, operands, scope, noEarlyReturn ? null : returnType, clear);
  const count = b.emitCall(
    irIntrinsicFuncRef("js.object.advance-ascii-prefix"),
    [...operands.source, ...operands.consume, ...ints(b, plan.exit)],
    IR_I32,
  )!;
  // The low result bit marks completion (EOF or a proven exit); the remaining bits count consumed code units.
  if (flag?.kind === "slot") {
    const consumed = b.emitBinary("i32.ge_u", count, b.emitConst({ kind: "i32", value: 2 }, IR_I32), IR_BOOL);
    b.emitIfStmt({ cond: consumed, then: b.collectBodyInstrs(clear), else: [] });
  }
  return b.emitBinary("i32.and", count, b.emitConst({ kind: "i32", value: 1 }, IR_I32), IR_BOOL);
}

/** Resolve the live method, then lower the actual argument under its proved module binding. */
function emitPunctuationExit(
  host: FunctionObjectLoweringHost,
  plan: NonNullable<AsciiTokenRegion["punctuation"]>,
  result: IrValueId,
  receiver: IrValueId,
): void {
  const b = host.builder;
  callNativeMemberWithValues(b, receiver, plan.terminal, () => {
    const tokenSlot = b.declareSlot("__punctuation_token", { kind: "externref" });
    const switchExit = b.freshLoopLabel();
    const bodies = plan.keys.map(({ token }) =>
      b.collectBodyInstrs(() => {
        const value = functionObjectDynamicValue(host.lowerExpression(token), token, host);
        b.emitSlotWrite(tokenSlot, b.emitCoerceToExternref(value));
        b.emitBrLabel(switchExit, "break");
      }),
    );
    b.emitSwitch({
      disc: result,
      discSlot: b.declareSlot("__punctuation_code", { kind: "i32" }),
      tests: plan.keys.map(({ code }) => code | ASCII_TOKEN_REGION_PUNCTUATION),
      bodies,
      breakLabel: switchExit,
    });
    return [b.emitSlotRead(tokenSlot)];
  });
  b.emitEarlyReturn(b.emitDynUndefined(JS_TAG_IDS.Undefined));
}

/** Authenticate and commit the state once, or resume at the original first statement. */
function emitAsciiTokenRegion(
  b: IrFunctionBuilder,
  plan: AsciiTokenRegion,
  scope: ReadonlyMap<string, ScopeBinding>,
  host: () => FunctionObjectLoweringHost,
): void {
  const binding = receiverToProbe({ builder: b, scope });
  const receiver = readCarrier(b, binding);
  const context = readCarrier(b, scope.get(plan.context.text));
  if (receiver === undefined || context === undefined || forcesMiss()) return;
  const literal = (key: string) => b.emitCoerceToExternref(b.emitStringConst(key));
  const punctuation = plan.punctuation;
  const operand: Record<AsciiTokenRegionField, IrValueId> = {
    receiver: receiver,
    position: literal(plan.position),
    input: literal(plan.input),
    forward: literal(plan.forward),
    forwardSource: literal(plan.forwardSource),
    reader: literal(plan.reader),
    readerSource: literal(plan.readerSource),
    context: context,
    dispatch: literal(plan.dispatch),
    dispatchSource: literal(plan.dispatchSource),
    other: literal(punctuation ? plan.otherMethod.name.text : ""),
    otherSource: literal(punctuation?.otherSource ?? ""),
    start: literal(plan.save),
    options: literal(plan.options),
    locations: literal(plan.locations),
    override: literal(plan.override),
    version: literal(plan.version),
    preserve: literal(plan.skip?.preserve ?? ""),
    skip: literal(plan.skip?.method ?? ""),
    skipSource: literal(plan.skip?.source ?? ""),
    preview: literal(punctuation?.preview?.method ?? ""),
    previewSource: literal(punctuation?.preview?.source ?? ""),
  };
  const result = b.emitCall(
    irIntrinsicFuncRef("js.object.try-ascii-token-region"),
    [
      ...ASCII_TOKEN_REGION_FIELDS.map((name) => operand[name]),
      ...ints(b, plan.words),
      ...ints(b, punctuation?.bitmap ?? [0, 0, 0, 0]),
      ...ints(b, plan.skip?.consume ?? [0, 0, 0, 0]),
      ...ints(b, plan.skip?.exit ?? [0, 0, 0, 0]),
      b.emitConst({ kind: "i32", value: plan.skip ? 1 : 0 }, IR_I32),
      b.emitConst({ kind: "i32", value: punctuation?.preview?.code ?? -1 }, IR_I32),
      ...ints(b, punctuation?.preview?.accept ?? [0, 0, 0, 0]),
    ],
    IR_I32,
  )!;
  const admitted = b.emitBinary("i32.ge_s", result, zero(b), IR_BOOL);
  // Keep the receiver's identity visible to layout analysis. A slot must use the
  // value captured before the transaction, even if a later read would differ.
  const object =
    binding?.kind === "local" && binding.type.kind === "dynamic" ? binding.value : b.emitBox(receiver, irDynamic());
  const call = (access: ts.PropertyAccessExpression, args: readonly IrValueId[]) =>
    callNativeMemberWithValues(b, object, access, args);
  const then = b.collectBodyInstrs(() => {
    if (punctuation) {
      const flag = b.emitConst({ kind: "i32", value: ASCII_TOKEN_REGION_PUNCTUATION }, IR_I32);
      const fused = b.emitBinary("i32.ge_u", result, flag, IR_BOOL);
      b.emitIfStmt({
        cond: fused,
        then: b.collectBodyInstrs(() => emitPunctuationExit(host(), punctuation, result, object)),
        else: [],
      });
    }
    const mask = b.emitConst({ kind: "i32", value: ASCII_TOKEN_REGION_WORD }, IR_I32);
    const word = b.emitBinary("i32.ge_u", result, mask, IR_BOOL);
    b.emitIfStmt({
      cond: word,
      then: b.collectBodyInstrs(() => call(plan.wordMethod, [])),
      else: b.collectBodyInstrs(() => {
        const number = b.emitUnary("f64.convert_i32_s", result, irVal({ kind: "f64" }));
        const code = b.emitBox(number, irDynamic(JS_TAG_IDS.NumberF64));
        call(plan.otherMethod, [b.emitCoerceToExternref(code)]);
      }),
    });
    b.emitEarlyReturn(b.emitDynUndefined(JS_TAG_IDS.Undefined));
  });
  b.emitIfStmt({ cond: admitted, then, else: [] });
}

/** Keep the context producer in source order. A proven skip branch may be
 * covered by the same transaction. On a miss execution resumes at this
 * statement with neither the context test nor the advance performed. */
export function emitAsciiTokenRegionAt(
  statement: ts.Statement,
  cx: ScanHost,
  host: () => FunctionObjectLoweringHost,
): void {
  if (cx.returnType?.kind !== "dynamic" || cx.sourceMap || cx.noEarlyReturn || !createsFunctionObjects(cx.resolver))
    return;
  const body = statement.parent;
  if (!body || !ts.isBlock(body) || body.statements.length !== 6) return;
  if (body.statements[1] !== statement && body.statements[2] !== statement) return;
  const region = planAsciiTokenRegion(body);
  if (region && (region.skip ? body.statements[1] : region.first) === statement)
    emitAsciiTokenRegion(cx.builder, region, cx.scope, host);
}

/** The code unit that the number names, or one that no character has. */
function unitOf(b: IrFunctionBuilder, binding: ScopeBinding | undefined): IrValueId | undefined {
  if (binding?.kind !== "local" && binding?.kind !== "slot") return undefined;
  const value = readLocal(binding, b);
  if (asVal(b.typeOf(value))?.kind !== "f64") return undefined;
  const { index, isIndex } = indexOf(b, value);
  return b.emitSelect(isIndex, index, b.emitConst({ kind: "i32", value: -1 }, IR_I32), IR_I32);
}

/** A successful native scan has the same continuation as the source break. */
export function emitAsciiTerminatedFor(
  statement: ts.ForStatement,
  {
    builder: b,
    scope,
    resolver,
    sourceMap,
    checker,
    allowRadix,
  }: Pick<ScanHost, "builder" | "scope" | "resolver" | "sourceMap"> & {
    checker?: ts.TypeChecker;
    allowRadix?: boolean;
  },
  loop: Parameters<IrFunctionBuilder["emitForLoop"]>[0],
): void {
  const ordinary = () => b.emitForLoop(loop);
  if (
    allowRadix &&
    checker &&
    !sourceMap &&
    createsFunctionObjects(resolver) &&
    emitAsciiRadixReduction(statement, b, scope, checker, ordinary)
  )
    return;
  const plan = !sourceMap && createsFunctionObjects(resolver) && planAsciiTerminatedLoop(statement);
  if (!plan || scope.has(plan.predicate)) {
    ordinary();
    return;
  }
  const self = scope.get("this");
  if (self?.kind === "local" && referenceStorage(b, self.value)) {
    const terminator = forcesMiss() ? undefined : unitOf(b, scope.get(plan.terminator));
    const sets = { accepted: plan.bitmap, stops: [0, 0, 0, 0], terminator, endsAtEnd: false };
    const scan =
      terminator === undefined ? undefined : emitTypedScan(b, resolver?.sealedSites, self.value, plan.cursor, sets);
    if (scan) b.emitIfStmt({ cond: scan.isDone, then: [], else: b.collectBodyInstrs(ordinary) });
    else ordinary();
    return;
  }
  const receiver = readCarrier(b, self);
  const terminator = readCarrier(b, scope.get(plan.terminator));
  const isProbed = receiver !== undefined && terminator !== undefined && hasLexicalCall(loop.body, plan.predicate);
  if (!isProbed || forcesMiss()) {
    ordinary();
    return;
  }
  const field = (name: string) => b.emitCoerceToExternref(b.emitStringConst(name));
  const finished = b.emitCall(
    irIntrinsicFuncRef("js.object.scan-ascii-terminator"),
    [receiver, field(plan.position), field(plan.input), terminator, ...ints(b, plan.bitmap)],
    IR_BOOL,
  )!;
  b.emitIfStmt({ cond: finished, then: [], else: b.collectBodyInstrs(ordinary) });
}

/** A proved exit bypasses the original condition after the runtime publishes the cursor. */
export function lowerAsciiSwitchPlan(
  { builder: b, resolver }: Pick<ScanHost, "builder" | "resolver">,
  { value: receiver }: LocalBinding,
  plan: NonNullable<ReturnType<typeof planAsciiSwitch>>,
  original: () => IrValueId,
): IrValueId {
  if (forcesMiss()) return original();
  const never = () => b.emitConst({ kind: "bool", value: false }, IR_BOOL);
  if (referenceStorage(b, receiver)) {
    const sets = { accepted: plan.consume, stops: plan.exit, endsAtEnd: true };
    const scan = emitTypedScan(b, resolver?.sealedSites, receiver, plan.cursor, sets);
    return scan ? b.emitIfElseValue(scan.isDone, never, original, IR_BOOL) : original();
  }
  const { trivia } = plan;
  const keys = [plan.position, plan.input];
  if (trivia)
    keys.push(
      trivia.options,
      trivia.locations,
      trivia.callback,
      trivia.lineMethod,
      trivia.lineSource,
      trivia.blockMethod,
      trivia.blockSource,
    );
  const exit = b.emitCall(
    irIntrinsicFuncRef(trivia ? "js.object.scan-proven-trivia" : "js.object.ascii-switch-exit"),
    [
      b.emitCoerceToExternref(receiver),
      ...keys.map((value) => b.emitCoerceToExternref(b.emitStringConst(value))),
      ...ints(b, [...plan.consume, ...plan.exit]),
    ],
    IR_I32,
  )!;
  const known = b.emitBinary("i32.ne", exit, zero(b), IR_BOOL);
  return b.emitIfElseValue(known, never, original, IR_BOOL);
}
