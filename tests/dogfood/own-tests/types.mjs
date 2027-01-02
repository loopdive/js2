// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The type definitions of a package, found as TypeScript finds them: its own, or else those of DefinitelyTyped. They
// describe what each exported function takes and returns, in the form that `frameworks/returns.js` checks.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

import { cacheRoot } from "../popular/setup.mjs";
import { SPECIFIER, testDependencies } from "./checkout.mjs";

/** The checks count as tests of this file, and not as the package's own. */
export const TYPES_FILE = "type definitions";

const OPTIONS = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ESNext,
  strict: true,
  noEmit: true,
  types: [],
};
/** How deep the descriptions go into objects, and with too large ones how deep instead. Deeper objects may hold anything. */
const DEPTHS = [2, 1];
const TOO_LARGE = 500_000;
/** One of more types than this may be anything: the nodes of a syntax tree say too little for their size. */
const MANY = 30;

/** @returns {{ file: string, from: string } | undefined} the definitions of an installed package and whose they are */
export function definitionsOf(name) {
  const find = (specifier, directory) => {
    const from = join(directory, "importer.mts");
    const found = ts.resolveModuleName(specifier, from, OPTIONS, ts.sys).resolvedModule;
    return found && /\.d\.[cm]?ts$/.test(found.extension)
      ? { file: found.resolvedFileName, from: found.packageId?.name ?? specifier }
      : undefined;
  };
  return find(name, cacheRoot()) ?? find(`@types/${name.replace(/^@(.*)\//, "$1__")}`, testDependencies());
}

const NAMES = [
  [ts.TypeFlags.StringLike, "string"],
  [ts.TypeFlags.NumberLike, "number"],
  [ts.TypeFlags.BooleanLike, "boolean"],
  [ts.TypeFlags.BigIntLike, "bigint"],
  [ts.TypeFlags.ESSymbolLike, "symbol"],
  [ts.TypeFlags.Undefined, "undefined"],
];

function describer(program, source, allDepth) {
  const checker = program.getTypeChecker();
  const isBuiltIn = ({ declarations = [] } = {}) =>
    declarations.some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()));
  const typeOf = (symbol) => checker.getTypeOfSymbolAtLocation(symbol, source);

  function describe(declared, depth) {
    const type = checker.getBaseConstraintOfType(declared) ?? declared;
    if (type.isUnion() && type.types.length > MANY) return null;
    if (type.isUnion()) return either(type.types.map((part) => describe(part, depth)));
    if (type.isStringLiteral() || type.isNumberLiteral()) return { is: type.value };
    if (type.flags & ts.TypeFlags.BooleanLiteral) return { is: type.intrinsicName === "true" };
    if (type.flags & ts.TypeFlags.Null) return { is: null };
    for (const [flag, name] of NAMES) if (type.flags & flag) return name;
    if (type.isIntersection()) return all(type.types.map((part) => describe(part, depth)));
    return type.flags & ts.TypeFlags.Object ? describeObject(type, depth) : null;
  }

  function describeObject(type, depth) {
    if (type.getCallSignatures().length > 0) return "function";
    const { symbol } = type;
    const describeInside = (part) => describe(part, depth - 1);
    if (checker.isTupleType(type) && depth > 0) {
      const { fixedLength, minLength, hasRestElement } = type.target;
      const parts = checker.getTypeArguments(type).slice(0, fixedLength);
      return { tuple: parts.map(describeInside), least: minLength, most: hasRestElement ? null : fixedLength };
    }
    if (checker.isTupleType(type) || checker.isArrayType(type))
      return { array: depth > 0 ? describeInside(checker.getTypeArguments(type)[0]) : null };
    // A class of the language, such as Map: its instances say so themselves.
    if (symbol && symbol.flags & ts.SymbolFlags.Variable && isBuiltIn(symbol) && symbol.name !== "Object")
      return { instanceOf: symbol.name.endsWith("Error") ? "Error" : symbol.name };
    if (depth === 0) return { properties: {}, optional: [] };
    const members = type.getProperties().filter((member) => !member.name.startsWith("__") && !isBuiltIn(member));
    return {
      properties: Object.fromEntries(members.map((member) => [member.name, describeInside(typeOf(member))])),
      optional: members.filter((member) => member.flags & ts.SymbolFlags.Optional).map((member) => member.name),
    };
  }

  function signature(call) {
    const parameters = call.getParameters();
    const hasRest = call.declaration?.parameters.at(-1)?.dotDotDotToken !== undefined;
    const types = parameters.map((parameter) => describe(typeOf(parameter), allDepth));
    const rest = hasRest ? types.pop() : undefined;
    const isOptional = ({ valueDeclaration }) =>
      valueDeclaration && ts.isParameter(valueDeclaration) && checker.isOptionalParameter(valueDeclaration);
    const firstOptional = parameters.slice(0, types.length).findIndex(isOptional);
    return {
      parameters: types,
      required: firstOptional < 0 ? types.length : firstOptional,
      ...(hasRest ? { rest: rest?.array ?? null } : {}),
      returns: call.getReturnType().flags & ts.TypeFlags.Void ? null : describe(call.getReturnType(), allDepth),
    };
  }
  return (symbol) => {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const signatures = target.flags & ts.SymbolFlags.Value ? typeOf(target).getCallSignatures().map(signature) : [];
    // Where any value will do, there is nothing to check.
    return signatures.some(({ returns }) => returns !== null) ? signatures : [];
  };
}

/** A part that may be anything makes the whole anything. */
const either = (parts) => (parts.includes(null) ? null : { oneOf: parts });

/** A string with a brand, `string & { brand: true }`, is a string: the brand exists only in the types. */
function all(parts) {
  const primitives = parts.filter((part) => typeof part === "string" && part !== "function");
  return { allOf: primitives.length > 0 ? primitives : parts };
}

/** What each exported function takes and returns, if that says anything. `""` is the module itself, where it is a function. */
export function signaturesOf(file) {
  const program = ts.createProgram([file], OPTIONS);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const module = checker.getSymbolAtLocation(source);
  if (!module) return {};
  const assigned = module.exports?.get("export=");
  const named = checker.getExportsOfModule(module).map((symbol) => [symbol.name, symbol]);
  const symbols = [...(assigned ? [["", assigned]] : []), ...named];
  const signaturesTo = (depth) => {
    const describe = describer(program, source, depth);
    const functions = symbols.map(([name, symbol]) => [name, describe(symbol)]);
    return Object.fromEntries(functions.filter(([, signatures]) => signatures.length > 0));
  };
  const signatures = signaturesTo(DEPTHS[0]);
  return JSON.stringify(signatures).length > TOO_LARGE ? signaturesTo(DEPTHS[1]) : signatures;
}

const withExtension = (path) =>
  [path, `${path}.js`, `${path}.ts`, path.replace(/\.js$/, ".ts"), join(path, "index.js")].find((candidate) =>
    ts.sys.fileExists(candidate),
  );

/** The files that a package's manifest names as its entry, and the source of that entry. */
function entryFiles(base) {
  const manifest = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
  const paths = (value) =>
    typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(paths) : [];
  const entry = manifest.exports?.["."] ?? (manifest.exports?.["./package.json"] ? undefined : manifest.exports);
  const named = [manifest.main ?? "index.js", manifest.module, ...paths(entry), "src/index.ts"].filter(
    (path) => typeof path === "string" && !/\.d\.[cm]?ts$|\*/.test(path),
  );
  return new Set(named.map((path) => withExtension(resolve(base, path))).filter((path) => /\.[cm]?[jt]s$/.test(path)));
}

/** The definitions of one file of a package: those of the package for its entry, otherwise the ones at its path. */
function definitionsOfFile(target, { base, entries, definitions }) {
  if (entries.has(target)) return definitions.file;
  const path = relative(base, target);
  if (path.startsWith("..") || !/\.[cm]?js$/.test(path)) return undefined;
  const typed = path.replace(/js$/, "ts").replace(/\.([cm]?ts)$/, ".d.$1");
  const file = join(definitions.from.startsWith("@types/") ? dirname(definitions.file) : base, typed);
  return ts.sys.fileExists(file) ? file : undefined;
}

/** The specifier that imports one file from a directory. */
const pathFrom = (directory, file) =>
  relative(directory, file)
    .replaceAll("\\", "/")
    .replace(/^(?!\.\.?\/)/, "./");

/** A module that stands for another and has its functions checked. */
function typedModule({ specifier, label, signatures, isRequired }) {
  const path = JSON.stringify(specifier);
  if (isRequired)
    return `const { checkedModule } = require("../returns.js");
module.exports = checkedModule(${JSON.stringify(label)}, require(${path}), ${JSON.stringify(signatures)});
`;
  const checked = (name, value) =>
    `returns(${JSON.stringify(`${label} ${name}`.trim())}, ${value}, ${JSON.stringify(signatures[name])})`;
  const functions = Object.keys(signatures)
    .filter((name) => /^[\w$]+$/.test(name) && name !== "default")
    .map((name) => `const checked_${name} = ${checked(name, `real.${name}`)};\nexport { checked_${name} as ${name} };`);
  const first = signatures.default ? "default" : "";
  return `import { returns } from "../returns.js";
import * as real from ${path};
export * from ${path};
${functions.join("\n")}
export default ${signatures[first] ? checked(first, "real.default") : "real.default"};
`;
}

/** Makes the test files import checked modules. Answers whose definitions these are and for how many files. */
export function checkReturns({ root, base, name, testFiles }, definitions) {
  if (!definitions) return { from: null, files: 0 };
  const entries = entryFiles(base);
  const directory = join(root, ".own-tests/typed");
  mkdirSync(directory, { recursive: true });
  const signatures = new Map();
  const signaturesAt = (target) => {
    if (!signatures.has(target)) {
      const file = definitionsOfFile(target, { base, entries, definitions });
      signatures.set(target, file ? signaturesOf(file) : {});
    }
    return signatures.get(target);
  };
  for (const file of testFiles) {
    const path = join(root, file);
    const source = readFileSync(path, "utf8");
    const rewritten = source.replace(SPECIFIER, (match, head, quote, specifier) => {
      if (specifier !== name && !/^\.\.?(?:\/|$)/.test(specifier)) return match;
      const target = specifier === name ? [...entries][0] : withExtension(resolve(dirname(path), specifier));
      if (!target || Object.keys(signaturesAt(target)).length === 0) return match;
      const isRequired = head.startsWith("require");
      const typed = join(directory, `${[...signatures.keys()].indexOf(target)}${isRequired ? ".cjs" : ".js"}`);
      const module = {
        specifier: pathFrom(directory, target),
        label: relative(base, target),
        signatures: signaturesAt(target),
        isRequired,
      };
      writeFileSync(typed, typedModule(module));
      return `${head}${quote}${pathFrom(dirname(path), typed)}${quote}`;
    });
    if (rewritten !== source) writeFileSync(path, rewritten);
  }
  const files = [...signatures.values()].filter((functions) => Object.keys(functions).length > 0).length;
  return { from: definitions.from, files };
}
