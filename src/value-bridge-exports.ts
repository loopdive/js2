// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8932) Which exports of an entry file need the value bridge, and how a wrapper has to call them. */
import type { DtsEntrypointSeeds, DtsSeedAtom } from "./checker/dts-entrypoint-seeds.js";
import { bodyUsesParameterAsNumber } from "./checker/numeric-parameter-use.js";
import { checkerOracleOf, type TypeOracle } from "./checker/oracle.js";
import {
  TYPED_ARRAY_NAMES,
  PLAIN_NUMBERS_PREFIX,
  type TypedArrayName,
  VALUE_BRIDGE_PREFIX as B,
} from "./shared/contracts/value-bridge-abi.js";
import type { WasmExport } from "./ir/types.js";
import { ts } from "./ts-api.js";
import { containsArguments } from "./shared/identifier-positions.js";

/** One exported function, as the wrapper calls it. */
export interface BridgedExport {
  readonly exportName: string;
  /** What the entry file calls the function. */
  readonly localName: string;
  /** Set when the entry only re-exports it: the module to import it from, and its name there. */
  readonly from?: { readonly specifier: string; readonly name: string };
  /** Per parameter: the typed array it takes. */
  readonly typedArrays: readonly (TypedArrayName | undefined)[];
  /**
   * Per parameter: the union of primitive types it takes (`string | number`), a `CONVERTED` name for an untyped
   * JavaScript parameter, or `undefined` for any other type.
   */
  readonly slots: readonly (string | undefined)[];
  /** Parameters before the first optional one. */
  readonly required: number;
  readonly hasRest: boolean;
  readonly result: TypedArrayName | "any";
  /** The untyped JavaScript function also works as a plain export for a caller that only passes numbers. */
  readonly plainNumbers: boolean;
  /** Set when only strings, numbers and booleans cross, so that typed parameters carry them. */
  readonly scalars?: { readonly params: readonly Scalar[]; readonly result: Scalar };
  /** The function, or its longest overload. */
  readonly declaration?: ts.SignatureDeclaration | ts.JSDocSignature;
  /** The result may be of another type than `scalars` says (`ir-option/export-types.ts`). */
  readonly mayAnswerOther?: boolean;
  /** (#9876) The number may be missing: `undefined`, as for an element past the end of an array. */
  readonly mayBeAbsent?: boolean;
}

/** Only numbers and booleans cross, and none is optional: JavaScript can call the export without the bridge. */
export function takesOnlyNumbers({ scalars, slots, required }: BridgedExport): boolean {
  return (
    scalars !== undefined &&
    required === slots.length &&
    scalars.result !== "string" &&
    !scalars.params.includes("string")
  );
}

export type Scalar = "string" | "number" | "boolean" | "void";

const PLAIN_FLAGS =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Never;

/** A value JavaScript and the module already share: one primitive type, no union across them. */
function crossesUnaided(type: ts.Type): boolean {
  if (!type.isUnion()) return (type.flags & PLAIN_FLAGS) !== 0;
  return [ts.TypeFlags.NumberLike, ts.TypeFlags.BooleanLike].some((like) =>
    type.types.every((member) => (member.flags & like) !== 0),
  );
}

const PRIMITIVES = [
  ["string", ts.TypeFlags.StringLike],
  ["number", ts.TypeFlags.NumberLike],
  ["boolean", ts.TypeFlags.BooleanLike],
  ["bigint", ts.TypeFlags.BigIntLike],
  ["null", ts.TypeFlags.Null],
  ["undefined", ts.TypeFlags.Undefined],
] as const;

/**
 * What an untyped JavaScript parameter is converted to before the call, so that the function keeps its fast parameters:
 * the type that the package's `.d.ts` claims, or a number when the body only uses it as one.
 */
export const CONVERTED = { number: "number", string: "string" } as const;

/** The union of primitive types that the parameter's slot has to tell apart. */
function primitiveUnion(type: ts.Type, hasDefault: boolean): string | undefined {
  // Its declared type leaves out the `undefined` that asks for the default.
  if (hasDefault && (type.flags & ts.TypeFlags.NumberLike) !== 0) return "number | undefined";
  if (!type.isUnion()) return undefined;
  const used = PRIMITIVES.filter(([, flag]) => type.types.some((member) => (member.flags & flag) !== 0));
  const covered = used.reduce((flags, [, flag]) => flags | flag, 0);
  return used.length > 1 && type.types.every((member) => (member.flags & covered) !== 0)
    ? used.map(([name]) => name).join(" | ")
    : undefined;
}

/** The scalar type of a value; an optional parameter's `undefined` is the caller leaving it out. */
export function scalarOf(type: ts.Type, optional = false): Scalar | undefined {
  const members = (type.isUnion() ? type.types : [type]).filter(
    (member) => !optional || (member.flags & ts.TypeFlags.Undefined) === 0,
  );
  const every = (flags: ts.TypeFlags): boolean => members.every((member) => (member.flags & flags) !== 0);
  if (every(ts.TypeFlags.StringLike)) return "string";
  if (every(ts.TypeFlags.NumberLike)) return "number";
  if (every(ts.TypeFlags.BooleanLike)) return "boolean";
  return every(ts.TypeFlags.VoidLike) ? "void" : undefined;
}

export type ResultDoubts = Pick<BridgedExport, "mayAnswerOther" | "mayBeAbsent">;

/** What an exported function takes and returns. */
export interface ExportedFunction {
  readonly signatures: readonly ts.Signature[];
  readonly typeOf: (parameter: ts.Symbol) => ts.Type;
  readonly resultOf: (signature: ts.Signature) => ts.Type;
  /** What the result may be besides. */
  readonly doubtsOf?: (signature: ts.Signature) => ResultDoubts;
}

/** What an export is as a function; without signatures where it is none. */
export type ExportTypes = (exported: ts.Symbol) => ExportedFunction;

/** The checker's own answers, which it also infers. */
export const checkedExportTypes =
  (checker: ts.TypeChecker, entry: ts.SourceFile): ExportTypes =>
  (exported) => ({
    signatures: checker.getTypeOfSymbolAtLocation(exported, entry).getCallSignatures(),
    typeOf: (parameter) => checker.getTypeOfSymbolAtLocation(parameter, entry),
    resultOf: (signature) => signature.getReturnType(),
  });

function scalarSignature(
  { signatures, typeOf, resultOf }: ExportedFunction,
  required: number,
  hasRest: boolean,
): BridgedExport["scalars"] {
  const [signature, overload] = signatures;
  // Two optional parameters allow `undefined` before a value, which a typed parameter cannot carry.
  if (!signature || overload || hasRest || signature.parameters.length - required > 1) return undefined;
  const params = signature.parameters.map((parameter, index) => scalarOf(typeOf(parameter), index >= required));
  const result = scalarOf(resultOf(signature));
  return result && params.every((param) => param !== undefined) ? { params, result } : undefined;
}

function importSource(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  exported: ts.Symbol,
): BridgedExport["from"] | undefined {
  const specifier = exported.declarations?.find(ts.isExportSpecifier);
  const named = specifier?.parent.parent.moduleSpecifier;
  if (specifier && named && ts.isStringLiteral(named)) {
    return { specifier: named.text, name: (specifier.propertyName ?? specifier.name).text };
  }
  if (exported.declarations?.some((declaration) => declaration.getSourceFile() === entry)) return undefined;
  for (const statement of entry.statements) {
    if (!ts.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier) continue;
    const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
    if (module && checker.getExportsOfModule(module).includes(exported)) {
      return { specifier: (statement.moduleSpecifier as ts.StringLiteral).text, name: exported.name };
    }
  }
  return undefined;
}

function isFunctionDeclared(declaration: ts.Declaration, checker: ts.TypeChecker): boolean {
  if (ts.isFunctionDeclaration(declaration)) return true;
  const local = ts.isExportSpecifier(declaration)
    ? checker.getExportSpecifierLocalTargetSymbol(declaration)
    : ts.isExportAssignment(declaration)
      ? checker.getSymbolAtLocation(declaration.expression)
      : undefined;
  return local?.declarations?.every(ts.isFunctionDeclaration) ?? false;
}

/** The entry's own name for an export it declares; `undefined` for an anonymous default export. */
function localNameOf(exported: ts.Symbol): string | undefined {
  for (const declaration of exported.declarations ?? []) {
    if (ts.isExportSpecifier(declaration)) return (declaration.propertyName ?? declaration.name).text;
    if (ts.isExportAssignment(declaration)) {
      return ts.isIdentifier(declaration.expression) ? declaration.expression.text : undefined;
    }
    const name = ts.getNameOfDeclaration(declaration);
    if (name && ts.isIdentifier(name)) return name.text;
  }
  return undefined;
}

function typedArrayOf(type: ts.Type): TypedArrayName | undefined {
  return TYPED_ARRAY_NAMES.find((name) => type.getSymbol()?.name === name);
}

/** The parameters the source declares. A JavaScript function that reads `arguments` has a rest parameter on top. */
function declaredParameters(signature: ts.Signature): readonly ts.ParameterDeclaration[] {
  return (signature.declaration?.parameters ?? []).filter((parameter) => ts.isParameter(parameter));
}

/** The typed array in a result: itself, or what a promise resolves to. */
function resultTypedArray(checker: ts.TypeChecker, type: ts.Type): TypedArrayName | undefined {
  return typedArrayOf(checker.getNonNullableType(checker.getAwaitedType(type) ?? type));
}

/** An exported function whose signature holds data only. */
export interface CallableExport extends Omit<BridgedExport, "localName"> {
  /** `undefined` for an anonymous default export. */
  readonly localName: string | undefined;
  /** JavaScript can call the module's own export as it is. */
  readonly unaided: boolean;
}

/** `export { f as "a name" }` has no wrapper: its name would have to be one. */
export const isIdentifierName = (name: string): boolean => /^[\p{ID_Continue}$]+$/u.test(name);

export function callableExports(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  js: boolean,
  claims?: DtsEntrypointSeeds,
  exportTypes = checkedExportTypes(checker, entry),
): CallableExport[] {
  const module = checker.getSymbolAtLocation(entry);
  if (!module) return [];
  const callable = (type: ts.Type): boolean => checker.getNonNullableType(type).getCallSignatures().length > 0;

  const oracle = checkerOracleOf(checker);
  const exports: CallableExport[] = [];
  for (const exported of checker.getExportsOfModule(module)) {
    const fn = exportTypes(exported);
    const { signatures, typeOf, resultOf } = fn;
    if (signatures.length === 0 || !isIdentifierName(exported.name)) continue;
    const types = signatures.flatMap((signature) => [resultOf(signature), ...signature.parameters.map(typeOf)]);
    // A function cannot cross; such an export keeps handing over the module's own closures.
    if (types.some(callable)) continue;
    const from = importSource(entry, checker, exported);
    // A re-export or `export const f = () => …` is not an export of the module by itself; its wrapper makes it one.
    const isExport =
      !from && (exported.declarations?.every((declaration) => isFunctionDeclared(declaration, checker)) ?? false);
    const localName = from ? `${B}from_${exports.length}` : localNameOf(exported);
    exports.push({
      exportName: exported.name,
      localName,
      from,
      unaided: isExport && types.every(crossesUnaided),
      ...describeCall(fn, oracle, js, localName === undefined ? undefined : claims?.get(localName)),
      result: resultTypedArray(checker, resultOf(signatures[0]!)) ?? "any",
      ...fn.doubtsOf?.(signatures[0]!),
    });
  }
  return exports;
}

function isNumberByUse(oracle: TypeOracle, parameter: ts.ParameterDeclaration, index: number): boolean {
  if (ts.getJSDocType(parameter) || parameter.initializer || parameter.dotDotDotToken) return false;
  return bodyUsesParameterAsNumber(oracle, parameter.parent as ts.FunctionLikeDeclaration, index, { anyValue: true });
}

/**
 * Without the wrapper, the module's own export takes numbers when the body adds or compares its parameters, as it does
 * in a module that has no bridge.
 */
function looksLikeNumbers(oracle: TypeOracle, signature: ts.Signature, returned: ts.Type): boolean {
  const result = scalarOf(returned);
  const untyped = (returned.flags & ts.TypeFlags.Any) !== 0;
  return (
    (untyped || result === "number" || result === "boolean") &&
    declaredParameters(signature).every(
      (parameter, index) =>
        !ts.getJSDocType(parameter) &&
        !parameter.initializer &&
        bodyUsesParameterAsNumber(oracle, parameter.parent as ts.FunctionLikeDeclaration, index, {
          isNumericFunction: () => true,
        }),
    )
  );
}

const declaresRest = (signature: ts.Signature): boolean =>
  declaredParameters(signature).at(-1)?.dotDotDotToken !== undefined;

/** Whether a function may use more arguments than its parameters take: its code reads `arguments`, or is not known. */
const takesMore = ({ declaration }: ts.Signature, js: boolean): boolean =>
  !declaration || (js && !ts.isArrowFunction(declaration) && ts.forEachChild(declaration, containsArguments) === true);

/** What a wrapper has to know about the parameters to call the function. */
function describeCall(
  types: ExportedFunction,
  oracle: TypeOracle,
  js: boolean,
  claims: readonly (DtsSeedAtom | null)[] | undefined,
): Pick<BridgedExport, "slots" | "typedArrays" | "required" | "hasRest" | "plainNumbers" | "scalars" | "declaration"> {
  const { signatures, typeOf, resultOf } = types;
  const longest = signatures.reduce((a, b) => (b.parameters.length > a.parameters.length ? b : a));
  const hasRest = signatures.some((signature) => declaresRest(signature) || takesMore(signature, js));
  /** A slot of its own takes the arguments behind the parameters. */
  const unnamed = hasRest && !declaresRest(longest) ? [undefined] : [];
  const optional = signatures.flatMap((signature) =>
    declaredParameters(signature).flatMap((parameter, index) =>
      parameter.questionToken || parameter.initializer ? [index] : [],
    ),
  );
  // Fixed parameters may still be omitted.
  const required = hasRest
    ? 0
    : Math.min(longest.parameters.length, ...optional, ...signatures.map(({ parameters }) => parameters.length));
  const slotOf = (parameter: ts.Symbol, index: number): string | undefined => {
    if (signatures.length > 1) return undefined;
    const declared = declaredParameters(longest)[index];
    if (!js) return primitiveUnion(typeOf(parameter), declared?.initializer !== undefined);
    const claim = claims?.[index];
    if (claim) return claim === "f64" ? CONVERTED.number : CONVERTED.string;
    return declared && isNumberByUse(oracle, declared, index) ? CONVERTED.number : undefined;
  };
  const slots = [...longest.parameters.map(slotOf), ...unnamed];
  return {
    slots,
    plainNumbers:
      js &&
      !hasRest &&
      slots.includes(undefined) &&
      signatures.length === 1 &&
      looksLikeNumbers(oracle, longest, resultOf(longest)),
    typedArrays: [...longest.parameters.map((parameter) => typedArrayOf(typeOf(parameter))), ...unnamed],
    required,
    hasRest,
    scalars: scalarSignature(types, required, hasRest),
    declaration: longest.declaration,
  };
}

/** Lets the plain-number form of an export (`BridgedExport.plainNumbers`) take over the public name. */
export function publishPlainNumberExports(exports: WasmExport[]): void {
  for (const plain of exports.filter(({ name }) => name.startsWith(PLAIN_NUMBERS_PREFIX))) {
    const name = plain.name.slice(PLAIN_NUMBERS_PREFIX.length);
    const own = exports.findIndex((candidate) => candidate.name === name);
    if (own >= 0) exports.splice(own, 1);
    plain.name = name;
  }
}
