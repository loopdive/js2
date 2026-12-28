// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One checked boundary for the WIT text and the core adapter, before TypeScript erasure. */
import { type Channel, type Convert, type Field, type Value, boundaryTypes, namespace, spelling } from "./types.js";
import { programTypeChecker } from "../../checker/program-type-checker.js";
import type { MultiTypedAST } from "../../checker/index.js";
import type { CompileOptions } from "../../index.js";
import { ts } from "../../ts-api.js";
import { type BridgedExport, takesOnlyNumbers } from "../../value-bridge-exports.js";
import {
  baseNameWithoutExtension,
  preparedWitIdentifier,
  preparedWitName,
  preparedWitPackage,
  qualifiedWitInterface,
  renderWitWorld,
} from "../../wit-generator.js";

export interface BoundaryFunction {
  types: ReadonlySet<string>;
  async: boolean;
  group?: string;
  name: string;
  coreName: string;
  direct: boolean;
  params: Field[];
  result?: Value;
}

export interface ComponentWorld {
  wit: string;
  jspi: boolean;
  named: Value[];
  guest: Set<string>;
  owners: Map<string, string>;
  imports: BoundaryFunction[];
  wide: boolean;
  character: boolean;
  resources: (string | Channel)[];

  functions: BoundaryFunction[];
}

// A resource belongs to exactly one interface. WIT also forbids returning
// borrows hidden inside options, tuples, records or variant payloads.
function walk(type: Value, visit: (item: Value) => void, seen = new Set<Value>()) {
  if (seen.has(type)) return;
  seen.add(type);
  visit(type);
  const next = (item: Value) => walk(item, visit, seen);
  switch (type.kind) {
    case "record":
      for (const field of type.fields) next(field.type);
      break;
    case "tuple":
      type.items.forEach(next);
      break;
    case "list":
      next(type.element);
      break;
    case "option":
      next(type.some);
      break;
    case "variant":
      for (const arm of type.cases) if (arm.payload) next(arm.payload);
      break;
  }
}

export function componentWorld(
  { program, entryFile }: MultiTypedAST,
  targets: readonly BridgedExport[],
  lost: readonly ts.Symbol[],
  wit: CompileOptions["wit"],
  jspi = false,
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
  const types = boundaryTypes(checker, entryFile, nameOf);
  const { resources, resourceNames, handle, fields, value, typeOf, named } = types;
  const module = checker.getSymbolAtLocation(entryFile)!;
  const symbols = new Map(checker.getExportsOfModule(module).map((symbol) => [symbol.name, symbol]));
  const owners = new Map<string, string>();

  function signature(coreName: string, symbol: ts.Symbol, target?: BridgedExport, group?: string): BoundaryFunction {
    const [call, overload] = typeOf(symbol).getCallSignatures();
    if (
      !call ||
      overload ||
      call.thisParameter ||
      call.typeParameters?.length ||
      (target && (target.hasRest || call.parameters.length !== target.required)) ||
      call.parameters.some(
        (p) =>
          p.valueDeclaration &&
          ts.isParameter(p.valueDeclaration) &&
          (p.valueDeclaration.initializer || p.valueDeclaration.dotDotDotToken),
      )
    )
      throw new Error(`Expected one fixed, non-generic signature for '${coreName}'`);
    const name = group ? namespace()(coreName) : nameOf(coreName);
    let channelIndex = 0;
    const boundary: Convert = (type, path, annotation) => {
      const marker = type.getSymbol()?.name;
      if (marker !== "WitStream" && marker !== "WitFuture") return value(type, path, annotation);
      const kind = marker === "WitStream" ? "stream" : "future";
      const [item] = checker.getTypeArguments(type as ts.TypeReference);
      if (!item) throw new Error("Missing " + kind + " element at " + path);
      const element = value(
        item,
        path + "-item",
        annotation && ts.isTypeReferenceNode(annotation) ? annotation.typeArguments?.[0] : undefined,
      );
      const module = target ? "[export]$root" : (group?.replace(/^%/, "") ?? "$root");
      const suffix = `${channelIndex++}]${name.replace(/^%/, "")}`;
      return handle(kind + "<" + spelling(element) + ">", { kind, element, module, suffix });
    };
    const params = fields(call.parameters, coreName, boundary);
    const signatureResult = call.getReturnType();
    const async = signatureResult.getSymbol()?.name === "Promise";
    const node = call.getDeclaration()?.type;
    const annotation = node && ts.isTypeNode(node) ? node : undefined;
    const returned = async ? checker.getAwaitedType(signatureResult)! : signatureResult;

    const result =
      returned.flags & ts.TypeFlags.Void
        ? undefined
        : boundary(
            returned,
            coreName + ".result",
            annotation && async && ts.isTypeReferenceNode(annotation) ? annotation.typeArguments?.[0] : annotation,
          );
    const references = new Set<string>();
    function check(item: Value, output: boolean) {
      if ("name" in item && item.kind !== "handle" && item.kind !== "numeric" && item.name) references.add(item.name);
      if (item.kind !== "handle") return;
      if (output && item.borrow) throw new Error("Cannot return a borrowed resource");
      const resource = resources[item.id]!;
      if (typeof resource !== "string") {
        walk(resource.element, (element) => check(element, true));
        return;
      }
      if (types.guest.has(item.name)) return;
      const owner = group ?? "$root";
      if (owners.has(item.name) && owners.get(item.name) !== owner)
        throw new Error("Resource crosses WIT interfaces: " + item.name);
      owners.set(item.name, owner);
    }
    for (const param of params) walk(param.type, (v) => check(v, false));
    if (result) walk(result, (v) => check(v, true));

    const direct =
      !!target &&
      imports.length === 0 &&
      !async &&
      takesOnlyNumbers(target) &&
      !target.mayBeAbsent &&
      !target.mayAnswerOther &&
      target.scalars?.result === (result?.kind ?? "void") &&
      params.every(({ type }, index) => type.kind === target.scalars?.params[index]);
    return {
      name,
      types: references,
      async,
      group,
      coreName,
      direct,
      params,
      result,
    };
  }
  const imports: BoundaryFunction[] = [];
  const groups = new Map<string, Set<string>>();
  for (const statement of entryFile.statements) {
    if (!ts.isFunctionDeclaration(statement)) continue;
    const tag = ts.getJSDocTags(statement).find((tag) => tag.tagName.text === "witImport");
    if (!tag) continue;
    if (statement.body || !statement.name || !(ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Ambient))
      throw new Error("@witImport requires declare function");
    const group = typeof tag.comment === "string" ? tag.comment.trim() : undefined;
    const fn = signature(statement.name.text, checker.getSymbolAtLocation(statement.name)!, undefined, group);
    if (group) {
      if (!preparedWitIdentifier(group) && !qualifiedWitInterface(group))
        throw new Error("Invalid WIT interface name " + group);
      if (!groups.has(group)) {
        if (!group.includes("/")) nameOf(group);
        groups.set(group, new Set());
      }
      const names = groups.get(group)!;
      if (names.has(fn.name)) throw new Error("Duplicate WIT import " + fn.name);
      names.add(fn.name);
    }
    imports.push(fn);
  }
  if (types.guest.size) throw new Error("@witResource belongs to the exported interface");
  const functions = targets.map((target) => signature(target.exportName, symbols.get(target.exportName)!, target));
  if (types.guest.size) {
    for (const entry of resources)
      if (typeof entry !== "string" && entry.module === "[export]$root") entry.module = "[export]objects";
  }
  if (jspi && resources.some((r) => typeof r !== "string"))
    throw new Error("Use native component async for future and stream endpoints");
  const render = ({ name, type }: Field) => ({ name, type: spelling(type) });
  const renderFunction = ({ name, params, result, async, group, types }: BoundaryFunction) => ({
    name,
    types,
    params: params.map(render),
    result: result ? spelling(result) : null,
    async: async && !jspi,
    group,
  });
  return {
    functions,
    jspi,
    imports,
    wide: types.wide,
    named: named.filter(
      (t) =>
        imports.some((fn) => fn.types.has(t.name)) ||
        (!types.guest.size && functions.some((fn) => fn.types.has(t.name))),
    ),
    owners,
    guest: types.guest,
    resources,
    character: types.character,
    wit: renderWitWorld(
      pkg,
      world,
      named.map((item) =>
        item.kind === "record" || item.kind === "flags"
          ? { name: item.name, fields: item.fields.map(render), flags: item.kind === "flags" }
          : {
              name: item.name,
              enumeration: item.kind === "enum",
              cases: item.cases.map(({ name, payload }) => ({ name, type: payload && spelling(payload) })),
            },
      ),
      functions.map(renderFunction),
      new Set([...resourceNames.values()].filter((n) => !types.guest.has(n))),
      imports.map(renderFunction),
      types.guest,
      owners,
    ),
  };
}
