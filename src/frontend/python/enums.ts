// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `Enum`: a class with one instance for each member, each of them in a variable of its own, and the uses of the class
 * itself as a list, a search or such a variable. All of this happens before any type is known.
 */
import { refuse } from "./diagnostics.js";
import { type Enumeration, enumerationOf, OFFERED } from "./enum-members.js";
import { findName, listName, lookUpName, memberName, Uses } from "./enum-uses.js";
import { typeOfAll, writtenConstant } from "./enum-values.js";
import { ENUM_MODULE } from "./library.js";
import { expressionsIn } from "./names.js";
import type { Statement } from "./syntax.js";
import { codeAt, importedFrom } from "./written-code.js";

interface CodeParts {
  /** Of the values, as an annotation. */
  readonly type: string;
  /** How the text for `repr` begins, and the text for `str`. */
  readonly start: string;
  readonly shown: string;
  readonly variables: readonly string[];
  /** A line for each member. */
  readonly made: readonly string[];
  /** The code that finds a member by its second name. */
  readonly others: readonly string[];
}

const codeOf = ({ type, start, shown, variables, made, others }: CodeParts): string => `
class NAME:
    name: str
    value: ${type}

    def __init__(self, name: str, value: ${type}) -> None:
        self.name = name
        self.value = value

    def __repr__(self) -> str:
        return ${start} + self.name + f": {self.value!r}>"

    def __str__(self) -> str:
        return ${shown}

${made.join("\n")}
MEMBERS: list[NAME] = [${variables.join(", ")}]

def FIND(value: ${type}) -> NAME:
    for each in MEMBERS:
        if each.value == value:
            return each
    raise ValueError(f"{value!r} is not a valid " + "NAME")

def LOOK_UP(name: str) -> NAME:
${others.join("\n")}
    for each in MEMBERS:
        if each.name == name:
            return each
    raise KeyError(name)
`;

/** `statements` with other code for each `Enum` and for what uses it. */
export function withEnums(statements: readonly Statement[]): readonly Statement[] {
  const imported = importedFrom(statements, ENUM_MODULE, OFFERED);
  if (!imported.size) return statements;
  const enums = new Map<string, Enumeration>();
  for (const statement of statements)
    if (statement.kind === "class") {
      const found = enumerationOf(statement, imported);
      if (found && enums.has(statement.name)) refuse(`'${statement.name}' is defined twice`, statement);
      if (found) enums.set(statement.name, found);
    } else if (statement.kind === "from" && statement.module === ENUM_MODULE)
      for (const { name, position } of statement.names)
        if (!OFFERED.includes(name)) refuse(`${ENUM_MODULE}.${name} is not supported`, { position });
  requireOrder(statements, enums);
  const uses = new Uses(enums);
  return statements.flatMap((statement): readonly Statement[] => {
    if ((statement.kind === "from" || statement.kind === "import") && statement.module === ENUM_MODULE) return [];
    const found = statement.kind === "class" && enums.get(statement.name);
    return found ? madeOf(found, uses) : [uses.in(statement)];
  });
}

/** Python calculates a default where the definition stands. */
function requireOrder(statements: readonly Statement[], enums: ReadonlyMap<string, Enumeration>): void {
  const later = new Set(enums.keys());
  for (const statement of statements) {
    if (statement.kind !== "function" && statement.kind !== "class") continue;
    const parameters =
      statement.kind === "function" ? statement.parameters : statement.methods.flatMap((each) => each.parameters);
    const fields = statement.kind === "class" ? (statement.body ?? []).filter((each) => each.kind !== "function") : [];
    for (const { object } of expressionsIn([parameters, fields], "attribute"))
      if (object.kind === "name" && later.has(object.name))
        refuse(`the name '${object.name}' is not defined yet`, object);
    later.delete(statement.name);
  }
}

/** The class, its members and the functions that search them. */
function madeOf({ definition, kind, members }: Enumeration, uses: Uses): readonly Statement[] {
  const { name, position, bases: _, body = [], methods } = definition;
  const names = new Map<string, string>([
    ["NAME", name],
    ["MEMBERS", listName(name)],
    ["FIND", findName(name)],
    ["LOOK_UP", lookUpName(name)],
  ]);
  /** A name for `text`, which could be one of those above itself. */
  const placeholder = (text: string): string => {
    const made = `TEXT${names.size}`;
    names.set(made, text);
    return made;
  };
  const quoted = (text: string): string => `"${placeholder(text)}"`;
  const own = [...members].filter(([member, { owner }]) => member === owner);
  const variables = own.map(([member]) => placeholder(memberName(name, member)));
  const made = own.map(
    ([member, { value }], index) =>
      `${variables[index]}: NAME = NAME(${quoted(member)}, ${writtenConstant(value, quoted)})`,
  );
  const others = [...members]
    .filter(([member, { owner }]) => member !== owner)
    .map(([member, { owner }]) => `    if name == ${quoted(member)}: return ${placeholder(memberName(name, owner))}`);
  const isOwnEqual = methods.some((each) => each.name === "__eq__");
  const shown = kind.showsValue ? "str(self.value)" : `${quoted(`${name}.`)} + self.name`;
  const type = typeOfAll(
    own.map(([, { value }]) => value),
    definition,
  );
  const has = (method: string): boolean => methods.some((each) => each.name === method);
  const code = codeOf({ type, start: quoted(`<${name}.`), shown, variables, made, others });
  return codeAt(code, position, names).map((statement): Statement => {
    if (statement.kind === "function") return { ...statement, isWritten: true };
    if (statement.kind !== "class") return statement;
    const written = statement.methods.filter((each) => !has(each.name));
    return {
      ...definition,
      bases: [],
      fields: statement.fields,
      methods: [...written, ...methods.map((each) => uses.in(each))],
      body: body.filter((each) => each.kind !== "assign"),
      // With an `__eq__` of its own, a value that equals no member can still be one.
      enumeration: { ...kind, members: isOwnEqual ? [] : own.map(([member]) => memberName(name, member)) },
      data: { isFrozen: true, isOrdered: false, isInitialized: false, hashed: ["name"], assigned: [] },
    };
  });
}
