// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The members of an `Enum`: their names and values, by the text of the class. */
import { refuse } from "./diagnostics.js";
import { constantOf, intAt, intOf, keyOfConstant } from "./enum-values.js";
import type { ClassDefinition, Expression, ExpressionOf, FunctionDefinition, Node } from "./syntax.js";
import { writtenName } from "./written-code.js";

export const OFFERED = ["Enum", "IntEnum", "StrEnum", "auto", "unique"];

type Kind = Omit<NonNullable<ClassDefinition["enumeration"]>, "members">;

/** By the bases of a class, in order. */
const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["Enum", { mixed: undefined, showsValue: false }],
  ["int, Enum", { mixed: "int", showsValue: false }],
  ["str, Enum", { mixed: "str", showsValue: false }],
  ["IntEnum", { mixed: "int", showsValue: true }],
  ["StrEnum", { mixed: "str", showsValue: true }],
]);

interface Member {
  readonly owner: string;
  readonly value: Expression;
}

export interface Enumeration {
  readonly definition: ClassDefinition;
  readonly kind: Kind;
  /** The value of each name; a second name for a value belongs to the member with the first one. */
  readonly members: ReadonlyMap<string, Member>;
}

type Members = Map<string, Member>;

/** Undefined for a class that is no `Enum`. */
export function enumerationOf(
  definition: ClassDefinition,
  imported: ReadonlyMap<string, string>,
): Enumeration | undefined {
  const bases = (definition.bases ?? []).map((base) => ({ base, name: imported.get(writtenName(base)) }));
  if (!bases.some(({ name }) => name)) return undefined;
  const kind = KINDS.get(bases.map(({ base, name }) => name ?? writtenName(base)).join(", "));
  if (!kind) return refuse("these bases of an enum are not supported", definition);
  const others = (definition.decorators ?? []).filter((each) => imported.get(writtenName(each)) !== "unique");
  const isUnique = others.length < (definition.decorators?.length ?? 0);
  const members: Members = new Map();
  for (const statement of definition.body ?? []) {
    if (statement.kind === "function") checkMethod(statement, kind);
    if (statement.kind === "declaration") refuse("a declaration in an enum is not supported", statement);
    if (statement.kind !== "assign") continue;
    const { target, also, value: written } = statement;
    if (target.kind !== "name" || also) return refuse("each member of an enum needs an assignment", statement);
    const isAuto = written.kind === "call" && imported.get(writtenName(written.callee)) === "auto";
    const value = isAuto
      ? automatic(target.name, kind, [...members.values()], written)
      : constantOf(written, (other) => members.get(other)?.value);
    requireFitting(value, kind, written);
    addMember(members, target, value, isUnique);
  }
  return { definition: { ...definition, decorators: others }, kind, members };
}

function addMember(members: Members, target: ExpressionOf<"name">, value: Expression, isUnique: boolean): void {
  const { name } = target;
  if (/^(__.*|_.*_|mro)$/.test(name)) refuse(`the name '${name}' in an enum is not supported`, target);
  if (members.has(name)) refuse(`'${name}' is defined twice`, target);
  const key = keyOfConstant(value);
  const owner = [...members].find(([, member]) => keyOfConstant(member.value) === key)?.[0] ?? name;
  if (owner !== name && isUnique) refuse(`duplicate values found in the enum: ${name} -> ${owner}`, target);
  members.set(name, { owner, value });
}

function requireFitting(value: Expression, { mixed }: Kind, at: Node): void {
  const isFitting = !mixed || (mixed === "int" ? intOf(value) !== undefined : value.kind === mixed);
  if (!isFitting) refuse(`the value of this member has to be of type ${mixed}`, at);
}

/** What a number or a text does by itself would come before most of the methods with such a name. */
function checkMethod(method: FunctionDefinition, { mixed, showsValue }: Kind): void {
  const { name } = method;
  const isShown = ["__str__", "__repr__"].includes(name);
  const isRefused = isShown ? showsValue : mixed ? name.startsWith("__") : ["__init__", "__eq__"].includes(name);
  if (isRefused || /^_[^_].*_$/.test(name)) refuse(`the method '${name}' in an enum is not supported`, method);
}

/** What `auto()` stands for. */
function automatic(
  name: string,
  { mixed, showsValue }: Kind,
  earlier: readonly { readonly value: Expression }[],
  at: Expression,
): Expression {
  if (mixed === "str") {
    if (!showsValue) refuse("auto() in an enum of texts is only supported with StrEnum", at);
    return { kind: "str", value: name.toLowerCase(), position: at.position };
  }
  const before = earlier.map(
    ({ value }) => intOf(value) ?? refuse("auto() behind a value that is no int is not supported", at),
  );
  return intAt(before.length ? Math.max(...before) + 1 : 1, at);
}
