// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The entries of compiled code: some passes of a loop, or a call of a function. */
import { returnsValue } from "../../annotating/flow.js";
import { localNames } from "../../names.js";
import { parsePython } from "../../parser.js";
import type { Scope } from "../../staged/scope.js";
import type { FunctionObject } from "../../staged/values.js";
import type { Expression, FunctionDefinition, Statement, StatementOf } from "../../syntax.js";
import { OWN } from "./crossing-code.js";
import type { Dependencies } from "./dependencies.js";
import { nameNode, nodesOf, rewritten, START, usedNames } from "./names.js";
import { Unfit } from "./unfit.js";
import { type Entry, interruptible, ITEMS, RESULT, type Variable } from "./unit-code.js";

/** How a run of `OWN + "run"` ended. */
export const End = { passes: 0, over: 1, returned: 2, broken: 3 } as const;

const [FROM, TO, STEP] = [`${OWN}from`, `${OWN}to`, `${OWN}step`];
const slotOf = (name: string): string => `${OWN}v_${name}`;

/** What a loop goes over: the elements of a list, nothing for a `while`, or numbers, of which most are next to each other. */
export type Source = "range" | "next numbers" | "items" | "while";

/** Some passes of the loop `at`. Its `else` stays with the interpreter. */
export function loopEntry(
  loop: StatementOf<"for" | "while">,
  scope: Scope,
  source: Source,
  dependencies: Dependencies,
): Entry {
  const at = { ...loop, otherwise: [] };
  const names = variableNames(at, scope, dependencies);
  dependencies.useAttributes(at);
  const changed = localNames([at]);
  const own = [...names]
    .filter(([name, cells]) => cells !== scope.module.cells || !dependencies.shared.has(name))
    .map(([name, cells]): Variable => {
      const isOfFile = cells === scope.module.cells;
      return { name, isOfFile, slot: slotOf(name), isChanged: changed.has(name) };
    });
  const isOwn = new Set(own.filter(({ isOfFile }) => isOfFile).map(({ name }) => name));
  const isAssigned = (name: string): boolean => names.get(name) === scope.module.cells && changed.has(name);
  const shared = sharedVariables(dependencies, isAssigned).filter(({ name }) => !isOwn.has(name));
  const load = own.map(({ name, slot }) => assignment(name, slot));
  const store = own.filter(({ isChanged }) => isChanged).map(({ name, slot }) => assignment(slot, name));
  const end = (how: number): readonly Statement[] => [...store, ...parsePython(`return ${how}`)];

  if (nodesOf(at.body, "try").some((each) => nodesOf(each, "return", "break").length))
    throw new Unfit("a 'try' with a way out of the loop");
  const hasResult = nodesOf(at.body, "return").some(({ value }) => value && value.kind !== "none");
  const body = rewritten(at.body, (each, isInLoop) => {
    if (each.kind === "break" && !isInLoop) return end(End.broken);
    if (each.kind !== "return") return [each];
    const value = each.value ?? { kind: "none", position: each.position };
    return [...(hasResult ? [assigning(RESULT, value)] : []), ...end(End.returned)];
  });
  const globals = [
    `${OWN}fuel`,
    ...(hasResult ? [RESULT] : []),
    ...(source === "items" ? [ITEMS] : []),
    ...[...own, ...shared].map(({ slot }) => slot),
  ];
  const code = [
    ...parsePython(`global ${globals.join(", ")}`),
    ...load,
    ...interruptible(passes(at, source, body, end(End.over))),
    ...end(End.passes),
  ];
  return {
    code: [runFunction([FROM, TO, STEP], code, at)],
    variables: [...own, ...shared],
    takesItems: source === "items",
    shown: scope.running ? [] : nodesOf(at, "expression").map(({ value }) => value),
    returnsValue: hasResult,
  };
}

/** The names of `at` that have a value of the session, with the cells where it is. */
function variableNames(at: Statement, scope: Scope, dependencies: Dependencies) {
  const { module, running } = scope;
  if (running === "class" || (running && scope.outer !== module))
    throw new Unfit("code inside of a class or a closure");
  if (nodesOf(at, "function", "class", "import", "from", "nonlocal", "global", "delete", "with").length)
    throw new Unfit("a definition in a loop");
  const assigned = localNames([at]);
  const locals = running?.callee.facts.locals;
  const found = new Map<string, Scope["cells"]>();
  const outside: string[] = [];
  for (const name of new Set([...usedNames(at), ...assigned])) {
    const isLocal = running && !scope.globals.has(name) && (locals!.has(name) || scope.cells.peek(name) !== undefined);
    const cells = isLocal ? scope.cells : module.cells;
    if ((isLocal || assigned.has(name)) && !cells.peek(name)) throw new Unfit(`'${name}' has no value yet`);
    if (isLocal) found.set(name, cells);
    else outside.push(name);
  }
  for (const name of dependencies.add(outside)) found.set(name, module.cells);
  return found;
}

/** The variables of the file that the functions can change. */
function globalsOf({ functions, classes }: Dependencies): ReadonlySet<string> {
  const code = [...functions.values(), ...[...classes.values()].map(({ definition }) => definition)];
  return new Set(nodesOf(code, "global").flatMap(({ names }) => names));
}

/** The variables of the file that functions use. */
function sharedVariables(dependencies: Dependencies, isAssigned = (_name: string) => false): readonly Variable[] {
  const changed = globalsOf(dependencies);
  return [...dependencies.shared].map((name) => ({
    name,
    isOfFile: true,
    slot: name,
    isChanged: changed.has(name) || isAssigned(name),
  }));
}

/** `body` for the passes from `FROM` to `TO`; `over`: what to do where the loop ends by itself. */
function passes(
  at: StatementOf<"for" | "while">,
  source: Source,
  body: readonly Statement[],
  over: readonly Statement[],
): readonly Statement[] {
  const { position } = at;
  const leave = (condition: Expression): Statement => ({
    kind: "if",
    condition,
    then: over,
    otherwise: [],
    position,
  });
  if (at.kind === "while") {
    const [loop, count] = parsePython(`while ${FROM} < ${TO}: pass\n${FROM} += 1`) as [StatementOf<"while">, Statement];
    return [{ ...loop, body: [leave({ kind: "not", operand: at.condition, position }), count, ...body] }];
  }
  if (source !== "items") {
    const step = source === "range" ? `, ${STEP}` : "";
    const [loop] = parsePython(`for _ in range(${FROM}, ${TO}${step}): pass`) as [StatementOf<"for">];
    return [{ ...loop, target: at.target, body, position }];
  }
  const [loop, test, item] = parsePython(
    `for ${OWN}index in range(${FROM}, ${TO}): pass\n${OWN}index >= len(${ITEMS})\n${ITEMS}[${OWN}index]`,
  ) as [StatementOf<"for">, StatementOf<"expression">, StatementOf<"expression">];
  const take: Statement = { kind: "assign", target: at.target, annotation: undefined, value: item.value, position };
  return [{ ...loop, body: [leave(test.value), take, ...body], position }];
}

const assigning = (name: string, value: Expression): Statement => ({
  kind: "assign",
  target: nameNode(name, value),
  annotation: undefined,
  value,
  position: value.position,
});
const assignment = (target: string, value: string): Statement => assigning(target, nameNode(value, START));

function runFunction(
  names: readonly string[],
  body: readonly Statement[],
  { position }: Statement,
): FunctionDefinition {
  const int = { kind: "name", name: "int", position } as const;
  const parameters = names.map((name) => ({ name, annotation: int, standard: undefined, position }));
  return { kind: "function", name: `${OWN}run`, parameters, returns: int, body, position };
}

export function callEntry(callee: FunctionObject, scope: Scope, dependencies: Dependencies): Entry {
  const { parameters, owner, name } = callee;
  const definition = dependencies.addFunction(callee);
  if (name.startsWith("__")) throw new Unfit("Python calls it by itself");
  if (parameters.some(({ rest }) => rest)) throw new Unfit("a function that takes any number of arguments");
  if (owner) {
    dependencies.addClass(owner);
    dependencies.useAttribute(name);
  } else if (dependencies.add([name]).length || dependencies.functions.get(name) !== definition)
    throw new Unfit(`'${name}' is something else now`);
  const variables = parameters.map(
    (each): Variable => ({ name: each.name, isOfFile: false, slot: slotOf(each.name), isChanged: false }),
  );
  const args = parameters.map((each) => `${each.only === "keyword" ? `${each.name}=` : ""}${slotOf(each.name)}`);
  const call = `${owner ? `${args.shift()}.` : ""}${name}(${args.join(", ")})`;
  const hasResult = returnsValue(definition);
  const code = hasResult ? `global ${RESULT}\n${RESULT} = ${call}` : call;
  return {
    code: [runFunction([], parsePython(`${code}\nreturn ${End.returned}`), definition)],
    variables: [...variables, ...sharedVariables(dependencies)],
    takesItems: false,
    shown: [],
    returnsValue: hasResult,
  };
}
