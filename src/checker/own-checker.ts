// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10009) js2's own answers to what the compiler asks a checker for, once the types of a TypeScript file are out. The
 * tables of the binder say which declaration a name means (`binder-names.ts`) and what a module exports
 * (`module-symbols.ts`). What a value is, js2's own flow says (#9554); where it finds no single type, the value is `any`.
 */
import type { ForgetsTypes, FoundTypes } from "../shared/found-types.js";
import { isPlainAssignmentTarget, skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { ANY_MEANING } from "./binder-names.js";
import { annotationTypes } from "./annotation-types.js";
import { declaredValueTypes } from "./declared-value-types.js";
import { type FindMember, ownSymbols } from "./own-symbols.js";
import {
  ANY,
  FOUND_TYPES,
  keywordType,
  LIBRARY_OBJECT,
  NEVER,
  nameOfType,
  objectType,
  VOID,
  present,
  awaitedType,
} from "./own-types.js";
import type { NamedFiles } from "./source-program.js";
import { isDeclared, newSymbol, symbolOf } from "./symbols.js";
import { valueTypes } from "./value-types.js";

/** The flow over a file of the program with this `entry`. It runs at the first question about the file. */
export interface FindTypes {
  (source: ts.SourceFile, checker: ts.TypeChecker, entry: ts.SourceFile): FoundTypes;
  /** Lets go of what several files share. */
  readonly forget?: () => void;
}

const { SymbolFlags, TypeFlags } = ts;
/** The interfaces with the members of the primitive types. */
const WRAPPERS: ReadonlyMap<ts.TypeFlags, string> = new Map([
  [TypeFlags.String, "String"],
  [TypeFlags.Number, "Number"],
  [TypeFlags.Boolean, "Boolean"],
  [TypeFlags.BigInt, "BigInt"],
]);

/** A member that several classes have, each its own. */
const eitherOf = (members: readonly ts.Symbol[]): ts.Symbol =>
  Object.assign(newSymbol(SymbolFlags.Property, members[0]!.name), {
    declarations: members.flatMap(({ declarations }) => declarations ?? []),
  });
const isWhole = (node: ts.Node): node is ts.VariableDeclaration | ts.ParameterDeclaration =>
  ts.isVariableDeclaration(node) || ts.isParameter(node);
/** The answers that are the same for every program. */
const ABOUT_TYPES: Partial<ts.TypeChecker> = {
  getAnyType: () => ANY,
  getVoidType: () => VOID,
  getNeverType: () => NEVER,
  getNumberType: () => FOUND_TYPES.number,
  getStringType: () => FOUND_TYPES.string,
  getBooleanType: () => FOUND_TYPES.boolean,
  getBigIntType: () => FOUND_TYPES.bigint,
  getUndefinedType: () => FOUND_TYPES.undefined,
  getNullType: () => FOUND_TYPES.null,
  getContextualType: () => undefined,
  getSignaturesOfType: (type, kind) =>
    kind === ts.SignatureKind.Call ? type.getCallSignatures() : type.getConstructSignatures(),
  getTypeArguments: () => [],
  isArrayType: () => false,
  isTupleType: () => false,
  getNonNullableType: present,
  getAwaitedType: awaitedType,
  getBaseTypeOfLiteralType: (type) => type,
  isTypeAssignableTo: (source, target) => source === target || source === ANY || target === ANY,
  typeToString: nameOfType,
};

export interface OpenMembers {
  /** Whether the flow cannot tell which member `key` of a class `node` is, or that it is none. */
  readonly leavesMemberOpen: (node: ts.AccessExpression, key: string) => boolean;
}

/** The answers about names, and (#9554) about types where `findTypes` finds them. */
export function ownChecker(
  program: NamedFiles,
  entry: ts.SourceFile,
  findTypes?: FindTypes,
): ts.TypeChecker & OpenMembers & ForgetsTypes {
  const { names, modules, library, aliased, aliasedAt, symbolAt, calleeOf } = ownSymbols(program, (...asked) =>
    foundMember(...asked),
  );

  const found = new Map<ts.SourceFile, FoundTypes>();
  const flowOf = (node: ts.Node): FoundTypes => {
    const source = node.getSourceFile();
    let inSource = found.get(source);
    if (!inSource) found.set(source, (inSource = findTypes!(source, checker, entry)));
    return inSource;
  };
  const types = findTypes && valueTypes(flowOf, calleeOf);
  /** The member that the flow finds. */
  const foundMember: FindMember = (node, receiver, key) => {
    if (!types) return undefined;
    const flow = flowOf(node);
    const [member, ...others] = (flow.membersOf(receiver, key) ?? []).flatMap(
      (declaration) => symbolOf(declaration) ?? [],
    );
    if (member) return others.length === 0 ? member : eitherOf([member, ...others]);
    const isNamed = ts.isPropertyAccessExpression(node);
    const holder = WRAPPERS.get(types.ofExpression(receiver).flags) ?? (isNamed ? flow.holderOf(node) : undefined);
    return holder ? library.member(holder, key) : undefined;
  };
  const writtenResult = (fn: ts.SignatureDeclaration): ts.Type | undefined => {
    const annotation = fn.type ?? ts.getJSDocReturnType(fn);
    return annotation && read(annotation);
  };
  const resultOf = (fn: ts.SignatureDeclaration): ts.Type => writtenResult(fn) ?? types?.ofResult(fn) ?? ANY;
  const signatureOf = (declaration: ts.SignatureDeclaration): ts.Signature => {
    const parameters = declaration.parameters.flatMap((parameter) => {
      const symbol = symbolOf(parameter);
      return symbol && symbol.name !== "this" ? symbol : [];
    });
    return {
      declaration,
      parameters,
      getParameters: () => parameters,
      getDeclaration: () => declaration,
      getReturnType: () => resultOf(declaration),
    } as unknown as ts.Signature;
  };

  const ofValue = (name: ts.EntityName): ts.Type => {
    const symbol = aliasedAt(name);
    return symbol ? declaredType(symbol) : ANY;
  };
  const read = annotationTypes({ getSymbolAtLocation: symbolAt, getAliasedSymbol: aliased }, signatureOf, ofValue);
  const functionType = (...declarations: readonly ts.SignatureDeclaration[]): ts.Type =>
    objectType("Function", { calls: declarations.map(signatureOf) });
  const declaredType = declaredValueTypes(read, functionType, aliasedAt);
  const ofSymbol = (symbol: ts.Symbol): ts.Type => declaredType(aliased(symbol));

  const answers: Partial<ts.TypeChecker> = {
    ...ABOUT_TYPES,
    getSymbolAtLocation: symbolAt,
    resolveName: names.named,
    getSymbolsInScope: names.around,
    getMergedSymbol: names.merged,
    getAliasedSymbol: aliased,
    getImmediateAliasedSymbol: modules.target,
    getExportsOfModule: (module) => [...modules.exportsOf(module)],
    getExportSpecifierLocalTargetSymbol(node) {
      if (ts.isIdentifier(node)) return names.named(node.text, node, ANY_MEANING);
      const symbol = modules.specified(node);
      return symbol && (node.parent.parent.moduleSpecifier ? modules.resolved(symbol) : symbol);
    },
    getShorthandAssignmentValueSymbol: (node) =>
      node && ts.isShorthandPropertyAssignment(node)
        ? names.named(node.name.text, node.name, SymbolFlags.Value | SymbolFlags.Alias)
        : undefined,
    getTypeAtLocation(node) {
      if (ts.isTypeNode(node)) return read(node);
      const binding = isWhole(node) ? node : isWhole(node.parent) && node.parent.name === node && node.parent;
      if (isDeclared(node)) return (binding && binding.type && keywordType(binding.type)) || LIBRARY_OBJECT;
      if (binding) return types?.ofBinding(binding) ?? ANY;
      if (!types || !ts.isExpression(node)) return ANY;
      // (#10147) The left side of `a = v` has no value. Its type says what the variable takes.
      const target = isPlainAssignmentTarget(node) ? aliasedAt(node)?.valueDeclaration : undefined;
      return target && isWhole(target) ? types.ofBinding(target) : types.ofExpression(node);
    },
    getTypeFromTypeNode: read,
    getTypeOfSymbol: ofSymbol,
    getTypeOfSymbolAtLocation: ofSymbol,
    getSignatureFromDeclaration: signatureOf,
    getReturnTypeOfSignature: ({ declaration }) => resultOf(declaration as ts.SignatureDeclaration),
    getResolvedSignature(call) {
      const callee = calleeOf(call);
      if (!callee) return undefined;
      const variable = ts.isVariableDeclaration(callee) ? callee.initializer : callee;
      const fn = isDeclared(callee) ? library.called(callee) : variable;
      return fn && ts.isFunctionLike(fn) ? signatureOf(fn) : undefined;
    },
  };
  const leavesMemberOpen: OpenMembers["leavesMemberOpen"] = (node, key) =>
    !types || flowOf(node).membersOf(skipOuterExpressions(node.expression), key) === undefined;
  const forgetTypes = (): void => {
    found.clear();
    findTypes?.forget?.();
  };
  const checker = Object.assign(answers as ts.TypeChecker, { leavesMemberOpen, forgetTypes });
  return checker;
}
