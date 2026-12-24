// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Dynamic code with a literal text becomes a script source of the program: one relation of sites and sources, with
 * a kind per row.
 *
 * - `eval` (#7363 slice A): a top-level literal direct eval runs its text as a called script source. A site qualifies
 *   when running its text as a separate sloppy Script, in the program's one global scope, is what PerformEval does
 *   with it: the call sits in global code of a sloppy Script under no scope that binds names of its own, and the
 *   text is a valid Script that declares nothing and writes no identifier.
 * - `completion-eval`: a standalone Script returns its final expression, switch completion or proven undefined.
 * - `function` (#7487): a call or `new` of the global `Function` whose arguments are all string literals. Its source
 *   is the one function declaration CreateDynamicFunction parses (§20.2.1.1.1), named
 *   `__js2wasm_dynamic_function_<N>` so that it binds no name user code can see; it is declaration-only, so startup
 *   runs nothing of it. (#8907) A site whose texts are only known as candidates (`known-function-texts.ts`) has one
 *   such source per text, each with the arguments it was made of (`pieces`), and compares them when it runs.
 *
 * These are the texts that `inline-eval-text.ts` cannot write into their caller.
 *
 * The Prepared entry adds each qualifying text as the script `<eval:N>.js` or `<function:N>.js`; this module owns the
 * site predicate and the receipt that a site and a script belong together.
 */
import {
  calleeIsUnshadowedGlobal,
  discardsValue,
  isValidEvalSite,
  type LiteralEvalSite,
  literalEvalSite,
  rejectsEvalSite,
} from "./literal-eval-site.js";
import { localEvalVar, type LocalEvalVar } from "./local-eval-var.js";
import { exactGlobalEvalCall } from "../../eval-call-shape.js";
import { constantStringValue, primitiveToStringValue } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { switchCompletion } from "./switch-completion.js";
import { isProvidedGlobalName } from "../../shared/contracts/provided-global-name.js";
import {
  bindsOrEvaluates,
  hasScriptOnlyEarlyError,
  htmlCommentsAsLineComments,
  parseEvalSource,
  sloppyScriptCertainlyThrows,
  sloppyScriptHasStaticSyntaxError,
  type ParsedEvalScript,
} from "../../frontend/eval/script.js";
import { completesWithUndefined } from "./eval-completion.js";
import { fitsFunctionSourceText, functionSourceText } from "../../shared/contracts/function-source-text.js";
import { evalBodyHasUseStrictDirective } from "../../shared/use-strict-directive.js";
import { publishingEvalNames, hasUnmodelledPublishingEval } from "./global-var-eval.js";
import { precedingStringBinding, readsBeforeAnyCode } from "../analysis/first-evaluation.js";
import { knownFunctionPieces } from "./known-function-texts.js";
import { freshWithStore } from "./fresh-with-store.js";
import { mayWriteGlobalKey } from "../realm/builtin-global-binding.js";
import { ownSources } from "../realm-library/program-parts.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { moduleInitChunksRequired } from "../../shared/module-init-chunk-plan.js";
import { namesBeforeScript, resolvesBelowScript } from "../analysis/ast-scope.js";
import { provenBlockPublication } from "./block-publication.js";
import { MODULE_INIT_UNIT_NAME } from "../modules/module-init.js";
import { IrUnsupportedError } from "../outcomes.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { IrProgramSourceInput } from "../prepared-program/program-source.js";
import { GLOBAL_CONSTANTS } from "../../shared/ambient-intrinsics.js";
import type { ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";

export type LiteralDynamicCodeKind = "eval" | "completion-eval" | "global-var-eval" | "function";

/** A qualifying site, its kind, and the program script that holds its text. */
export interface LiteralDynamicCodeSource {
  readonly site: ts.CallExpression | ts.NewExpression;
  readonly kind: LiteralDynamicCodeKind;
  readonly source: ts.SourceFile;
}

/** The source of the function a `Function` site makes when its arguments are the strings `pieces`. */
export interface KnownFunctionSource {
  readonly pieces: readonly string[];
  readonly source: ts.SourceFile;
}

/** What the receipt proves of a program's relation, by site and by source. */
export interface LiteralDynamicCodeReceipt {
  /** Global function declarations rejected before EvalDeclarationInstantiation creates any binding. */
  readonly typeErrorEvalSites: ReadonlySet<ts.CallExpression>;
  /** Each eval site whose text runs as the called script it names. */
  readonly evalCalls: ReadonlyMap<ts.CallExpression, ts.SourceFile>;
  /** Discarded literal eval with private bindings and a proven completion. */
  readonly privateEvalSites: ReadonlyMap<ts.CallExpression, "empty" | "tdz">;
  /** A direct eval whose var enters the caller environment when the site runs. */
  readonly localEvalVars: ReadonlyMap<ts.CallExpression, LocalEvalVar>;
  /** (#8134) Each eval site whose literal text PerformEval rejects before running it: the site throws a SyntaxError. */
  readonly syntaxErrorEvalSites: ReadonlySet<ts.CallExpression>;
  /** Each `Function` site whose literal texts CreateDynamicFunction rejects: the site throws a SyntaxError. */
  readonly syntaxErrorFunctionSites: ReadonlySet<ts.CallExpression | ts.NewExpression>;
  /** The literal `Function` sites that read the global when they run: code may have replaced it by then. */
  readonly guardedSites?: Set<ts.CallExpression | ts.NewExpression>;
  readonly functionSites: ReadonlyMap<ts.CallExpression | ts.NewExpression, ts.SourceFile>;
  /** (#8907) The `Function` sites that compare their arguments with candidate texts. Disjoint from `functionSites`. */
  readonly knownFunctionSites?: ReadonlyMap<ts.CallExpression | ts.NewExpression, readonly KnownFunctionSource[]>;
  readonly sources: ReadonlySet<ts.SourceFile>;
  readonly calledSources: ReadonlySet<ts.SourceFile>;
  readonly completionSources: ReadonlySet<ts.SourceFile>;
  /** Actual global variable binding names introduced by each verified sloppy eval. */
  readonly publishingEvalSources: ReadonlyMap<ts.SourceFile, ReadonlySet<string>>;
  readonly dependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
}

/** The program's literal sites, by kind. */
export type LiteralDynamicCodeSites = Pick<LiteralDynamicCodeReceipt, "evalCalls" | "functionSites"> &
  Partial<
    Pick<
      LiteralDynamicCodeReceipt,
      | "guardedSites"
      | "knownFunctionSites"
      | "typeErrorEvalSites"
      | "completionSources"
      | "publishingEvalSources"
      | "localEvalVars"
      | "privateEvalSites"
      | "syntaxErrorEvalSites"
      | "syntaxErrorFunctionSites"
    >
  >;

/** A program without literal sites. */
export const NO_LITERAL_DYNAMIC_CODE: LiteralDynamicCodeSites = { evalCalls: new Map(), functionSites: new Map() };

/** The script a qualifying site's text becomes: its name and its text. */
export interface LiteralDynamicCodeText {
  readonly kind: LiteralDynamicCodeKind;
  readonly name: string;
  readonly text: string;
  /** (#8907) The arguments the text was made of where it is only a candidate of its site (`knownFunctionPieces`). */
  readonly pieces?: readonly string[];
}

interface QualifyingSite extends LiteralDynamicCodeText {
  readonly site: ts.CallExpression | ts.NewExpression;
}

/** Declaration-only sites that need no separate called script. Private
 * declarations are unobservable. Fresh caller vars take effect at the call. */
function declarationEvalSites(entry: ts.SourceFile, held: ReadonlySet<ts.Node>, enabled: boolean) {
  const localEvalVars = new Map<ts.CallExpression, LocalEvalVar>();
  const sites = new Map<ts.CallExpression, "empty" | "tdz">();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !held.has(node)) {
      const site = literalEvalSite(node);
      if (site?.direct && isValidEvalSite(site)) {
        const fresh = localEvalVar(node, site.script.sourceFile);
        if (fresh) localEvalVars.set(node, fresh);
      }
      if (discardsValue(node) && site && isValidEvalSite(site) && !ts.isExternalModule(site.script.sourceFile)) {
        const outcome = privateDeclarations(site.script);
        if (outcome && (outcome === "tdz" || runsInGlobalCode(node, true))) sites.set(node, outcome);
      }
    }
    ts.forEachChild(node, visit);
  };
  if (enabled && entry.text.includes("eval")) visit(entry);
  return { privateEvalSites: sites, localEvalVars };
}

function privateDeclarations(script: ParsedEvalScript): "empty" | "tdz" | false {
  let firstRead: string | undefined;
  const bindings = new Set<string>();
  // The TS parser accepts duplicate bindings and contextual keywords in JS.
  const bind = (id: ts.Identifier, strict: boolean): boolean => {
    const name = id.text;
    if (bindings.has(name) || name === "let" || name === "enum" || id.getText(script.sourceFile) !== name) return false;
    if (strict && /^(?:arguments|eval|implements|interface|package|private|protected|public|static|yield)$/.test(name))
      return false;
    bindings.add(name);
    return true;
  };
  for (const s of script.statements) {
    if (
      ts.isExpressionStatement(s) &&
      ts.isStringLiteral(s.expression) &&
      !s.expression.getText(script.sourceFile).includes("\\")
    )
      continue;
    if (ts.isExpressionStatement(s) && !bindings.size && firstRead === undefined) {
      const expr = s.expression;
      const read = ts.isTypeOfExpression(expr) ? expr.expression : expr;
      if (!ts.isIdentifier(read) || read.getText(script.sourceFile) !== read.text) return false;
      firstRead = read.text;
      continue;
    }
    if (
      ts.isClassDeclaration(s) &&
      s.name &&
      !s.modifiers &&
      !s.heritageClauses &&
      !s.members.length &&
      !s.typeParameters &&
      bind(s.name, true)
    )
      continue;
    if (
      !ts.isVariableStatement(s) ||
      s.modifiers ||
      s.declarationList.declarations.hasTrailingComma ||
      (s.declarationList.flags & ts.NodeFlags.Using) !== 0 ||
      !(s.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))
    )
      return false;
    for (const d of s.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.type || d.exclamationToken || !bind(d.name, script.evalIsStrict)) return false;
      const init = d.initializer;
      if (!init) {
        if (s.declarationList.flags & ts.NodeFlags.Const) return false;
        continue;
      }
      if (
        !(ts.isNumericLiteral(init) && !/^0[0-9_]/.test(init.getText(script.sourceFile))) &&
        !(ts.isStringLiteral(init) && !init.getText(script.sourceFile).includes("\\")) &&
        init.kind !== ts.SyntaxKind.NullKeyword &&
        init.kind !== ts.SyntaxKind.TrueKeyword &&
        init.kind !== ts.SyntaxKind.FalseKeyword
      )
        return false;
    }
  }
  // Validate the entire declaration list first. Early errors take precedence.
  if (firstRead !== undefined) return bindings.has(firstRead) && "tdz";
  return bindings.size > 0 && "empty";
}

/** The prefix of a dynamic function's synthesized name; no other identifier of a program may use it. */
const DYNAMIC_FUNCTION_PREFIX = "__js2wasm_dynamic_function_";

/** The script name of the entry's `index`-th qualifying site of `kind`, in source order. */
export function literalDynamicCodeFileName(kind: LiteralDynamicCodeKind, index: number): string {
  return `<${kind}:${index}>.js`;
}

/** The scripts of the entry's qualifying sites, in source order, read from a parse of its text alone. */
export function literalDynamicCodeTexts(
  fileName: string,
  text: string,
  allowPublication = false,
): readonly LiteralDynamicCodeText[] {
  if (!text.includes("eval") && !text.includes("Function")) return [];
  return qualifyingSites(ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true), allowPublication).map(
    ({ site: _site, ...text }) => text,
  );
}

/** The literal `Function` texts of `file`, parsed, with the reference that each of their sites calls. */
export function literalFunctionTexts(file: ts.SourceFile): readonly { callee: ts.Expression; source: ts.SourceFile }[] {
  if (!file.text.includes("Function")) return [];
  return qualifyingSites(file, true)
    .filter(({ kind }) => kind === "function")
    .map(({ site, name, text }) => ({
      callee: literalSiteCallee(site),
      source: ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS),
    }));
}

/** Sloppy statement evals predate the standalone extension. Only a completion or an inherited-strict
 * statement needs the extended discovery rules when the compiler verifies the supplied sources. */
function needsStandaloneGlobalEval(
  rows: readonly { readonly kind: LiteralDynamicCodeKind }[],
  entry: ts.SourceFile,
): boolean {
  return (
    rows.some((row) => row.kind === "completion-eval") ||
    (evalBodyHasUseStrictDirective(entry.statements) && rows.some((row) => row.kind === "eval"))
  );
}

/**
 * Pair the analyzed entry's qualifying sites with the `added` scripts, some of the entry's texts: a site whose text
 * did not join has no row. `allowPublication` is the one `literalDynamicCodeTexts` found them with, so both number
 * the same sites.
 */
export function pairLiteralDynamicCodeSources(
  entry: ts.SourceFile,
  sourceFiles: readonly ts.SourceFile[],
  added: readonly LiteralDynamicCodeText[],
  allowPublication = false,
): readonly LiteralDynamicCodeSource[] {
  const invalid = (detail: string): never => {
    throw new PreparedIrProgramInvariantError("invalid-prepared-data", `literal dynamic code pairing: ${detail}`);
  };
  const sites = new Map(qualifyingSites(entry, allowPublication).map((site) => [site.name, site]));
  const byName = new Map(sourceFiles.map((source) => [source.fileName, source]));
  return added.map(({ name }) => {
    const { site, kind } = sites.get(name) ?? invalid(`the analyzed entry has no site for ${name}`);
    return { site, kind, source: byName.get(name) ?? invalid(`${name} is not a script of the analyzed program`) };
  });
}

/** Issue the receipt under the real compilation target and entry goal. */
export function programLiteralDynamicCode(input: IrProgramSourceInput): LiteralDynamicCodeReceipt {
  const allowsIsolatedEval = input.policy.target === "standalone" && input.entrySourceGoal === "script";
  return verifyLiteralDynamicCodeSources(
    input.literalDynamicCodeSources,
    input.sourceFiles,
    input.entrySource,
    allowsIsolatedEval,
  );
}

/**
 * The receipt: each row's site is a qualifying site of its kind in the entry, its source is a script of the program
 * whose text is the site's, no source occurs twice, and a site does only with candidate texts. Returns each related eval call's and function site's
 * source, every related source and the called ones among them (an eval's: its call site runs it), and each source's
 * dependency on the entry, which holds its site: the inventory orders a source after its dependencies, so the entry
 * is planned and lowered before the texts it runs, whatever the names sort to.
 */
export function verifyLiteralDynamicCodeSources(
  rows: readonly LiteralDynamicCodeSource[] | undefined,
  sourceFiles: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  allowPublication = false,
): LiteralDynamicCodeReceipt {
  const standaloneGlobalEval = allowPublication && needsStandaloneGlobalEval(rows ?? [], entry);
  const allowStringBindings =
    allowPublication && sourceFiles.length === (rows?.length ?? 0) + 1 && sourceFiles.includes(entry);
  const qualifying = qualifyingSites(entry, allowPublication, standaloneGlobalEval, allowStringBindings);
  const sites = new Set<ts.Node>();
  const evalCalls = new Map<ts.CallExpression, ts.SourceFile>();
  const functionSites = new Map<ts.CallExpression | ts.NewExpression, ts.SourceFile>();
  const knownFunctionSites = new Map<ts.CallExpression | ts.NewExpression, KnownFunctionSource[]>();
  const sources = new Set<ts.SourceFile>();
  const calledSources = new Set<ts.SourceFile>();
  const completionSources = new Set<ts.SourceFile>();
  const publishingEvalSources = new Map<ts.SourceFile, ReadonlySet<string>>();
  for (const { site, kind, source } of rows ?? []) {
    const refused = (detail: string): never => {
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `literal ${kind} ${source.fileName}: ${detail}`,
      );
    };
    if ((sites.has(site) && !knownFunctionSites.has(site)) || sources.has(source))
      refused("a site or a source occurs in two rows");
    sites.add(site);
    sources.add(source);
    if (source === entry || !sourceFiles.includes(source) || ts.isExternalModule(source))
      refused("the source is not a script of the program");
    if (site.getSourceFile() !== entry) refused("the site is not in the entry");
    const ofSite = qualifying.filter((row) => row.site === site);
    if (ofSite[0]?.kind !== kind) refused(`the site is not a qualifying ${kind} site`);
    const expected = ofSite.find(({ text }) => text === source.text);
    if (!expected) refused("the source text is not the site's text");
    if (kind !== "function") {
      evalCalls.set(site as ts.CallExpression, source);
      calledSources.add(source);
      if (kind === "global-var-eval") {
        const names = publishingEvalNames(source);
        if (!names)
          throw new PreparedIrProgramInvariantError(
            "invalid-prepared-data",
            "global eval source lost its qualifying declarations",
          );
        publishingEvalSources.set(source, names);
      }
      if (kind === "completion-eval") completionSources.add(source);
    } else if (expected!.pieces)
      knownFunctionSites.set(site, [...(knownFunctionSites.get(site) ?? []), { pieces: expected!.pieces, source }]);
    else functionSites.set(site, source);
  }
  return {
    evalCalls,
    ...(allowPublication ? { guardedSites: new Set<ts.CallExpression | ts.NewExpression>() } : {}),
    functionSites,
    knownFunctionSites,
    sources,
    typeErrorEvalSites: allowPublication ? blockedGlobalFunctions(entry) : new Set(),
    calledSources,
    completionSources,
    publishingEvalSources,
    ...declarationEvalSites(entry, sites, allowPublication),
    ...(allowPublication
      ? syntaxErrorSites(entry, allowStringBindings)
      : { syntaxErrorEvalSites: new Set(), syntaxErrorFunctionSites: new Set() }),
    dependencies: new Map([...sources].map((source) => [source, [entry]])),
  };
}

/** Each kind's refusal when the global its sites name may not be the realm's built-in. */
const NOT_PRISTINE: Readonly<Record<"eval" | "function", string>> = {
  eval: "eval literal: the global eval is not pristine (#7363 A4)",
  function: "Function literal: the global Function is not pristine (#7487)",
};

/**
 * (#7363 A4; #7487) Admission of the related sites, before any unit lowers: the select-time refusal of the program
 * when the global a site names, `eval` or `Function`, may not be the realm's built-in there and the site cannot ask it
 * when it runs (`guardedSites`). Otherwise undefined, and lowering emits each site as the call of its text or a fresh
 * function object. The label keeps the text the lowering
 * gave it, so census rows compare across the move.
 */
export function literalDynamicCodeSiteRefusal(
  code: LiteralDynamicCodeSites,
  contracts: Pick<ProgramDynamicContracts, "resolver" | "ambientThisMayBeGlobal" | "scriptVarProperties">,
  sources: readonly ts.SourceFile[],
  checker?: ts.TypeChecker,
): IrUnsupportedError | undefined {
  // An escaped sloppy receiver is a route to the global object. The binding can still be stable
  // if no code in the program, including the literal bodies, can write that key.
  const mayWrite = (key: "eval" | "Function"): boolean =>
    !checker || mayWriteGlobalKey(checker, sources, key, literalDynamicCodeCallees(code));
  const proven = code.publishingEvalSources?.size
    ? provenBlockPublication(soleStartupScript(code, sources), code, contracts.resolver.isPristineBuiltinGlobal)
    : undefined;
  const kinds = [
    ["eval", "eval", literalEvalSites(code)],
    ["function", "Function", literalFunctionSites(code)],
  ] as const;
  // (#7980) A site that is the program's first evaluation reads the built-in whatever later code writes. The startup
  // script is found only when a receiver may write.
  let startup: { readonly script: ts.SourceFile | undefined } | undefined;
  const firstEvaluation = (site: ts.Node, name: ts.Expression): boolean =>
    site === proven?.site ||
    (site.getSourceFile() === (startup ??= { script: soleStartupScript(code, sources) }).script &&
      readsBeforeAnyCode(name));
  for (const [kind, key, sites] of kinds) {
    const receiverMayWrite = sites.length > 0 && contracts.ambientThisMayBeGlobal && mayWrite(key);
    for (const site of sites) {
      const name = literalSiteCallee(site);
      const body = kind === "eval" && ts.isCallExpression(site) && code.evalCalls.get(site);
      const target = body && compoundTarget(body);
      const fresh = body && ts.isCallExpression(site) && freshWithStore(site, body, bindsOrEvaluates);
      if (fresh && (ownSources(sources).length !== 2 || soleStartupScript(code, sources) !== site.getSourceFile()))
        return siteRefusal(NOT_PRISTINE.eval);
      if (target && (contracts.resolver.unboundGlobalName?.(target) !== "absent" || mayWrite("eval")))
        return siteRefusal("compound eval requires an unresolvable reference");
      const written = !target && !fresh && receiverMayWrite && !firstEvaluation(site, name);
      const pristine = ts.isIdentifier(name) && contracts.resolver.isPristineBuiltinGlobal?.(name) === true;
      if (
        kind === "function" &&
        code.guardedSites &&
        code.functionSites.has(site) &&
        ts.isIdentifier(name) &&
        // (#8762) The global object holds a built-in the program replaces, so the guard asks it too.
        (pristine ? written : contracts.resolver.unboundGlobalName?.(name) === "global-object") &&
        site.arguments?.every((arg) => constantStringValue(arg) !== undefined)
      ) {
        code.guardedSites.add(site);
        continue;
      }
      if (written || !pristine) return siteRefusal(NOT_PRISTINE[kind]);
    }
  }
  if (
    code.publishingEvalSources?.size &&
    (!checker ||
      hasUnmodelledPublishingEval(
        checker,
        sources,
        code.publishingEvalSources,
        contracts.scriptVarProperties,
        literalDynamicCodeCallees(code),
        contracts.resolver.foldsBuiltinMember,
        proven,
      ))
  )
    return siteRefusal("global eval declarations: unmodelled binding or global object mutation (#7363)");
  return undefined;
}

/** The program's one script startup runs, every source of its own but the literal sites' texts; undefined when there are more. */
function soleStartupScript(
  code: LiteralDynamicCodeSites,
  sources: readonly ts.SourceFile[],
): ts.SourceFile | undefined {
  const texts = new Set<ts.SourceFile>([...code.evalCalls.values(), ...functionSources(code)]);
  const startup = ownSources(sources).filter((source) => !texts.has(source));
  return startup.length === 1 ? startup[0] : undefined;
}

/**
 * (#7706) The callee of each site: the `eval` or `Function` reference whose text the program holds as a source, so it
 * runs no code the program's sources do not show (a site with candidate texts aborts on any other).
 */
export function literalDynamicCodeCallees(code: LiteralDynamicCodeSites): ReadonlySet<ts.Node> {
  return new Set(
    [...literalEvalSites(code), ...literalFunctionSites(code), ...(code.knownFunctionSites?.keys() ?? [])].map(
      literalSiteCallee,
    ),
  );
}

/** Every source that holds the declaration a `Function` site makes a function of. */
export function functionSources({
  functionSites,
  knownFunctionSites,
}: Pick<LiteralDynamicCodeSites, "functionSites" | "knownFunctionSites">): readonly ts.SourceFile[] {
  return [
    ...functionSites.values(),
    ...[...(knownFunctionSites?.values() ?? [])].flatMap((known) => known.map(({ source }) => source)),
  ];
}

/** The actual global reference, including the right operand of a certified (0, eval) call. */
function literalSiteCallee(site: ts.CallExpression | ts.NewExpression): ts.Expression {
  return (ts.isCallExpression(site) && exactGlobalEvalCall(site)?.evalIdentifier) || site.expression;
}

/** All literal sites, including private declarations, require the same pristine eval binding. */
export function literalEvalSites(code: LiteralDynamicCodeSites): readonly ts.CallExpression[] {
  return [
    ...code.evalCalls.keys(),
    ...(code.privateEvalSites?.keys() ?? []),
    ...(code.localEvalVars?.keys() ?? []),
    ...(code.syntaxErrorEvalSites ?? []),
    ...(code.typeErrorEvalSites ?? []),
  ];
}

type LiteralFunctionSiteSets = Pick<
  LiteralDynamicCodeSites,
  "functionSites" | "knownFunctionSites" | "syntaxErrorFunctionSites"
>;

/**
 * (#8141) Whether the node is a `Function` site of the relation, which takes its arguments as text itself: converted
 * when the program is compiled, or compared with the candidate texts.
 */
export function isLiteralFunctionSite(
  code: LiteralFunctionSiteSets,
  site: ts.CallExpression | ts.NewExpression,
): boolean {
  return (
    code.functionSites.has(site) ||
    code.knownFunctionSites?.has(site) === true ||
    code.syntaxErrorFunctionSites?.has(site) === true
  );
}

/** Every `Function` site that is literal, so without candidate texts: one that makes a function of its source, one that throws. */
function literalFunctionSites(code: LiteralFunctionSiteSets): readonly (ts.CallExpression | ts.NewExpression)[] {
  return [...code.functionSites.keys(), ...(code.syntaxErrorFunctionSites ?? [])];
}

/**
 * (#8134) The entry's eval sites whose literal text has a static SyntaxError (§19.2.1.1 steps 4-11): a parse failure
 * or an early error of the text, under the strictness and the caller capabilities a direct eval inherits. PerformEval
 * throws it before the text runs, so a site anywhere throws, and nothing of the text joins the program. A text with
 * an HTML-like comment is refused: its TypeScript parse is not the Script the spec parses. (#8141) The same for the
 * `Function` sites whose texts CreateDynamicFunction rejects (§20.2.1.1.1 steps 17-25), before it creates anything.
 */
function syntaxErrorSites(
  entry: ts.SourceFile,
  allowStringBindings: boolean,
): Pick<LiteralDynamicCodeReceipt, "syntaxErrorEvalSites" | "syntaxErrorFunctionSites"> {
  const evalSites = new Set<ts.CallExpression>();
  const functionSites = new Set<ts.CallExpression | ts.NewExpression>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const site = literalEvalSite(node);
      if (site && rejectsEvalSite(node, site)) evalSites.add(node);
    }
    if (
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      rejectsLiteralFunctionText(node, allowStringBindings)
    )
      functionSites.add(node);
    ts.forEachChild(node, visit);
  };
  if (entry.text.includes("eval") || entry.text.includes("Function")) visit(entry);
  return { syntaxErrorEvalSites: evalSites, syntaxErrorFunctionSites: functionSites };
}

function siteRefusal(gap: string): IrUnsupportedError {
  return new IrUnsupportedError(
    "literal-eval-site-unsupported",
    "select",
    `ir/from-ast: ${gap} in ${MODULE_INIT_UNIT_NAME}`,
  );
}

/** The one declaration a `function` source holds: the receipt matched its text with a qualifying site's. */
export function literalFunctionDeclaration(source: ts.SourceFile): ts.FunctionDeclaration {
  return source.statements[0] as ts.FunctionDeclaration;
}

/** Whether an identifier of `sourceFile` uses the prefix the dynamic functions' synthesized names are made of. */
export function usesReservedDynamicFunctionPrefix(sourceFile: ts.SourceFile): boolean {
  return sourceFile.text.includes(DYNAMIC_FUNCTION_PREFIX) && reservedPrefixIdentifier(sourceFile, undefined);
}

function qualifyingSites(
  file: ts.SourceFile,
  allowPublication: boolean,
  standaloneGlobalEval = allowPublication,
  allowStringBindings = allowPublication,
): readonly QualifyingSite[] {
  const sites: QualifyingSite[] = [];
  const counts = {
    eval: 0,
    "completion-eval": 0,
    function: 0,
    "global-var-eval": 0,
  };
  const add = (
    site: QualifyingSite["site"],
    kind: LiteralDynamicCodeKind,
    text: string | undefined,
    pieces?: readonly string[],
  ) => {
    if (text === undefined) return;
    sites.push({ site, kind, name: literalDynamicCodeFileName(kind, counts[kind]++), text, ...(pieces && { pieces }) });
  };
  const addFunctions = (site: QualifyingSite["site"]) => {
    if (!calleeIsUnshadowedGlobal(site, "Function")) return;
    const name = () => `${DYNAMIC_FUNCTION_PREFIX}${counts.function}`;
    const literal = literalFunctionPieces(site, allowStringBindings);
    if (literal) return add(site, "function", validFunctionText(literal, name()));
    if (!allowStringBindings) return;
    for (const pieces of knownFunctionPieces(site)) {
      const parsed = functionPieces(pieces);
      add(site, "function", parsed && validFunctionText(parsed, name()), pieces);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const evalText = literalEvalText(node, standaloneGlobalEval, allowPublication);
      if (evalText !== undefined) add(node, discardsValue(node) ? "eval" : "completion-eval", evalText);
      else if (allowPublication) add(node, "global-var-eval", publishingEvalText(node));
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) addFunctions(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return sites;
}

/** The text of a discarded global eval whose declarations are published on the global object (`publishingEvalNames`). */
function publishingEvalText(site: ts.CallExpression): string | undefined {
  const parsed = literalEvalSite(site);
  // Indirect eval never inherits strictness. A strict caller is compatible
  // with the called Script when the eval text has its own strict directive.
  if (
    !parsed ||
    !discardsValue(site) ||
    !runsInGlobalCode(site, parsed.direct || parsed.script.bodyIsStrict) ||
    parsed.text.startsWith("#!")
  )
    return;
  const { text, script } = parsed;
  const { sourceFile } = script;
  if (
    ts.isExternalModule(sourceFile) ||
    hasScriptOnlyEarlyError(sourceFile) ||
    parsed.mayThrow ||
    reservedPrefixIdentifier(sourceFile, undefined) ||
    script.evalIsStrict ||
    !publishingEvalNames(sourceFile)
  )
    return;
  // Preserve the eval's var scope so its direct functions are inventory units. An empty
  // block keeps a declarations-only text a called Script in the startup plan. Its
  // completion is unobservable because this relation only admits discarded calls.
  return sourceFile.statements.some(ts.isFunctionDeclaration) ? text + "\n{}" : `{\n${text}\n}`;
}

/** A discarded compound assignment reads its reference before any conversion or write.
 * Discovery only. Admission checks absence against the joined program before lowering. */
function compoundTarget(file: ts.SourceFile): ts.Identifier | undefined {
  const statements = file.statements;
  const stmt = statements[statements.length - 1];
  if (!stmt || !ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return;
  if (statements.length !== 1 && !(statements.length === 2 && evalBodyHasUseStrictDirective(statements))) return;
  const { left, operatorToken, right } = stmt.expression;
  if (
    !ts.isIdentifier(left) ||
    left.text === "arguments" ||
    left.text === "eval" ||
    !ts.isNumericLiteral(right) ||
    operatorToken.kind < ts.SyntaxKind.FirstCompoundAssignment ||
    operatorToken.kind > ts.SyntaxKind.LastCompoundAssignment ||
    hasScriptOnlyEarlyError(file) ||
    reservedPrefixIdentifier(file, undefined)
  )
    return;
  return left;
}

/** A direct Script assignment can install accessors on a declared global var.
 * The object is created at the call. Its accessor bodies remain ordinary closures.
 * Reject any other binding creation or write outside known writable Script vars. */
function accessorAssignment(call: ts.CallExpression, file: ts.SourceFile): boolean {
  const parent = call.parent;
  if (!ts.isExpressionStatement(parent) || !ts.isSourceFile(parent.parent)) return false;
  const script = parent.parent;
  if (ts.isExternalModule(script)) return false;
  const offset = evalBodyHasUseStrictDirective(file.statements) ? 1 : 0;
  const stmt = file.statements[offset];
  if (
    !stmt ||
    file.statements.length !== offset + 1 ||
    !ts.isExpressionStatement(stmt) ||
    !ts.isBinaryExpression(stmt.expression)
  )
    return false;
  const { left, operatorToken, right } = stmt.expression;
  if (
    !ts.isIdentifier(left) ||
    operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isObjectLiteralExpression(right) ||
    !right.properties.length ||
    !right.properties.every(
      (p) =>
        (ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) &&
        !ts.isComputedPropertyName(p.name) &&
        p.parameters.every((param) => ts.isIdentifier(param.name) && !param.initializer && !param.dotDotDotToken),
    ) ||
    hasScriptOnlyEarlyError(file) ||
    reservedPrefixIdentifier(file, undefined)
  )
    return false;
  // A fresh declaration has no earlier initializer whose inferred value could
  // be reused across the eval write.
  const prior = script.statements[script.statements.indexOf(parent) - 1];
  if (
    !prior ||
    !ts.isVariableStatement(prior) ||
    isLexicalList(prior.declarationList) ||
    !prior.declarationList.declarations.some(
      (d) => ts.isIdentifier(d.name) && d.name.text === left.text && !d.initializer,
    )
  )
    return false;
  const vars = new Set<string>();
  for (const statement of script.statements) {
    if (!ts.isVariableStatement(statement) || isLexicalList(statement.declarationList)) continue;
    for (const d of statement.declarationList.declarations)
      if (ts.isIdentifier(d.name) && !isProvidedGlobalName(d.name.text)) {
        if (d.name.text === left.text && (vars.has(left.text) || d.initializer)) return false;
        vars.add(d.name.text);
      }
  }
  const unsafe = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments")) return true;
    if (
      ts.isWithStatement(node) ||
      ts.isClassLike(node) ||
      ts.isVariableDeclaration(node) ||
      (ts.isFunctionLike(node) && !ts.isAccessor(node))
    )
      return true;
    if (identifierWritesOf(node).some(({ target }) => !resolvesBelowScript(target) && !vars.has(target.text)))
      return true;
    return ts.forEachChild(node, unsafe) === true;
  };
  return (
    vars.has(left.text) &&
    !script.statements.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === left.text) &&
    !unsafe(file)
  );
}

/** The text a qualifying eval site runs; undefined when the site does not qualify. */
function literalEvalText(
  call: ts.CallExpression,
  standaloneGlobalEval: boolean,
  standalone: boolean,
): string | undefined {
  const site = literalEvalSite(call);
  const needsCompletion = !discardsValue(call);
  if (standalone && site?.direct && !needsCompletion && !site.mayThrow && ts.isStringLiteralLike(site.source)) {
    const target = compoundTarget(site.script.sourceFile);
    if (target && !namesBeforeScript(call).has(target.text)) return site.script.sourceFile.text;
  }
  if (
    !site ||
    !ts.isStringLiteralLike(site.source) ||
    (needsCompletion && !standaloneGlobalEval) ||
    !runsInGlobalCode(call, standaloneGlobalEval || !site.direct)
  )
    return undefined;
  if (
    standalone &&
    !needsCompletion &&
    site.direct &&
    !site.mayThrow &&
    accessorAssignment(call, site.script.sourceFile)
  )
    return site.script.sourceFile.text;
  return evalScriptText(site, needsCompletion, standalone && site.direct && !needsCompletion ? call : undefined);
}

/** The parameters text and the body text of a literal `Function` site. */
interface LiteralFunctionPieces {
  readonly parameters: string;
  readonly body: string;
}

/**
 * The texts a `Function` site parses, its parameters and its body (§20.2.1.1.1 steps 8-16), when it calls (or
 * constructs) the unshadowed global `Function` with arguments whose ToString evaluates no user code
 * (a primitive literal or a proven preceding string binding in a single standalone script). Each is parsed alone.
 * The body starts after a line feed, so (#8141) its HTML-like comments are
 * spelled as TypeScript parses them (`htmlCommentsAsLineComments`). Undefined otherwise.
 */
function literalFunctionPieces(
  site: ts.CallExpression | ts.NewExpression,
  allowStringBindings: boolean,
): LiteralFunctionPieces | undefined {
  if (!calleeIsUnshadowedGlobal(site, "Function")) return undefined;
  const texts = argumentTexts(site, allowStringBindings);
  return texts && functionPieces(texts);
}

/** ToString of the arguments of `site`; undefined where one may run user code or is no known text. */
export function argumentTexts(
  site: ts.CallExpression | ts.NewExpression,
  allowStringBindings: boolean,
): readonly string[] | undefined {
  const texts: string[] = [];
  for (const piece of site.arguments ?? []) {
    const text =
      primitiveToStringValue(piece) ??
      (allowStringBindings && ts.isIdentifier(piece) ? precedingStringBinding(piece, site) : undefined);
    if (text === undefined) return undefined;
    texts.push(text);
  }
  return texts;
}

/** The parameters and the body the argument texts of a `Function` site make; undefined where they have no such spelling. */
function functionPieces(texts: readonly string[]): LiteralFunctionPieces | undefined {
  const parameters = htmlCommentsAsLineComments(texts.slice(0, -1).join(","), false);
  const body = htmlCommentsAsLineComments(texts.at(-1) ?? "", true);
  return parameters === undefined || body === undefined ? undefined : { parameters, body };
}

/** The source of the function that `pieces` make, its declaration named `name`; undefined when it is not a valid one. */
function validFunctionText(pieces: LiteralFunctionPieces, name: string): string | undefined {
  const text = functionSourceText(name, pieces.parameters, pieces.body);
  return functionTextIsValid(text, name, pieces.parameters) ? text : undefined;
}

/**
 * (#8141) Whether the site has literal pieces whose assembled declaration CreateDynamicFunction certainly rejects
 * (`sloppyScriptCertainlyThrows`): a SyntaxError of the joined text is one of the separate parses' or of the joined
 * parse, and each throws before a function exists.
 */
export function rejectsLiteralFunctionText(
  site: ts.CallExpression | ts.NewExpression,
  allowStringBindings = false,
): boolean {
  const pieces = literalFunctionPieces(site, allowStringBindings);
  return pieces !== undefined && rejectsFunctionPieces(pieces);
}

function rejectsFunctionPieces({ parameters, body }: LiteralFunctionPieces): boolean {
  const text = functionSourceText("anonymous", parameters, body);
  return sloppyScriptCertainlyThrows(parseEvalSource(text, false, false).sourceFile);
}

/** (#8141) The texts a `Function` site's arguments run as code: none where it throws, undefined when unknown. */
export function literalFunctionSiteTexts(site: ts.CallExpression | ts.NewExpression): readonly string[] | undefined {
  const pieces = literalFunctionPieces(site, true);
  if (!pieces) return undefined;
  return rejectsFunctionPieces(pieces) ? [] : [pieces.parameters, pieces.body];
}

/**
 * The rules every literal text without a static SyntaxError keeps to run as a separate script of the program,
 * whatever its kind. Its parse has no Script-only early error. It stores into no identifier and binds no `var`,
 * `let`, `const` or class (`bindsOrEvaluates`): the proofs over a script binding see only the writes in its own file.
 * (#8141) A dynamic function's `own` declaration binds and stores only in its own scopes (`leavesOwnScope`). It names
 * neither `eval` nor, other than as the `own` declaration's name, the reserved prefix. The Prepared entry also keeps
 * a text only when the compile's gates pass it as they pass an entry (`test262-prepared-entry.ts`).
 */
function isSeparateScript(
  sourceFile: ts.SourceFile,
  own: ts.FunctionDeclaration | undefined,
  caller?: ts.CallExpression,
): boolean {
  return (
    !hasScriptOnlyEarlyError(sourceFile) &&
    !(own
      ? leavesOwnScope(own)
      : bindsOrEvaluates(sourceFile) && !(caller && freshWithStore(caller, sourceFile, bindsOrEvaluates))) &&
    !reservedPrefixIdentifier(sourceFile, own?.name)
  );
}

/**
 * (#8141) `bindsOrEvaluates` for a dynamic function's own declaration, whose bindings are its own: it references `eval`, or
 * stores into an identifier that no scope of the declaration binds (`resolvesBelowScript`), a global.
 */
function leavesOwnScope(node: ts.Node): boolean {
  // A sloppy formal binding named eval cannot evaluate code. Keep every
  // reference guarded, including calls and parameter initializers. Strict
  // formals are rejected by the separate early-error check.
  if (ts.isIdentifier(node) && node.text === "eval") return !(ts.isParameter(node.parent) && node.parent.name === node);
  if (identifierWritesOf(node).some((write) => !resolvesBelowScript(write.target))) return true;
  return ts.forEachChild(node, leavesOwnScope) === true;
}

/**
 * A separate script that is also what CreateDynamicFunction's separate parses accept (`fitsFunctionSourceText`). Only
 * the assembled declaration is checked for early errors, never a wrapper of the parameters alone: an arrow wrapper
 * would reject sloppy duplicate parameters (`Function("a,a", "return a")` is valid). An early error the shared checks
 * miss fails the compile's own gates on the joined source, as an eval text's does.
 */
function functionTextIsValid(text: string, name: string, parameters: string): boolean {
  const { sourceFile } = parseEvalSource(text, false, false);
  return (
    holdsFunctionText(sourceFile, name, parameters) &&
    isSeparateScript(sourceFile, literalFunctionDeclaration(sourceFile))
  );
}

/**
 * The declaration of the function that `texts` make where it may not run as a separate script of the program, because
 * it reads `eval` or stores into a global.
 */
export function functionLeavingItsScope(texts: readonly string[]): ts.FunctionDeclaration | undefined {
  const pieces = functionPieces(texts);
  if (!pieces) return undefined;
  const text = functionSourceText("anonymous", pieces.parameters, pieces.body);
  const { sourceFile } = parseEvalSource(text, false, false);
  if (!holdsFunctionText(sourceFile, "anonymous", pieces.parameters) || hasScriptOnlyEarlyError(sourceFile))
    return undefined;
  const declaration = literalFunctionDeclaration(sourceFile);
  return leavesOwnScope(declaration) ? declaration : undefined;
}

/** The text, free of static errors, holds the declaration of the function `name` with `parameters` alone. */
function holdsFunctionText(sourceFile: ts.SourceFile, name: string, parameters: string): boolean {
  if (sloppyScriptHasStaticSyntaxError(sourceFile)) return false;
  // A parse without errors of a text that starts `function <name>(` holds that declaration first; only one with
  // more statements than it, which the span check refuses, may hold it without a body.
  const { body } = literalFunctionDeclaration(sourceFile);
  return fitsFunctionSourceText(
    sourceFile.text,
    name,
    parameters,
    sourceFile.statements.length,
    body?.getStart(sourceFile) ?? -1,
    body?.end ?? -1,
  );
}

/** Whether an identifier under `node`, other than `own`, starts with the dynamic functions' prefix. */
function reservedPrefixIdentifier(node: ts.Node, own: ts.Identifier | undefined): boolean {
  if (ts.isIdentifier(node) && node !== own && node.text.startsWith(DYNAMIC_FUNCTION_PREFIX)) return true;
  return ts.forEachChild(node, (child) => reservedPrefixIdentifier(child, own)) === true;
}

/** Global Script code outside scopes that introduce their own bindings. */
function runsInGlobalCode(call: ts.CallExpression, allowStrict: boolean): boolean {
  let node: ts.Node = call.parent;
  for (; !ts.isSourceFile(node); node = node.parent) {
    if (
      ts.isFunctionLike(node) ||
      ts.isClassLike(node) ||
      ts.isCatchClause(node) ||
      ts.isWithStatement(node) ||
      (ts.isBlock(node) && node.statements.some(isLexicalDeclaration)) ||
      (ts.isCaseBlock(node) && node.clauses.some((clause) => clause.statements.some(isLexicalDeclaration))) ||
      ((ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
        node.initializer !== undefined &&
        isLexicalList(node.initializer))
    )
      return false;
  }
  return !ts.isExternalModule(node) && (allowStrict || !evalBodyHasUseStrictDirective(node.statements));
}

function isLexicalDeclaration(statement: ts.Statement): boolean {
  return (
    (ts.isVariableStatement(statement) && isLexicalList(statement.declarationList)) ||
    ts.isClassDeclaration(statement) ||
    ts.isFunctionDeclaration(statement)
  );
}

function isLexicalList(node: ts.Node): boolean {
  return ts.isVariableDeclarationList(node) && (node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
}

/**
 * A separate script that is also a Script, not a Module, that PerformEval runs without a SyntaxError, declares
 * nothing, and lowers as one init chunk.
 */
function evalScriptText(
  { script, names, mayThrow }: LiteralEvalSite,
  needsCompletion: boolean,
  caller?: ts.CallExpression,
): string | undefined {
  const { sourceFile, statements } = script;
  if (
    mayThrow ||
    !isSeparateScript(sourceFile, undefined, caller) ||
    ts.isExternalModule(sourceFile) ||
    names.varNames.size !== 0 ||
    names.blockFunctionNames.size !== 0 ||
    moduleInitChunksRequired(statements.map((node) => ({ node })))
  )
    return undefined;
  if (!needsCompletion || (statements.length > 0 && statements.every(ts.isExpressionStatement))) return sourceFile.text;
  if (switchCompletion(statements)) return sourceFile.text;
  if (!completesWithUndefined(statements)) return undefined;
  // Only the original statements determine completion. Keep the inherited strict directive for lowering,
  // but give the called unit an explicit undefined result so the directive cannot supply a value.
  // A line break ends a trailing line comment before the synthetic empty statement and final expression.
  if (sourceFile.statements === statements) return sourceFile.text;
  // The result expression is lowered separately. Its leading semicolon and the directive count toward the prefix.
  const prefix = [...sourceFile.statements, ts.factory.createEmptyStatement()];
  if (moduleInitChunksRequired(prefix.map((node) => ({ node })))) return undefined;
  return sourceFile.text + "\n;void 0;";
}

/** (#8280) EvalDeclarationInstantiation checks all function names before installing
 * any var or function. A global constant is non-configurable and non-writable.
 * Direct eval needs a global variable environment. Indirect eval always uses
 * the global environment. Leave possible lexical conflicts to the syntax proof. */
function blockedGlobalFunctions(entry: ts.SourceFile): ReadonlySet<ts.CallExpression> {
  const sites = new Set<ts.CallExpression>();
  if (
    !entry.text.includes("eval") ||
    entry.statements.some((s) => !ts.isFunctionDeclaration(s) && isLexicalDeclaration(s))
  )
    return sites;
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const site = literalEvalSite(node);
      if (site && (!site.direct || runsInGlobalCode(node, true)) && rejectsGlobalFunction(site)) sites.add(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(entry);
  return sites;
}

/** Only accept plain declaration lists. No further compile gate checks
 * the rejected source, so unsupported syntax must not become a TypeError. */
function rejectsGlobalFunction({ script, text, mayThrow }: LiteralEvalSite): boolean {
  const file = script.sourceFile;
  if (mayThrow || script.evalIsStrict || text.startsWith("#!") || ts.isExternalModule(file)) return false;
  const plainName = (name: ts.BindingName) =>
    ts.isIdentifier(name) &&
    name.getText(file) === name.text &&
    (ts.identifierToKeywordKind(name) ?? ts.SyntaxKind.LastKeyword) > ts.SyntaxKind.LastReservedWord;
  let denied = false;
  for (const statement of file.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (ts.isVariableStatement(statement)) {
      const list = statement.declarationList;
      if (
        statement.modifiers?.length ||
        list.flags & ts.NodeFlags.BlockScoped ||
        list.declarations.length === 0 ||
        list.declarations.hasTrailingComma ||
        list.declarations.some((d) => !plainName(d.name) || d.initializer || d.type || d.exclamationToken)
      )
        return false;
      continue;
    }
    if (
      !ts.isFunctionDeclaration(statement) ||
      !statement.name ||
      !plainName(statement.name) ||
      statement.parameters.length ||
      statement.modifiers?.length ||
      statement.type ||
      statement.typeParameters ||
      !statement.body ||
      statement.body.statements.length
    )
      return false;
    denied ||= GLOBAL_CONSTANTS.has(statement.name.text);
  }
  return denied;
}

export function freshWithStoreSources(
  calls: ReadonlyMap<ts.CallExpression, ts.SourceFile>,
): ReadonlySet<ts.SourceFile> {
  const sources = new Set<ts.SourceFile>();
  for (const [call, text] of calls) if (freshWithStore(call, text, bindsOrEvaluates)) sources.add(text);
  return sources;
}
