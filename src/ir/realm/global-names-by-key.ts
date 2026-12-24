// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`. A member read (`globalThis.Map`)
 * stores none and aborts: a table of such reads would make the realm hold a family for each. Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores these on its global object, but (#8897) not a name the Script declares: its property is the
 * declaration's (`builtin-global-binding.ts`, which also says which of them a bare reference reads from the object). For
 * any other name the set decides coverage, not correctness: a name it misses (an assigned alias of the object, a
 * composed name) is not stored, so an access of it still aborts by name.
 * (#8897) `script-function-properties.ts` asks the same scan for a Script's own functions.
 */
import { identifierValueSymbol, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` spells the global object: `globalThis`, or a Script's top-level `this`. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** The keys a node spells beside the expressions `objects`, any of which may be the global object. */
interface SpelledKeys {
  readonly keys: readonly string[];
  readonly objects: readonly ts.Expression[];
}

/** The literal arguments of a call, each beside the others: `verify(this, "Map")`. */
export const argumentKeys = (node: ts.Node): SpelledKeys | undefined =>
  ts.isCallExpression(node)
    ? {
        keys: node.arguments
          .map(skipOuterExpressions)
          .flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : [])),
        objects: node.arguments,
      }
    : undefined;

/** The key of a member access: `globalThis.f`, `this["f"]`. */
export function memberKey(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const key = literalFieldName(node);
  return key === undefined ? undefined : { keys: [key], objects: [node.expression] };
}

/** The names in the body of a `with` over the object, which read it before their own bindings. */
export function withBodyNames(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isWithStatement(node)) return undefined;
  const keys: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child)) keys.push(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node.statement);
  return { keys, objects: [node.expression] };
}

/** The names of `eligible` that the sources spell, by `rules`, beside the global object or (#8897) a `var g = this`. */
export function namesBesideGlobalObject(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  eligible: Pick<ReadonlySet<string>, "has">,
  ...rules: readonly ((node: ts.Node) => SpelledKeys | undefined)[]
): ReadonlySet<string> {
  const holdsGlobalObject = (node: ts.Expression): boolean => {
    const object = skipOuterExpressions(node);
    if (!ts.isIdentifier(object) || object.text === "globalThis") return spellsGlobalObject(object);
    const declarations = identifierValueSymbol(checker, object)?.declarations ?? [];
    return declarations.some((d) => ts.isVariableDeclaration(d) && d.initializer && spellsGlobalObject(d.initializer));
  };
  const spelled = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const rule of rules) {
      const { keys = [], objects = [] } = rule(node) ?? {};
      const names = keys.filter((key) => eligible.has(key));
      if (names.length > 0 && objects.some(holdsGlobalObject)) for (const name of names) spelled.add(name);
    }
    ts.forEachChild(node, visit);
  };
  for (const source of sourceFiles)
    if (source.text.includes("this") || source.text.includes("globalThis") || source.text.includes("\\")) visit(source);
  return spelled;
}
