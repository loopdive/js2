// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The syntax tree of a C program. The parser has already found out which types it names. */
import type { CPosition } from "./diagnostics.js";
import type { ArithmeticType, CType, FunctionType } from "./types.js";

export interface Node {
  readonly position: CPosition;
}

export type ArithmeticOperator = "+" | "-" | "*" | "/" | "%" | "<<" | ">>" | "&" | "|" | "^";
export type ComparisonOperator = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type BinaryOperator = ArithmeticOperator | ComparisonOperator | "&&" | "||" | ",";

export interface NumberExpression extends Node {
  readonly kind: "number";
  readonly type: ArithmeticType;
  /** A bigint for an integer type. */
  readonly value: number | bigint;
}
export interface NameExpression extends Node {
  readonly kind: "name";
  readonly name: string;
  /** The `local` of the variable, if the function has one of that name here. */
  readonly local: string | undefined;
}
export interface CallExpression extends Node {
  readonly kind: "call";
  readonly callee: Expression;
  readonly arguments: readonly Expression[];
}
export type Expression =
  | NumberExpression
  | NameExpression
  | CallExpression
  /** `bytes` ends with the zero that ends a C string. */
  | (Node & { readonly kind: "text"; readonly bytes: Uint8Array })
  | (Node & {
      readonly kind: "unary";
      readonly operator: "-" | "+" | "!" | "~" | "*" | "&";
      readonly value: Expression;
    })
  | (Node & {
      readonly kind: "step";
      readonly operator: "+" | "-";
      /** The result is the value before the step. */
      readonly before: boolean;
      readonly target: Expression;
    })
  | (Node & {
      readonly kind: "binary";
      readonly operator: BinaryOperator;
      readonly left: Expression;
      readonly right: Expression;
    })
  | (Node & {
      readonly kind: "assign";
      readonly operator: ArithmeticOperator | undefined;
      readonly target: Expression;
      readonly value: Expression;
    })
  | (Node & {
      readonly kind: "conditional";
      readonly condition: Expression;
      readonly then: Expression;
      readonly else: Expression;
    })
  | (Node & { readonly kind: "index"; readonly base: Expression; readonly index: Expression })
  /** `base` is a struct, or with `arrow` the address of one. */
  | (Node & { readonly kind: "member"; readonly base: Expression; readonly name: string; readonly arrow: boolean })
  | (Node & { readonly kind: "cast"; readonly type: CType; readonly value: Expression })
  | (Node & { readonly kind: "size"; readonly of: CType | Expression })
  /** `va_arg(list, type)` */
  | (Node & { readonly kind: "next-argument"; readonly list: Expression; readonly type: CType });

export interface InitializerList extends Node {
  readonly kind: "list";
  readonly items: readonly InitializerItem[];
}
export interface InitializerItem {
  /** `.name` or `[index]`: where the value goes. Without it, behind the one before. */
  readonly designator?: string | number;
  readonly value: Initializer;
}
export type Initializer = Expression | InitializerList;

export interface Variable extends Node {
  readonly name: string;
  readonly type: CType;
  readonly initializer: Initializer | undefined;
  readonly storage: "automatic" | "static" | "extern";
  /** Tells the variables of functions apart, also those of one name; undefined for one outside of functions. */
  readonly local: string | undefined;
}

export type Statement =
  | (Node & { readonly kind: "goto"; readonly name: string })
  | (Node & { readonly kind: "label"; readonly name: string; readonly body: Statement })
  | (Node & { readonly kind: "block"; readonly statements: readonly Statement[] })
  | (Node & { readonly kind: "declaration"; readonly variables: readonly Variable[] })
  | (Node & { readonly kind: "expression"; readonly value: Expression })
  | (Node & {
      readonly kind: "if";
      readonly condition: Expression;
      readonly then: Statement;
      readonly else: Statement | undefined;
    })
  | (Node & { readonly kind: "while"; readonly condition: Expression; readonly body: Statement })
  | (Node & { readonly kind: "do"; readonly condition: Expression; readonly body: Statement })
  | (Node & {
      readonly kind: "for";
      readonly first: Statement | undefined;
      readonly condition: Expression | undefined;
      readonly step: Expression | undefined;
      readonly body: Statement;
    })
  | (Node & { readonly kind: "switch"; readonly value: Expression; readonly clauses: readonly SwitchClause[] })
  | (Node & { readonly kind: "return"; readonly value: Expression | undefined })
  | (Node & { readonly kind: "break" })
  | (Node & { readonly kind: "continue" });

export interface SwitchClause {
  /** Undefined for `default`. */
  readonly test: number | undefined;
  /** It goes on with the next clause unless it leaves. */
  readonly body: readonly Statement[];
}

export interface FunctionDefinition extends Node {
  readonly name: string;
  readonly type: FunctionType;
  readonly parameters: readonly Variable[];
  /** Undefined for a declaration. */
  readonly body: readonly Statement[] | undefined;
}

export interface TranslationUnit {
  /** File-scope names with internal linkage. */
  readonly internal: ReadonlySet<string>;
  readonly functions: ReadonlyMap<string, FunctionDefinition>;
  readonly variables: ReadonlyMap<string, Variable>;
}
