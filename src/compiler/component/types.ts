// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Keep source annotations for aliases that the TypeScript checker erases. */
import { aliasedSymbolAt } from "../../shared/aliased-symbol.js";
import { ts } from "../../ts-api.js";
import { preparedWitIdentifier, preparedWitName } from "../../wit-generator.js";
export interface Field {
  key: string;
  name: string;
  type: Value;
}

interface Case {
  tag: string;
  name: string;
  payload?: Value;
}

type Numeric = "s8" | "u8" | "s16" | "u16" | "s32" | "u32" | "f32" | "s64" | "u64";
export type Value =
  | { kind: "numeric"; name: Numeric }
  | { kind: "tuple"; items: Value[] }
  | { kind: "handle"; name: string; borrow: boolean; id: number }
  | { kind: "char" }
  | { kind: "flags"; name: string; fields: Field[] }
  | { kind: "enum"; name: string; cases: Case[] }
  | { kind: "number" }
  | { kind: "boolean" }
  | { kind: "string" }
  | { kind: "list"; element: Value }
  | { kind: "option"; some: Value; none: "null" | "undefined" }
  | { kind: "variant"; name: string; cases: Case[]; result: boolean }
  | { kind: "record"; name: string; fields: Field[] };

export interface Channel {
  kind: "future" | "stream";
  element: Value;
  module: string;
  suffix: string;
}
export function spelling(type: Value): string {
  switch (type.kind) {
    case "numeric":
      return type.name;
    case "tuple":
      return "tuple<" + type.items.map(spelling).join(", ") + ">";
    case "handle":
      return type.borrow ? `borrow<${type.name}>` : type.name;
    case "char":
      return "char";
    case "enum":
    case "flags":
      return type.name;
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

export function namespace() {
  const used = new Set<string>();
  return (key: string) => {
    const name = preparedWitName(key);
    if (!/[a-zA-Z0-9]/.test(key) || !preparedWitIdentifier(name)) throw new Error(`Invalid WIT name '${key}'`);
    if (used.has(name)) throw new Error(`Duplicate WIT name '${name}' after normalizing '${key}'`);
    used.add(name);
    return name;
  };
}

export type Convert = (type: ts.Type, path: string, annotation?: ts.TypeNode) => Value;
export function boundaryTypes(checker: ts.TypeChecker, entryFile: ts.SourceFile, nameOf: ReturnType<typeof namespace>) {
  const named: Extract<Value, { kind: "record" | "variant" | "flags" | "enum" }>[] = [];
  const resources: (string | Channel)[] = [];
  const handles = new Map<string, number>();
  function handle(name: string, resource: string | Channel, borrow = false): Value {
    if (!handles.has(name)) handles.set(name, resources.push(resource) - 1);
    return { kind: "handle", name, id: handles.get(name)!, borrow };
  }
  const guest = new Set<string>();
  const resourceNames = new Map<ts.Symbol, string>();
  let wide = false;
  let character = false;
  const resolved = new Map<ts.Type, Value>();
  const active = new Set<ts.Type>();
  const typeOf = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, entryFile);

  function fields(symbols: readonly ts.Symbol[], path: string, convert: Convert = value): Field[] {
    const unique = namespace();
    return symbols.map((symbol) => {
      const key = symbol.name;
      if (key === "__proto__" || symbol.flags & ts.SymbolFlags.Optional || key.startsWith("__@"))
        throw new Error(`Unsupported field or parameter '${path}.${key}'`);
      const declaration = symbol.valueDeclaration;
      const annotation =
        declaration && (ts.isParameter(declaration) || ts.isPropertySignature(declaration))
          ? declaration.type
          : undefined;
      return { key, name: unique(key), type: convert(typeOf(symbol), `${path}.${key}`, annotation) };
    });
  }
  function value(type: ts.Type, path: string, annotation?: ts.TypeNode): Value {
    // The checker interns primitive types. Read the alias before consulting the structural cache.
    while (annotation && ts.isParenthesizedTypeNode(annotation)) annotation = annotation.type;
    if (annotation && ts.isTypeReferenceNode(annotation)) {
      const alias = aliasedSymbolAt(checker, annotation.typeName)?.declarations?.find(ts.isTypeAliasDeclaration);
      const name = alias?.name.text;
      if (name === "char" && alias?.type.kind === ts.SyntaxKind.StringKeyword) {
        character = true;
        return { kind: "char" };
      }
      if (name && /^(?:[isu](?:8|16|32|64)|f32)$/.test(name)) {
        const bigint = name.endsWith("64");
        if (alias.type.kind !== (bigint ? ts.SyntaxKind.BigIntKeyword : ts.SyntaxKind.NumberKeyword))
          throw new Error("Wrong base type for " + name);
        wide ||= bigint;
        return { kind: "numeric", name: name.replace(/^i/, "s") as Numeric };
      }
      if (name === "Borrow" || name === "Own") {
        const [item] = annotation.typeArguments ?? [];
        const symbol = item && ts.isTypeReferenceNode(item) && aliasedSymbolAt(checker, item.typeName);
        if (!symbol || !symbol.declarations?.some(ts.isInterfaceDeclaration))
          throw new Error("Expected a resource interface at " + path);
        if (!resourceNames.has(symbol)) resourceNames.set(symbol, nameOf(symbol.name));
        const key = resourceNames.get(symbol)!;
        if (
          symbol.declarations?.some((decl) => ts.getJSDocTags(decl).some((tag) => tag.tagName.text === "witResource"))
        )
          guest.add(key);
        return handle(key, key, name === "Borrow");
      }
    }
    if (active.has(type)) throw new Error(`Recursive WIT type at '${path}'`);
    active.add(type);
    const result = nested(type, path, annotation);
    active.delete(type);
    return result;
  }

  function nested(type: ts.Type, path: string, annotation?: ts.TypeNode): Value {
    if (annotation && ts.isTypeReferenceNode(annotation)) {
      const alias = aliasedSymbolAt(checker, annotation.typeName)?.declarations?.find(ts.isTypeAliasDeclaration);
      if (alias && !alias.typeParameters) annotation = alias.type;
    }
    if (type.isUnion() && annotation && ts.isUnionTypeNode(annotation)) {
      const members = annotation.types.filter(
        (part) => !(checker.getTypeFromTypeNode(part).flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
      );
      const nullable = type.types.filter((part) => part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
      if (nullable.length === 1 && members.length === 1)
        return {
          kind: "option",
          none: nullable[0]!.flags & ts.TypeFlags.Null ? "null" : "undefined",
          some: value(checker.getNonNullableType(type), path, members[0]),
        };
    }
    if (checker.isTupleType(type)) {
      const ref = type as ts.TupleTypeReference;
      if (ref.target.elementFlags.some((flag) => flag !== ts.ElementFlags.Required) || !ref.target.fixedLength)
        throw new Error("Expected a nonempty fixed tuple at " + path);
      return {
        kind: "tuple",
        items: checker
          .getTypeArguments(ref)
          .map((part, i) =>
            value(
              part,
              path + "-" + i,
              annotation && ts.isTupleTypeNode(annotation) ? annotation.elements[i] : undefined,
            ),
          ),
      };
    }
    if (checker.isArrayType(type) && annotation) {
      const element = ts.isArrayTypeNode(annotation)
        ? annotation.elementType
        : ts.isTypeReferenceNode(annotation)
          ? annotation.typeArguments?.[0]
          : undefined;
      const inner = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      if (inner && element) return { kind: "list", element: value(inner, path + "[]", element) };
    }
    const known = resolved.get(type);
    if (known) return known;
    const result = describe(type, path);
    resolved.set(type, result);
    return result;
  }
  // jco represents variants as { tag } or { tag, val }. Never guess a tag for a bare union.
  function variant(type: ts.UnionType, path: string): Value {
    const unique = namespace();
    const cases = type.types.map((member): Case => {
      if (member.isStringLiteral()) return { name: unique(member.value), tag: member.value };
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
        payload: val
          ? value(
              typeOf(val),
              path + "." + literal.value,
              val.valueDeclaration && ts.isPropertySignature(val.valueDeclaration)
                ? val.valueDeclaration.type
                : undefined,
            )
          : undefined,
      };
    });
    if (cases.length > 256) throw new Error(`More than 256 cases at '${path}'`);
    if (type.types.some((member) => member.isStringLiteral())) {
      if (!type.types.every((member) => member.isStringLiteral())) throw new Error("Mixed enum and variant at " + path);
      const entry = { kind: "enum" as const, name: nameOf(type.aliasSymbol?.name ?? path), cases };
      named.push(entry);
      return entry;
    }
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
    if (checker.isArrayType(type)) {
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
      const flags = ts.getJSDocTags(declaration).some((t) => t.tagName.text === "witFlags");
      const members = fields(type.getProperties(), path);
      if (flags && members.some((f) => f.type.kind !== "boolean")) throw new Error("Expected boolean flags at " + path);
      const record = { kind: flags ? ("flags" as const) : ("record" as const), name: nameOf(key), fields: members };
      named.push(record);
      return record;
    }
    throw new Error(`Unsupported component type '${checker.typeToString(type)}' at '${path}'`);
  }

  return {
    resources,
    resourceNames,
    guest,
    handle,
    fields,
    value,
    typeOf,
    named,
    get wide() {
      return wide;
    },
    get character() {
      return character;
    },
  };
}
