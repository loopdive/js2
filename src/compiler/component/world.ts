// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One checked boundary for the WIT text and the core adapter, before TypeScript erasure. */
import { programTypeChecker } from "../../checker/program-type-checker.js";
import type { MultiTypedAST } from "../../checker/index.js";
import type { CompileOptions } from "../../index.js";
import { ts } from "../../ts-api.js";
import type { BridgedExport } from "../../value-bridge-exports.js";
import { takesOnlyNumbers } from "../../value-bridge-handles.js";
import {
  baseNameWithoutExtension,
  preparedWitIdentifier,
  preparedWitName,
  preparedWitPackage,
  renderWitWorld,
} from "../../wit-generator.js";

interface Field {
  key: string;
  name: string;
  type: Value;
}

interface Case {
  tag: string;
  name: string;
  payload?: Value;
}

export type Value =
  | { kind: "number" }
  | { kind: "boolean" }
  | { kind: "string" }
  | { kind: "list"; element: Value }
  | { kind: "option"; some: Value; none: "null" | "undefined" }
  | { kind: "variant"; name: string; cases: Case[]; result: boolean }
  | { kind: "record"; name: string; fields: Field[] };

interface BoundaryFunction {
  name: string;
  coreName: string;
  direct: boolean;
  params: Field[];
  result?: Value;
}

export interface ComponentWorld {
  wit: string;
  functions: BoundaryFunction[];
}

function spelling(type: Value): string {
  switch (type.kind) {
    case "number":
      return "f64";
    case "boolean":
      return "bool";
    case "string":
      return "string";
    case "variant": {
      if (!type.result) return type.name;
      const ok = type.cases[0]!.payload;
      const err = type.cases[1]!.payload;
      if (err) return `result<${ok ? spelling(ok) : "_"}, ${spelling(err)}>`;
      return ok ? `result<${spelling(ok)}>` : "result";
    }
    case "record":
      return type.name;
    case "list":
      return `list<${spelling(type.element)}>`;
    case "option":
      return `option<${spelling(type.some)}>`;
  }
}

function namespace() {
  const used = new Set<string>();
  return (key: string) => {
    const name = preparedWitName(key);
    if (!/[a-zA-Z0-9]/.test(key) || !preparedWitIdentifier(name)) throw new Error(`Invalid WIT name '${key}'`);
    if (used.has(name)) throw new Error(`Duplicate WIT name '${name}' after normalizing '${key}'`);
    used.add(name);
    return name;
  };
}

export function componentWorld(
  { program, entryFile }: MultiTypedAST,
  targets: readonly BridgedExport[],
  lost: readonly ts.Symbol[],
  wit: CompileOptions["wit"],
): ComponentWorld {
  const checker = programTypeChecker(program);
  const options = typeof wit === "object" ? wit : {};
  const pkg = options.packageName ?? `js2wasm:${preparedWitName(baseNameWithoutExtension(entryFile.fileName))}`;
  const world = options.worldName ?? "module";
  if (!preparedWitPackage(pkg)) throw new Error(`Invalid WIT package '${pkg}'`);
  if (!preparedWitIdentifier(world)) throw new Error(`Invalid WIT world '${world}'`);
  if (lost.length) throw new Error(`Cannot expose '${lost[0]!.name}' as a component function`);
  if (!targets.length) throw new Error("A standalone component requires an exported function");
  const nameOf = namespace();
  const named: Extract<Value, { kind: "record" | "variant" }>[] = [];
  const resolved = new Map<ts.Type, Value>();
  const active = new Set<ts.Type>();
  const typeOf = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, entryFile);
  function fields(symbols: readonly ts.Symbol[], path: string): Field[] {
    const unique = namespace();
    return symbols.map((symbol) => {
      const key = symbol.name;
      if (key === "__proto__" || symbol.flags & ts.SymbolFlags.Optional || key.startsWith("__@"))
        throw new Error(`Unsupported field or parameter '${path}.${key}'`);
      return { key, name: unique(key), type: value(typeOf(symbol), `${path}.${key}`) };
    });
  }
  function value(type: ts.Type, path: string): Value {
    const known = resolved.get(type);
    if (known) return known;
    if (active.has(type)) throw new Error(`Recursive WIT type at '${path}'`);
    active.add(type);
    const result = describe(type, path);
    active.delete(type);
    resolved.set(type, result);
    return result;
  }
  // jco represents variants as { tag } or { tag, val }. Never guess a tag for a bare union.
  function variant(type: ts.UnionType, path: string): Value {
    const unique = namespace();
    const cases = type.types.map((member): Case => {
      const tag = member.getProperty("tag");
      const val = member.getProperty("val");
      const literal = tag && typeOf(tag);
      if (
        !literal?.isStringLiteral() ||
        member.getProperties().length !== (val ? 2 : 1) ||
        member.getProperties().some((field) => field.flags & ts.SymbolFlags.Optional) ||
        checker.getIndexInfosOfType(member).length ||
        member.getCallSignatures().length
      )
        throw new Error(`Unsupported component union '${checker.typeToString(type)}' at '${path}'`);
      return {
        tag: literal.value,
        name: unique(literal.value),
        payload: val ? value(typeOf(val), path + "." + literal.value) : undefined,
      };
    });
    if (cases.length > 256) throw new Error(`More than 256 cases at '${path}'`);
    const result = cases.length === 2 && cases.some((c) => c.tag === "ok") && cases.some((c) => c.tag === "err");
    if (result && cases[0]!.tag === "err") cases.reverse();
    const entry = {
      kind: "variant" as const,
      name: result ? "" : nameOf(type.aliasSymbol?.name ?? path),
      cases,
      result,
    };
    if (!result) named.push(entry);
    return entry;
  }
  function describe(type: ts.Type, path: string): Value {
    const flags = ts.TypeFlags;
    if (type.flags & flags.NumberLike) return { kind: "number" };
    if (type.flags & flags.BooleanLike) return { kind: "boolean" };
    if (type.flags & flags.StringLike) return { kind: "string" };
    if (type.isUnion()) {
      const nullable = type.types.filter((part) => part.flags & (flags.Null | flags.Undefined));
      if (nullable.length === 1)
        return {
          kind: "option",
          none: nullable[0]!.flags & flags.Null ? "null" : "undefined",
          some: value(checker.getNonNullableType(type), path),
        };
      return variant(type, path);
    }
    if (checker.isArrayType(type) && !checker.isTupleType(type)) {
      const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      if (element) return { kind: "list", element: value(element, path + "[]") };
    }
    const declaration = (type.aliasSymbol ?? type.getSymbol())?.declarations?.[0];
    if (
      declaration &&
      (ts.isInterfaceDeclaration(declaration) ||
        ts.isTypeAliasDeclaration(declaration) ||
        ts.isTypeLiteralNode(declaration)) &&
      !type.getCallSignatures().length &&
      !type.getConstructSignatures().length &&
      !checker.getIndexInfosOfType(type).length &&
      type.getProperties().length
    ) {
      const key = ts.isTypeLiteralNode(declaration) ? path : declaration.name.text;
      const record = { kind: "record" as const, name: nameOf(key), fields: fields(type.getProperties(), path) };
      named.push(record);
      return record;
    }
    throw new Error(`Unsupported component type '${checker.typeToString(type)}' at '${path}'`);
  }

  const module = checker.getSymbolAtLocation(entryFile)!;
  const symbols = new Map(checker.getExportsOfModule(module).map((symbol) => [symbol.name, symbol]));
  const functions = targets.map((target): BoundaryFunction => {
    const coreName = target.exportName;
    const [call, overload] = typeOf(symbols.get(coreName)!).getCallSignatures();
    if (
      !call ||
      overload ||
      call.thisParameter ||
      call.typeParameters?.length ||
      target.hasRest ||
      call.parameters.length !== target.required
    )
      throw new Error(`Expected one fixed, non-generic signature for '${coreName}'`);
    const returned = call.getReturnType();
    const result = returned.flags & ts.TypeFlags.Void ? undefined : value(returned, coreName + ".result");
    const params = fields(call.parameters, coreName);
    const direct =
      takesOnlyNumbers(target) &&
      !target.mayBeAbsent &&
      !target.mayAnswerOther &&
      target.scalars?.result === (result?.kind ?? "void") &&
      params.every(({ type }, index) => type.kind === target.scalars?.params[index]);
    return {
      name: nameOf(coreName),
      coreName,
      direct,
      params,
      result,
    };
  });
  const render = ({ name, type }: Field) => ({ name, type: spelling(type) });
  return {
    functions,
    wit: renderWitWorld(
      pkg,
      world,
      named.map((item) =>
        item.kind === "record"
          ? { name: item.name, fields: item.fields.map(render) }
          : {
              name: item.name,
              cases: item.cases.map(({ name, payload }) => ({ name, type: payload && spelling(payload) })),
            },
      ),
      functions.map(({ name, params, result }) => ({
        name,
        params: params.map(render),
        result: result ? spelling(result) : null,
      })),
    ),
  };
}
