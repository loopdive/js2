// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Ordinary numeric module functions with the same expression lower alike. The store holds only a body
// produced by from-ast. Its caller, direct calls and initialized global reads belong to the current program.
// Plan them anew even when the file did not change: another module can change a signature or startup order.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { isNodeLibraryFile } from "../../shared/contracts/node-library-files.js";
import { holdsBuiltins } from "../realm-library/program-parts.js";
import { ts } from "../../ts-api.js";
import type { IrFunction, IrFuncRef, IrGlobalRef, IrType } from "../core/nodes.js";
import { lowerFunctionAstToIr, type AstToIrOptions, type LoweredFunctionResult } from "../from-ast.js";
import { flatBytes, flatData, NotFlat } from "../function-objects/flat-data.js";
import { currentFunctionStore, sameBytes } from "../function-objects/function-stage.js";
import { watchedProgram } from "./watched-program.js";
import { loweringTrace } from "../lowering/lowering-trace.js";

const numberType = (type: IrType | null | undefined) => type?.kind === "val" && type.val.kind === "f64";
const plainName = (name: string) =>
  !name.startsWith("__") && name !== "this" && name !== "eval" && name !== "arguments";
const encoder = new TextEncoder();
const fields = { numbered: new Set(["unitId", "name", "target", "value"]), repeated: new Set(["resultType"]) };
type Target = IrFuncRef | IrGlobalRef | { readonly kind: "f64"; readonly value: number };

function numericExpression(root: ts.Expression, params: readonly string[], options: AstToIrOptions) {
  const resolver = options.resolver!;
  const shape: (number | string)[] = [];
  const targets: Target[] = [];
  const ordinary = (id: ts.Identifier) =>
    plainName(id.text) &&
    !resolver.readsEvalGlobalProperty?.(id) &&
    !resolver.readsScriptVarProperty?.(id) &&
    !resolver.unboundGlobalName?.(id) &&
    !resolver.heldRealmObject?.(id.text) &&
    !resolver.unchangedGlobalMember?.(id);
  function visit(expr: ts.Expression): boolean {
    if (expr.pos < 0 || shape.length >= 256 || resolver.refusedCode?.(expr)) return false;
    shape.push(expr.kind);
    if (ts.isNumericLiteral(expr)) {
      shape.push(expr.text);
      return true;
    }
    if (ts.isParenthesizedExpression(expr)) return visit(expr.expression);
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (
        op !== ts.SyntaxKind.PlusToken &&
        op !== ts.SyntaxKind.MinusToken &&
        op !== ts.SyntaxKind.AsteriskToken &&
        op !== ts.SyntaxKind.SlashToken
      )
        return false;
      shape.push(op);
      return visit(expr.left) && visit(expr.right);
    }
    if (ts.isIdentifier(expr)) {
      const index = params.indexOf(expr.text);
      shape.push(index);
      if (index >= 0) return true;
      if (!ordinary(expr)) return false;
      const home = resolver.resolveModuleBinding?.(expr);
      if (
        !home ||
        home.ownerUnitId !== options.ownerUnitId ||
        home.globalRef.binding.kind !== "source" ||
        home.capability ||
        !numberType(home.type) ||
        (home.tdzGlobalRef && !home.omitTdzReadCheck)
      )
        return false;
      targets.push(home.globalRef);
      return true;
    }
    if (!ts.isCallExpression(expr) || expr.questionDotToken || expr.typeArguments || !ts.isIdentifier(expr.expression))
      return false;
    const plan = options.directCalls?.get(expr);
    if (
      !plan ||
      plan.ownerUnitId !== options.ownerUnitId ||
      plan.target.binding.kind !== "unit" ||
      params.includes(expr.expression.text) ||
      !ordinary(expr.expression) ||
      resolver.resolveModuleBinding?.(expr.expression) ||
      resolver.knownCallSignature?.(expr) ||
      resolver.preparedNumberCall?.(expr) ||
      resolver.preparedBooleanCall?.(expr) ||
      resolver.preparedStringFunctionCall?.(expr) ||
      resolver.preparedIsFiniteCall?.(expr) ||
      resolver.preparedIsNaNCall?.(expr) ||
      resolver.unchangedGlobalMember?.(expr)
    )
      return false;
    const sig = plan.signature;
    if (
      sig.leadingNewTarget ||
      sig.leadingFunctionObject ||
      sig.leadingClassRecord ||
      sig.leadingDerivedFrame ||
      sig.returnsImplicitUndefined ||
      !numberType(sig.returnType) ||
      sig.params.length !== expr.arguments.length ||
      !sig.params.every(numberType)
    )
      return false;
    shape.push(expr.arguments.length);
    if (!expr.arguments.every(visit)) return false;
    targets.push(plan.target);
    return true;
  }
  if (visit(root)) return { shape, targets };
}

// The same numeric stores may initialize unrelated modules. Consult the current startup
// plan first. No shape can account for prologues, object creation or jobs from another file.
function initializerQuestion(fn: ts.FunctionDeclaration, options: AstToIrOptions) {
  const statements = fn.body!.statements;
  const resolver = options.resolver!;
  if (
    !statements.length ||
    statements.length > 32 ||
    options.evalCompletion ||
    options.returnTypeOverride !== null ||
    resolver.restrictedGlobal?.() !== undefined ||
    resolver.realmJobs?.() ||
    resolver.asyncModuleInit?.() ||
    resolver.moduleInitFunctionValues?.().length ||
    resolver.moduleInitNamespaceObjects?.().length ||
    resolver.moduleInitImportMetas?.().length ||
    resolver.importedNamespace?.() ||
    resolver.realmBuiltinCaller?.() ||
    resolver.freezesBuiltIns?.()
  )
    return;
  const targets: Target[] = [];
  const shape: number[] = [];
  const seen = new Set<string>();
  for (const statement of statements) {
    if (
      !ts.isVariableStatement(statement) ||
      statement.pos < 0 ||
      !ts.isSourceFile(statement.parent) ||
      !ts.isExternalModule(statement.parent) ||
      holdsBuiltins(statement.parent) ||
      isNodeLibraryFile(statement.parent.fileName) ||
      statement.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
      resolver.refusedCode?.(statement)
    )
      return;
    const list = statement.declarationList;
    const flags = list.flags & ts.NodeFlags.BlockScoped;
    if (flags !== ts.NodeFlags.Let && flags !== ts.NodeFlags.Const) return;
    shape.push(flags, list.declarations.length);
    for (const d of list.declarations) {
      if (
        !ts.isIdentifier(d.name) ||
        !plainName(d.name.text) ||
        seen.has(d.name.text) ||
        d.type ||
        d.exclamationToken ||
        !d.initializer ||
        !ts.isNumericLiteral(d.initializer) ||
        d.initializer.pos < 0 ||
        resolver.refusedCode?.(d) ||
        resolver.refusedCode?.(d.initializer) ||
        resolver.ownsEvalVar?.(d) ||
        resolver.ownsScriptVarProperty?.(d) ||
        resolver.numberVectors?.buffers.memoryOf(d.name)?.buffer
      )
        return;
      seen.add(d.name.text);
      const home = options.moduleBindings?.get(d.name.text);
      if (
        !home ||
        home.ownerUnitId !== options.ownerUnitId ||
        home.capability ||
        !numberType(home.type) ||
        home.globalRef.binding.kind !== "source" ||
        home.tdzGlobalRef?.binding.kind !== "source"
      )
        return;
      // Like lowerExprUnchecked, bind the parsed value (including overflow to infinity).
      // The separate i32 flag at each declaration is part of the stored IR.
      targets.push(
        Object.freeze({ kind: "f64" as const, value: Number(d.initializer.text) }),
        home.globalRef,
        home.tdzGlobalRef,
      );
    }
  }
  const key = [options.exported, options.functionCodeStrict, options.stringNumericCoercion, shape];
  return { key: "numeric-init-v1:" + JSON.stringify(key), targets };
}

function numericQuestion(fn: ts.FunctionDeclaration, options: AstToIrOptions) {
  if (
    !fn.body ||
    !options.funcName ||
    options.sourceMap ||
    options.oracle ||
    options.ownFunctionObject ||
    options.promiseDelays ||
    options.booleanReturnBoundary ||
    options.ambientThisStrict !== undefined ||
    !options.resolver?.createsFunctionObjects?.() ||
    options.resolver.abortedBody?.(fn) ||
    options.resolver.refusedCode?.(fn) ||
    loweringTrace.recording
  )
    return;
  if (options.moduleInitUnit) return initializerQuestion(fn, options);
  if (
    !fn.name ||
    !plainName(fn.name.text) ||
    fn.pos < 0 ||
    fn.body.statements.length !== 1 ||
    !ts.isSourceFile(fn.parent) ||
    !ts.isExternalModule(fn.parent) ||
    holdsBuiltins(fn.parent) ||
    isNodeLibraryFile(fn.parent.fileName) ||
    fn.asteriskToken ||
    fn.typeParameters ||
    fn.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword) ||
    (fn.type && fn.type.kind !== ts.SyntaxKind.NumberKeyword) ||
    fn.parameters.length > 32 ||
    !numberType(options.returnTypeOverride) ||
    options.paramTypeOverrides?.length !== fn.parameters.length ||
    !options.paramTypeOverrides.every(numberType)
  )
    return;
  const statement = fn.body.statements[0]!;
  if (!ts.isReturnStatement(statement) || !statement.expression) return;
  const params: string[] = [];
  for (const param of fn.parameters) {
    if (
      !ts.isIdentifier(param.name) ||
      !plainName(param.name.text) ||
      params.includes(param.name.text) ||
      param.modifiers ||
      param.dotDotDotToken ||
      param.questionToken ||
      param.initializer ||
      (param.type && param.type.kind !== ts.SyntaxKind.NumberKeyword)
    )
      return;
    params.push(param.name.text);
  }
  const expression = numericExpression(statement.expression, params, options);
  if (!expression) return;
  const key = [options.exported, options.functionCodeStrict, options.stringNumericCoercion, params, expression.shape];
  return { key: "numeric-body-v1:" + JSON.stringify(key), targets: expression.targets };
}

// Only store the simple, allocation-free result. In particular every reference must occur exactly where
// the expression walk expects it, in evaluation order. A lowering that chose a helper is not reusable here.
function encode(main: IrFunction, targets: readonly Target[]) {
  const block = main.blocks[0];
  const initializes = targets[0]?.kind === "f64";
  if (
    main.blocks.length !== 1 ||
    block?.terminator.kind !== "return" ||
    main.slots?.length ||
    block.instrs.some(
      (i) =>
        i.kind !== "const" &&
        (initializes ? i.kind !== "global.set" : i.kind !== "binary" && i.kind !== "call" && i.kind !== "global.get"),
    )
  )
    return;
  let next = 0;
  try {
    const bytes = flatBytes(main, fields, (holder, key, value) => {
      if (holder === main) return key === "unitId" ? 0 : key === "name" ? 1 : undefined;
      if (
        key === "value" &&
        initializes &&
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "f64"
      ) {
        const literal = targets[next];
        if (literal?.kind !== "f64" || !("value" in value) || !Object.is(literal.value, value.value))
          throw new NotFlat("unexpected initializer literal");
        return 2 + next++;
      }
      if (key !== "target") return;
      if (targets[next] !== value) throw new NotFlat("unexpected numeric reference");
      return 2 + next++;
    });
    if (next === targets.length) return bytes;
  } catch (e) {
    if (!(e instanceof NotFlat)) throw e;
  }
}

// flatData froze the body and all its non-program data. Only references and
// the initial values of globals can change below the function header.
// Keep each reference site distinct even when two targets used to be the same.
function rebind(body: IrFunction, options: AstToIrOptions, targets: readonly Target[]): IrFunction {
  const block = body.blocks[0]!;
  let next = 0;
  const instrs = block.instrs.map((instruction) => {
    if (instruction.kind === "const" && instruction.value.kind === "f64" && options.moduleInitUnit) {
      const value = targets[next++]!;
      if (value.kind !== "f64") throw new Error("expected a numeric initializer");
      return Object.is(value.value, instruction.value.value) ? instruction : Object.freeze({ ...instruction, value });
    }
    if (instruction.kind === "call") {
      const target = targets[next++]!;
      if (target.kind !== "func") throw new Error("expected a numeric callee");
      return Object.freeze({ ...instruction, target });
    }
    if (instruction.kind === "global.get" || instruction.kind === "global.set") {
      const target = targets[next++]!;
      if (target.kind !== "global") throw new Error("expected a numeric global");
      return Object.freeze({ ...instruction, target });
    }
    return instruction;
  });
  const blocks = Object.freeze([Object.freeze({ ...block, instrs: Object.freeze(instrs) })]);
  return Object.freeze({ ...body, blocks, unitId: options.ownerUnitId!, name: options.funcName! });
}

// A table belongs to one preparation. The optional CLI store shares the same answers across processes.
export function lowerNumericBody(
  fn: ts.FunctionDeclaration,
  options: AstToIrOptions,
  bodies: Map<string, Uint8Array | IrFunction>,
): LoweredFunctionResult {
  const question = numericQuestion(fn, options);
  if (!question) return lowerFunctionAstToIr(fn, options);
  const { key, targets } = question;
  const store = currentFunctionStore();
  const local = bodies.get(key);
  const bytes = store && !local ? encoder.encode(key) : undefined;
  const saved = local ?? (bytes && store?.read(bytes));
  const main =
    saved && !(saved instanceof Uint8Array)
      ? rebind(saved, options, targets)
      : saved &&
        (flatData(saved, fields, (n) =>
          n === 0 ? options.ownerUnitId : n === 1 ? options.funcName : targets[n - 2],
        ) as IrFunction | undefined);
  if (main && saved instanceof Uint8Array) bodies.set(key, main);
  if (main && !preparedValidationEnabled()) {
    watchedProgram?.numeric.add(main);
    return { main, lifted: [], liftedUnitProvenance: [] };
  }
  const before = options.allocRegistry?.size;
  const result = lowerFunctionAstToIr(fn, options);
  const answer =
    before === options.allocRegistry?.size &&
    !result.lifted.length &&
    !result.liftedUnitProvenance.length &&
    !result.sourceMapDerivedSources?.length &&
    !result.countedStringAppendPlans?.length &&
    encode(result.main, targets);
  if (main) {
    if (
      !answer ||
      !sameBytes(answer, encode(main, targets)) ||
      main.name !== result.main.name ||
      main.unitId !== result.main.unitId
    )
      throw new Error("stored numeric body differs from fresh lowering");
  } else if (answer) {
    watchedProgram?.numeric.add(result.main);
    bodies.set(key, answer);
    if (bytes) store?.write(bytes, answer);
  }
  return result;
}
