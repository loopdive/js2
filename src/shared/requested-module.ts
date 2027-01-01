// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9014) The module an `import`, an `export … from` or an `import()` requests: its specifier and its attributes. */
import { ts } from "../ts-api.js";
import { moduleBesideScript, MODULE_TYPES, type ModuleType, typedModuleName } from "./contracts/typed-module.js";

/** `other`: an attribute or a type no module has, or attributes only the run time knows. */
export type RequestedType = ModuleType | "javascript" | "other";

export function requestedType(node: ts.Node): RequestedType {
  const attributes = requestedAttributes(node);
  return attributes ? typeOfAttributes(attributes) : "other";
}

/** Literal attributes in source order. A caller that needs the values
 * must still check each initializer. */
export function requestedAttributes({ parent }: ts.Node, ignoreOtherOptions = false): readonly Attribute[] | undefined {
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent))
    return parent.attributes?.elements.map(({ name, value }) => [name, value] as const) ?? [];
  const options = ts.isCallExpression(parent) ? parent.arguments[1] : undefined;
  if (!options) return [];
  const written = entriesOf(options);
  if (!written || (ignoreOtherOptions && written.some(([name]) => name.text === "__proto__"))) return;
  const entries = ignoreOtherOptions ? written.filter(([name]) => name.text === "with") : written;
  if (!entries.length) return [];
  const [[name, value]] = entries as [Attribute];
  return entries.length === 1 && name.text === "with" ? entriesOf(value) : undefined;
}

/**
 * The names the module `specifier` requests is looked up by: as its attributes ask, else the file under any type.
 * TypeScript resolves a specifier once per source, so what it finds says which file; `programModuleOf` picks the type.
 * A Script is no module, so the module of the same file comes first.
 */
export function requestedModuleNames(specifier: ts.StringLiteralLike): readonly string[] {
  const type = requestedType(specifier);
  const typed = MODULE_TYPES.map((other) => typedModuleName(specifier.text, other));
  const names = [moduleBesideScript(specifier.text), specifier.text, ...typed];
  return type === "javascript" || type === "other" ? names : [typedModuleName(specifier.text, type), ...names];
}

type Attribute = readonly [name: ts.Identifier | ts.StringLiteral, value: ts.Expression];

/** The `name: value` pairs of an object literal that holds nothing else. */
function entriesOf(node: ts.Expression): readonly Attribute[] | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const entries = node.properties.flatMap((property): Attribute[] =>
    ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      ? [[property.name, property.initializer]]
      : [],
  );
  return entries.length === node.properties.length ? entries : undefined;
}

function typeOfAttributes(attributes: readonly Attribute[]): RequestedType {
  if (attributes.length === 0) return "javascript";
  const [[name, value]] = attributes as [Attribute];
  if (attributes.length > 1 || name.text !== "type" || !ts.isStringLiteralLike(value)) return "other";
  return MODULE_TYPES.find((type) => type === value.text) ?? "other";
}
