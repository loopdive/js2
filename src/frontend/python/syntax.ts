// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The syntax tree of the part of Python that this frontend compiles. */
import type { PythonPosition } from "./diagnostics.js";

export type ArithmeticOperator = "+" | "-" | "*" | "/" | "//" | "%" | "**";
export type ComparisonOperator = "==" | "!=" | "<" | "<=" | ">" | ">=";

interface Node {
  readonly position: PythonPosition;
}

export type Expression = Node &
  (
    | { readonly kind: "int"; readonly value: number }
    | { readonly kind: "float"; readonly value: number }
    | { readonly kind: "bool"; readonly value: boolean }
    | { readonly kind: "none" }
    | { readonly kind: "str"; readonly value: string }
    | { readonly kind: "name"; readonly name: string }
    | { readonly kind: "list"; readonly elements: readonly Expression[] }
    /** The texts and values of an f-string, in order. */
    | { readonly kind: "format"; readonly parts: readonly Expression[] }
    | { readonly kind: "negate"; readonly operand: Expression }
    | { readonly kind: "not"; readonly operand: Expression }
    | {
        readonly kind: "arithmetic";
        readonly operator: ArithmeticOperator;
        readonly left: Expression;
        readonly right: Expression;
      }
    | {
        readonly kind: "and";
        readonly left: Expression;
        readonly right: Expression;
      }
    | {
        readonly kind: "or";
        readonly left: Expression;
        readonly right: Expression;
      }
    /** `first < second <= third`: one operator less than operands. */
    | {
        readonly kind: "comparison";
        readonly operands: readonly Expression[];
        readonly operators: readonly ComparisonOperator[];
      }
    | {
        readonly kind: "conditional";
        readonly condition: Expression;
        readonly whenTrue: Expression;
        readonly whenFalse: Expression;
      }
    | {
        readonly kind: "attribute";
        readonly object: Expression;
        readonly name: string;
      }
    | {
        readonly kind: "index";
        readonly object: Expression;
        readonly index: Expression;
      }
    | {
        readonly kind: "call";
        readonly callee: Expression;
        readonly args: readonly Expression[];
        readonly keywords: readonly {
          readonly name: string;
          readonly value: Expression;
        }[];
      }
  );

export type ExpressionOf<K extends Expression["kind"]> = Extract<Expression, { readonly kind: K }>;

export interface Parameter extends Node {
  readonly name: string;
  readonly annotation: Expression;
}

export interface FunctionDefinition extends Node {
  readonly kind: "function";
  readonly name: string;
  readonly parameters: readonly Parameter[];
  readonly returns: Expression | undefined;
  readonly body: readonly Statement[];
}

export type Statement =
  | FunctionDefinition
  | (Node &
      (
        | { readonly kind: "expression"; readonly value: Expression }
        | {
            readonly kind: "assign";
            readonly target: Expression;
            readonly annotation: Expression | undefined;
            readonly value: Expression;
          }
        | {
            readonly kind: "augmented";
            readonly target: Expression;
            readonly operator: ArithmeticOperator;
            readonly value: Expression;
          }
        | {
            readonly kind: "if";
            readonly condition: Expression;
            readonly then: readonly Statement[];
            readonly otherwise: readonly Statement[];
          }
        | {
            readonly kind: "while";
            readonly condition: Expression;
            readonly body: readonly Statement[];
          }
        | {
            readonly kind: "for";
            readonly target: string;
            readonly iterable: Expression;
            readonly body: readonly Statement[];
          }
        | { readonly kind: "return"; readonly value: Expression | undefined }
        | { readonly kind: "raise"; readonly error: Expression }
        | { readonly kind: "global"; readonly names: readonly string[] }
        | { readonly kind: "import"; readonly module: string }
        | { readonly kind: "break" }
        | { readonly kind: "continue" }
        | { readonly kind: "pass" }
      ));

export type StatementOf<K extends Statement["kind"]> = Extract<Statement, { readonly kind: K }>;
