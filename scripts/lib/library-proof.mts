// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10137) The proof behind `src/stdlib/generated/library-facts.ts`, by the audit of #9067. */
import { CONSOLE_PARTS, consoleWith } from "../../src/compiler/console-library.js";
import { GLOBAL_LIBRARIES, LIBRARY_GLOBALS } from "../../src/compiler/global-libraries.js";
import { GLOBAL_OBJECT_NAMES } from "../../src/shared/intrinsic-prototype-writes.js";
import type { Finding } from "../../src/ir/analysis/object-flow/audit.js";
import type { Shared } from "../../src/ir/analysis/object-flow/provenance.js";
import { engineProperty } from "../../src/ir/analysis/object-flow/engine-properties.js";
import { type SourceSupply, withUses } from "../../src/compiler/realm-library-supply.js";
import { joinWebLibrary, WEB_LIBRARY_PARTS } from "../../src/compiler/web-library.js";
import { STRUCT_VIEW } from "../../src/shared/contracts/console-output.js";
import { ts } from "../../src/ts-api.js";
import { auditWhile } from "../npm-globals/audit-source.mts";

/** Every choice of some of `parts`, in their order. */
const choicesOf = (parts: readonly string[]): string[][] =>
  parts.reduce<string[][]>((choices, part) => choices.flatMap((choice) => [choice, [...choice, part]]), [[]]);

/** What a program can get as a library in text form: the console's has the parts that the program needs. */
const LIBRARIES: readonly SourceSupply[] = [
  ...GLOBAL_LIBRARIES.filter((supply) => !WEB_LIBRARY_PARTS.includes(supply)),
  ...choicesOf(CONSOLE_PARTS.map(([text]) => text)).map(consoleWith),
];

/**
 * A global of the language, of a library, or of the compiler. Any other is a function of a text that this one is joined
 * to (`joinWebLibrary`), and what the two do to each other shows in neither.
 */
const isGlobal = (name: string): boolean =>
  engineProperty("", name) !== undefined || LIBRARY_GLOBALS.has(name) || name.startsWith("__");

/**
 * Whether the text reads and defines properties of the global object only by names that it spells: a script's functions
 * are properties of that object as well. A call in a function could find another `Object.defineProperty`.
 */
function spellsGlobals(text: string): boolean {
  const defines = ({ parent: call }: ts.Identifier): boolean =>
    ts.isCallExpression(call) &&
    call.expression.getText() === "Object.defineProperty" &&
    call.arguments[1] !== undefined &&
    ts.isStringLiteral(call.arguments[1]) &&
    ts.isSourceFile(call.parent.parent);
  const readsOne = ({ parent }: ts.Identifier): boolean =>
    ts.isPropertyAccessExpression(parent) && !GLOBAL_OBJECT_NAMES.has(parent.name.text);
  const isSpelled = (node: ts.Node): boolean =>
    ts.isIdentifier(node) && node.text === "globalThis"
      ? readsOne(node) || defines(node)
      : !ts.forEachChild(node, (child) => !isSpelled(child));
  return isSpelled(ts.createSourceFile("library.js", text, ts.ScriptTarget.Latest, true));
}

/**
 * (#9664) `text` as if the function that shows the console a struct gave the value back. It is the compiler's
 * (`src/ir/classes/sealed-printing.ts`) and changes nothing, but the audit would take it for one of the program.
 */
function withoutStructView(text: string): string {
  const shown = text.replaceAll(`view["${STRUCT_VIEW}"](`, "((value) => value)(");
  if (shown === text && text.includes(STRUCT_VIEW)) throw new Error(`${STRUCT_VIEW} is not called as \`view[…](\``);
  return shown;
}

/**
 * Whether `library` only adds its globals and members to the realm (`leavesBuiltIns`). A program stands behind its text
 * that gets each of them and stores something there, which runs their accessors.
 */
export function leavesBuiltIns({ library, text }: Pick<SourceSupply, "library" | "text">): boolean {
  const { globals, members, holder, isLarge } = library;
  const supplied = [...globals, ...members];
  if (isLarge || supplied.length === 0 || !spellsGlobals(text)) return false;
  const paths = [...globals, ...members.map((name) => (holder ? `${holder}.${name}` : name))];
  const program = paths
    .map((path) => (globals.includes(path) ? `globalThis.${path}` : path))
    .map((place) => `\n__program(${place}); ${place} = __program();`)
    .join("");
  /** What the flow lists at a path of the library is what the program names there as well. */
  const areSupplied = ({ builtIns, from }: Shared): boolean =>
    from.length === 0 && builtIns.every((path) => paths.includes(path));
  const isHarmless = (finding: Finding): boolean => {
    if (finding.kind === "use") return isGlobal(finding.name);
    if (finding.kind === "pass") return areSupplied(finding.of);
    if (finding.kind !== "change" || !supplied.includes(finding.key ?? "")) return false;
    const { builtIns, from } = finding.of;
    return builtIns.every((path) => path === "globalThis" || path === holder) && from.every((each) => each === "host");
  };
  const areHarmless = (findings: readonly Finding[]): boolean => findings.every(isHarmless);
  const audited = auditWhile(areHarmless, withoutStructView(text) + program);
  return audited !== undefined && (!audited.gaveAway || areSupplied(audited.gaveAway)) && areHarmless(audited.findings);
}

/** The parts of the web library among `supplies` as the one text that a program gets them in. */
const webOf = (supplies: readonly SourceSupply[]): SourceSupply =>
  joinWebLibrary(WEB_LIBRARY_PARTS.filter((part) => supplies.includes(part)))[0]!;

/**
 * (#10194) The parts of the web library that are proven, joined. Each is proven with those that it uses, so it names
 * none of the others. A program with only some of them has less code, which does nothing that all together do not.
 */
function provenWeb(): SourceSupply[] {
  const parts = WEB_LIBRARY_PARTS.map(withUses).filter((uses) => leavesBuiltIns(webOf(uses)));
  const web = webOf(parts.flat());
  if (!leavesBuiltIns(web)) throw new Error("the parts of the web library change a built-in together, but not alone");
  return [web];
}

export const provenLibraries = (): SourceSupply[] => [...LIBRARIES.filter(leavesBuiltIns), ...provenWeb()];
