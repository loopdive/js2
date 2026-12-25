// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The syntax tree of the part of Python that this frontend compiles. */
import type { PythonPosition } from "./diagnostics.js";

export type ArithmeticOperator = "+" | "-" | "*" | "/" | "//" | "%" | "**";
export type NumberComparison = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type ComparisonOperator = NumberComparison | "is" | "is not";

export interface Node {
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

export type Annotation = Node &
  (
    | { readonly kind: "name"; readonly name: string }
    | { readonly kind: "none" }
    | { readonly kind: "list"; readonly element: Annotation }
    /** `X | None` */
    | { readonly kind: "optional"; readonly type: Annotation }
    /** `"X"`, which Python does not evaluate. */
    | { readonly kind: "quoted"; readonly type: Annotation }
  );

export interface Declaration extends Node {
  readonly name: string;
  readonly annotation: Annotation;
}

export interface Parameter extends Declaration {
  /** A constant, which can be evaluated at each call instead of once. */
  readonly standard: Expression | undefined;
}

/** What a program around the Python code defines, in Python's terms (`imported/exits.ts`). */
export interface Foreign {
  /** The expression of the other language that stands for a call with these arguments. */
  readonly use: (args: readonly string[]) => string;
  /** What a message calls its result. */
  readonly result: string;
}

export interface FunctionDefinition extends Node {
  readonly kind: "function";
  /** Its code is no Python, and `body` is empty. */
  readonly foreign?: Foreign;
  readonly name: string;
  readonly parameters: readonly Parameter[];
  readonly returns: Annotation | undefined;
  readonly body: readonly Statement[];
}

export interface ClassDefinition extends Node {
  readonly kind: "class";
  /** Its instances are objects of another language. The methods `get x` and `set x` stand for its field `x`. */
  readonly isForeign?: boolean;
  readonly name: string;
  readonly fields: readonly Declaration[];
  readonly methods: readonly FunctionDefinition[];
}

export type Definition = FunctionDefinition | ClassDefinition;

/** `from module import name as local` */
export interface ImportedNames extends Node {
  readonly kind: "from";
  /** With the dots in front. */
  readonly module: string;
  readonly names: readonly (Node & {
    readonly name: string;
    readonly local: string;
  })[];
}

export type Statement =
  | FunctionDefinition
  | ClassDefinition
  | (Node &
      (
        | { readonly kind: "expression"; readonly value: Expression }
        | {
            readonly kind: "assign";
            readonly target: Expression;
            readonly annotation: Annotation | undefined;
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
        | ImportedNames
        /** `from __future__ import annotations`: no annotation is evaluated. */
        | { readonly kind: "future" }
        | { readonly kind: "break" }
        | { readonly kind: "continue" }
        | { readonly kind: "pass" }
      ));

export type StatementOf<K extends Statement["kind"]> = Extract<Statement, { readonly kind: K }>;
