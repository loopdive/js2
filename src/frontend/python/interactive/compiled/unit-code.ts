// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A loop or a function of a session as a program of its own: what it uses, and an entry that the host calls. */
import { inferred } from "../../annotating/annotated.js";
import { returnsValue } from "../../annotating/flow.js";
import { annotationOf as annotationOfTerm } from "../../annotating/terms.js";
import { parsePython } from "../../parser.js";
import type { Scope } from "../../staged/scope.js";
import type { Cells, ListObject, Value } from "../../staged/values.js";
import type { Annotation, Expression, FunctionDefinition, Parameter, Statement } from "../../syntax.js";
import { STARTED, withStartedSums } from "./started-sums.js";
import { classCode, fieldsOf, withFields } from "./typed-classes.js";
import { EMPTY_LIST, NONE, variable, firstValue } from "./first-values.js";
import { requireSilent } from "./effects.js";
import { blank, crossingCode, OWN, PLACE } from "./crossing-code.js";
import { type Dependencies, recursive } from "./dependencies.js";
import { type Layout, type LayoutOf, Layouts } from "./layouts.js";
import { nodesOf, rewritten, START } from "./names.js";
import { annotationOf, anyway, type Shape, Shapes } from "./shapes.js";
import { Unfit } from "./unfit.js";

/** A variable of the session that the code reads or changes. */
export interface Variable {
  readonly name: string;
  /** It is one of the file, not one of the function that runs. */
  readonly isOfFile: boolean;
  /** The variable of the compiled module that holds it before and behind a run. */
  readonly slot: string;
  readonly isChanged: boolean;
}

/** What the host calls, `OWN + "run"`; its result says how the run ended. */
export interface Entry {
  readonly code: readonly Statement[];
  readonly variables: readonly Variable[];
  /** The code uses `ITEMS`, what a loop goes over. */
  readonly takesItems: boolean;
  /** What expressions outside of functions give, which the prompt shows, also in a loop. */
  readonly shown: readonly Expression[];
  readonly returnsValue: boolean;
}

/** Where the variables of an entry are at the moment. */
export interface Values {
  readonly scope: Scope;
  readonly items?: ListObject;
}

export const cellsOf = ({ isOfFile }: Variable, { scope }: Values): Cells =>
  isOfFile ? scope.module.cells : scope.cells;

export interface UnitProgram {
  readonly statements: readonly Statement[];
  /** Those among them that are the session's own code. */
  readonly code: readonly Statement[];
  readonly layouts: ReadonlyMap<string, Layout>;
  /** So many calls can be nested without being counted. */
  readonly uncounted: number;
  /** By the names of the functions that make them. */
  readonly blanks: ReadonlyMap<string, LayoutOf<"instance">>;
}

export const ITEMS = `${OWN}items`;
export const RESULT = `${OWN}result`;
export const ASK = `${OWN}ask`;
const FUEL = `${OWN}fuel`;
const LEFT = `${OWN}left`;
/** How often the code gets to a loop or a function before it asks the host whether to stop. */
const FULL = 1_000_000;

const TICK = parsePython(`${FUEL} -= 1\nif ${FUEL} < 0:\n    ${OWN}pause()`);
const global = (...names: readonly string[]): Statement => ({ kind: "global", names, ...START });

const SUPPORT = parsePython(`
${FUEL}: int = ${FULL}
${LEFT}: int = 0
def ${OWN}pause() -> None:
    global ${FUEL}
    ${FUEL} = ${FULL}
    ${ASK}()
def ${STARTED}(length: int) -> int:
    if length == 0:
        raise ValueError("0 or 0.0")
    return 0
def ${OWN}allow(calls: int) -> None:
    global ${LEFT}
    ${LEFT} = calls
`);

/** `entryWith` answers the entry for what is known of the dependencies by then. */
export function unitProgram(
  entryWith: (dependencies: Dependencies) => Entry,
  dependencies: Dependencies,
  values: Values,
): { readonly entry: Entry; readonly program: UnitProgram } {
  for (;;) {
    const { size } = dependencies;
    const entry = entryWith(dependencies);
    const shapes = new Shapes();
    const variables = shapesOf(entry, values, shapes);
    for (const type of shapes.classes.keys()) dependencies.addClass(type);
    // Methods of those classes can change variables of the entry, or use others with instances of more classes.
    if (dependencies.size !== size) continue;
    requireSilent(entry.shown, dependencies);
    requireFree(entry, dependencies);
    return { entry, program: typed(entry, dependencies, shapes, variables) };
  }
}

/** What the code around that of the session is written with. */
const TAKEN = "len range ord chr sum int float bool str list tuple dict ValueError".split(" ");

function requireFree({ variables }: Entry, dependencies: Dependencies): void {
  const names = new Set(variables.map(({ name }) => name));
  const taken = TAKEN.find((name) => names.has(name) || dependencies.defines(name));
  if (taken) throw new Unfit(`'${taken}' has another meaning`);
}

/** The shapes of what the variables of the module hold, by their names. */
function shapesOf(entry: Entry, values: Values, shapes: Shapes): ReadonlyMap<string, Shape> {
  const held = entry.variables.map((each) => [each.slot, cellsOf(each, values).get(each.name)!] as const);
  if (values.items) held.push([ITEMS, values.items]);
  return new Map(held.map(([slot, value]) => [slot, shapes.of(value)]));
}

function typed(
  entry: Entry,
  dependencies: Dependencies,
  shapes: Shapes,
  held: ReadonlyMap<string, Shape>,
): UnitProgram {
  const variables = [...held].map(([slot, shape]) =>
    variable(slot, annotationOf(shape, START), shape.kind === "list" ? EMPTY_LIST : NONE),
  );
  // Its type is what the code gives it, so no value may say anything about it.
  if (entry.returnsValue) variables.push(variable(RESULT, undefined, { kind: "ellipsis", ...START }));
  const classes = [...dependencies.classes.values()].map((type) =>
    classCode(type, dependencies.methodsOf(type), shapes),
  );
  const cyclic = recursive(dependencies.functions, classes);
  const functions = [...dependencies.functions.values()].flatMap((each) => functionCode(each, cyclic));
  if (cyclic.size && nodesOf([functions, classes], "try").length)
    throw new Unfit("a 'try' where functions call themselves");
  const own = [
    ...dependencies.imports.values(),
    ...classes.map((each) => ({
      ...each,
      methods: each.methods.flatMap((method) => functionCode(method, cyclic, method.parameters[0])),
    })),
    ...variables,
    // Before the functions, because it knows the types of what it gives them.
    ...entry.code,
    ...functions,
  ];
  const { statements: found, module } = inferred(withStartedSums(own), []);
  const fields = new Map(
    [...dependencies.classes.values()].map((type) => [type.name, fieldsOf(type, module, shapes)] as const),
  );
  // What only the compiled code knows does not go out.
  const layouts = new Layouts(dependencies.classes, (name) => {
    return new Map([...fields.get(name)!].filter(([field]) => field !== PLACE));
  });
  const roots = new Map<string, Layout>();
  const statements = found.map((each) => {
    if (each.kind === "function") return withParameters(each);
    if (each.kind === "class")
      return withFields(
        { ...each, methods: each.methods.map(withParameters) },
        fields.get(each.name)!,
        dependencies.isMentioned(each.name),
      );
    if (each.kind !== "assign" || each.target.kind !== "name") return each;
    const { name } = each.target;
    const term = module.variables.get(name);
    const annotation =
      each.annotation ?? (term && annotationOfTerm(term, START)) ?? anyway(held.get(name) ?? { kind: "none" }, START);
    roots.set(name, layouts.of(annotation));
    return { ...each, annotation, value: firstValue(annotation) };
  });

  const instances = layouts.all.filter((each) => each.kind === "instance");
  const blanks = new Map(instances.map((each) => [blank(each), each]));
  const imported = [ASK, ...blanks.keys()].map((name) => ({ name, local: name, ...START }));
  return {
    statements: [
      // Classes can name each other in any order.
      { kind: "future", names: [{ name: "annotations", local: "annotations", ...START }], ...START },
      { kind: "from", module: OWN, names: imported, ...START },
      ...SUPPORT,
      ...statements,
      ...parsePython(crossingCode(layouts.all, roots)),
    ],
    code: statements,
    uncounted: functions.length + classes.flatMap(({ methods }) => methods).length,
    layouts: roots,
    blanks,
  };
}

/** `definition` with a type for the parameters that only get None, or that no code uses. */
const withParameters = (definition: FunctionDefinition): FunctionDefinition => ({
  ...definition,
  parameters: definition.parameters.map((each) => ({
    ...each,
    annotation: each.annotation ?? anyway({ kind: "none" }, START),
  })),
});

/** Let `body` ask the host from time to time whether to stop. */
export const interruptible = (body: readonly Statement[]): readonly Statement[] =>
  rewritten(body, (each) =>
    each.kind === "for" || each.kind === "while" ? [{ ...each, body: [...TICK, ...each.body] }] : [each],
  );

/** `definition` with pauses; one that can call itself counts its calls, because Python ends them at some depth. */
function functionCode(
  definition: FunctionDefinition,
  cyclic: ReadonlySet<string>,
  self?: Parameter,
): readonly FunctionDefinition[] {
  const { name, parameters, body } = definition;
  const paused = { ...definition, body: [global(FUEL), ...TICK, ...interruptible(body)] };
  if (!cyclic.has(name)) return [paused];
  if (name === "__init__") throw new Unfit("an '__init__' that can call itself");
  const inner = `${OWN}inside_${name}`;
  const args = parameters.map((each) => each.name);
  const callee = self ? `${self.name}.${inner}(${args.slice(1).join(", ")})` : `${inner}(${args.join(", ")})`;
  const [take, give] = returnsValue(definition) ? [`${OWN}answer = `, `return ${OWN}answer`] : ["", ""];
  const counted = parsePython(
    `global ${LEFT}\n${LEFT} -= 1\nif ${LEFT} < 0:\n    raise ValueError("depth")\n${take}${callee}\n${LEFT} += 1\n${give}`,
  );
  return [
    { ...paused, name: inner },
    { ...definition, body: counted },
  ];
}
