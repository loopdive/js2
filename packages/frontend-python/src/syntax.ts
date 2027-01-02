// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's syntax tree. The staged translation (`staged/`) takes all of it; the typed one refuses what it has no types
 * for (`typed-subset.ts`).
 */
import type { DictName } from "./dictionaries.js";
import type { PythonPosition } from "./diagnostics.js";

export type NumberOperator = "+" | "-" | "*" | "/" | "//" | "%" | "**" | "@";
export type BitOperator = "|" | "^" | "&" | "<<" | ">>";
export type ArithmeticOperator = NumberOperator | BitOperator;
export type OrderComparison = "<" | "<=" | ">" | ">=";
export type NumberComparison = OrderComparison | "==" | "!=";
export const isShift = (op: ArithmeticOperator): op is "<<" | ">>" => op === "<<" || op === ">>";
export const isBitOperator = (op: ArithmeticOperator): op is BitOperator =>
  op === "|" || op === "^" || op === "&" || isShift(op);
export type ComparisonOperator = NumberComparison | "is" | "is not" | "in" | "not in";

export interface Node {
  readonly position: PythonPosition;
}

export type Expression = Node &
  (
    | { readonly kind: "int"; readonly value: number; /** As the program has it. */ readonly text?: string }
    | { readonly kind: "float"; readonly value: number }
    | { readonly kind: "imaginary"; readonly value: number }
    | { readonly kind: "bool"; readonly value: boolean }
    | { readonly kind: "none" }
    /** One code unit per byte, including zeros. Never a Python str. */
    | { readonly kind: "bytes"; readonly value: string }
    | { readonly kind: "str"; readonly value: string }
    | { readonly kind: "name"; readonly name: string }
    | { readonly kind: "ellipsis" }
    | { readonly kind: "list"; readonly elements: readonly Expression[] }
    | { readonly kind: "tuple"; readonly elements: readonly Expression[] }
    /** An entry without a key is `**value`. */
    | {
        readonly kind: "set";
        readonly elements: readonly Expression[];
        /** Only a loop sees it. */
        readonly isIterated?: boolean;
      }
    | { readonly kind: "dict"; readonly entries: readonly DictEntry[] }
    /** `(name := value)` */
    | {
        readonly kind: "named";
        readonly spelling?: string;
        readonly target: ExpressionOf<"name">;
        readonly value: Expression;
      }
    /** `*value` among the elements of a list or the arguments of a call. */
    | { readonly kind: "starred"; readonly value: Expression }
    | {
        readonly kind: "slice";
        readonly start: Expression | undefined;
        readonly stop: Expression | undefined;
        readonly step: Expression | undefined;
      }
    | {
        readonly kind: "comprehension";
        readonly end?: PythonPosition;
        readonly result: "list" | "set" | "generator" | "dict";
        /** Of a dict. */
        readonly key: Expression | undefined;
        readonly element: Expression;
        readonly clauses: readonly ComprehensionClause[];
      }
    /** Without a value it gives None; `isFrom`: all that `value` gives. */
    | { readonly kind: "await"; readonly operand: Expression }
    | { readonly kind: "yield"; readonly value: Expression | undefined; readonly isFrom: boolean }
    | { readonly kind: "lambda"; readonly parameters: readonly Parameter[]; readonly body: Expression }
    /** `{value!r:spec}` in an f-string, with a conversion or a format. */
    | {
        readonly kind: "formatted";
        readonly expressionText?: string;
        readonly value: Expression;
        readonly conversion: string | undefined;
        readonly spec: Expression;
      }
    /** The texts and values of an f-string, in order. */
    | { readonly kind: "format"; readonly parts: readonly Expression[]; readonly template?: boolean }
    | { readonly kind: "negate"; readonly operand: Expression }
    /** `+operand` */
    | { readonly kind: "plus"; readonly operand: Expression }
    /** `~operand` */
    | { readonly kind: "invert"; readonly operand: Expression }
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
        /** Present for the field that this argument of a class pattern stands for (`ClassDefinition.matched`). */
        readonly argument?: number;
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
        /** Without a name: `**value`. */
        readonly keywords: readonly { readonly name: string | undefined; readonly value: Expression }[];
      }
  );

/** The types of a pattern with brackets or braces. No program can write these names. */
export const SEQUENCE = "<sequence>";
export const MAPPING = "<mapping>";

export interface DictEntry {
  readonly key: Expression | undefined;
  readonly value: Expression;
}

export interface ComprehensionClause {
  readonly isAsync?: boolean;
  readonly target: Expression;
  readonly iterable: Expression;
  readonly conditions: readonly Expression[];
}

export type ExpressionOf<K extends Expression["kind"]> = Extract<Expression, { readonly kind: K }>;

export type Annotation = Node & {
  /** What an import has to give a meaning: `Optional`, `deque`, `typing.List`. */
  readonly imported?: string;
} & (
    | { readonly kind: "name"; readonly name: string }
    | { readonly kind: "none" }
    | { readonly kind: "list"; readonly element: Annotation }
    /** `isLong`: `tuple[X, ...]`, with any number of the only element. */
    | { readonly kind: "tuple"; readonly elements: readonly Annotation[]; readonly isLong?: boolean }
    | { readonly kind: "deque"; readonly element: Annotation }
    /** `Iterator[X]`, `Iterable[X]` or `Generator[X, None, None]`, by the `name` of the class. */
    | { readonly kind: "iterator"; readonly name: string; readonly element: Annotation }
    | { readonly kind: "set"; readonly name: "set" | "frozenset"; readonly element: Annotation }
    | { readonly kind: DictName; readonly key: Annotation; readonly value: Annotation }
    /** `X | None` */
    | { readonly kind: "optional"; readonly type: Annotation }
    /** `X | Y` */
    | { readonly kind: "union"; readonly types: readonly Annotation[] }
    /** `"X"`, which Python does not evaluate. */
    | { readonly kind: "quoted"; readonly type: Annotation }
    /** Any other expression. `detail`: why the typed translation refuses it. */
    | { readonly kind: "other"; readonly detail: string }
  );

export interface Declaration extends Node {
  readonly name: string;
  readonly annotation: Annotation;
}

export interface Parameter extends Node {
  readonly name: string;
  /** Every parameter that the typed translation takes has one. */
  readonly annotation: Annotation | undefined;
  readonly standard: Expression | undefined;
  /** `*name` or `**name`. */
  readonly rest?: "*" | "**";
  /** How arguments reach it, if there is only one way: behind a `*`, or in front of a `/`. */
  readonly only?: "keyword" | "position";
  /** `standard` makes a new value for each call. */
  readonly isMade?: boolean;
  /** Whether it stands for a variable around a `lambda` that can have another value once the code runs again. */
  readonly changes?: boolean;
}

/** What a program around the Python code defines, in Python's terms (`imported/exits.ts`). */
export interface Foreign {
  /** The expression of the other language that stands for a call with these arguments. */
  readonly use: (args: readonly string[]) => string;
  /** What a message calls its result. */
  readonly result: string;
}

export interface TypeParameter extends Node {
  readonly declaredName?: string;
  readonly name: string;
  readonly flavor: "TypeVar" | "TypeVarTuple" | "ParamSpec";
  readonly bound?: Expression;
  readonly defaultType?: Expression;
}

interface DefinitionName {
  readonly typeParameters?: readonly TypeParameter[];
  /** The binding seen by a lookup, and the original spelling if the enclosing class changed it. */
  readonly name: string;
  readonly declaredName?: string;
}

export interface FunctionDefinition extends Node, DefinitionName {
  readonly kind: "function";
  /** Its code is no Python, and `body` is empty. A kernel is C code of the frontend itself. */
  readonly foreign?: Foreign | "kernel";
  readonly parameters: readonly Parameter[];
  readonly returns: Annotation | undefined;
  readonly decorators?: readonly Expression[];
  readonly body: readonly Statement[];
  /** There is a `yield` in its code. */
  readonly isGenerator?: boolean;
  readonly isAsync?: boolean;
  /** Python writes it, for whoever uses it. Its code can need more than the types have. */
  readonly isWritten?: boolean;
  /** An `__eq__` that returns None where the program returns `NotImplemented` (`own-equality.ts`). */
  readonly canPass?: boolean;
  /** A method that gets no instance. */
  readonly isStatic?: boolean;
}

export interface ClassDefinition extends Node, DefinitionName {
  readonly kind: "class";
  /** Its instances are objects of another language. The methods `get x` and `set x` stand for its field `x`. */
  readonly isForeign?: boolean;
  readonly fields: readonly Declaration[];
  readonly methods: readonly FunctionDefinition[];
  readonly decorators?: readonly Expression[];
  readonly bases?: readonly Expression[];
  /** Evaluated after the bases, including the metaclass in its source position. */
  readonly classKeywords?: ExpressionOf<"call">["keywords"];
  /** All of its code, in order. */
  readonly body?: readonly Statement[];
  /** Present for a `@dataclass`, whose methods are among the others (`dataclasses.ts`). */
  readonly data?: {
    readonly isFrozen: boolean;
    /** Python writes the four methods for its order. */
    readonly isOrdered: boolean;
    /** Python writes `__init__`. */
    readonly isInitialized: boolean;
    /** The fields that its hash comes from; undefined if it has none. */
    readonly hashed: readonly string[] | undefined;
    /** The fields to which the class assigns something: inside of it, that is what their names mean. */
    readonly assigned: readonly string[];
  };
  /** The fields that the arguments of a pattern `C(a, b)` stand for. */
  readonly matched?: readonly string[];
  /** Present for an `Enum` (`enums.ts`). `mixed`: its members are values of this type, too. */
  readonly enumeration?: {
    readonly mixed: "int" | "str" | undefined;
    readonly showsValue: boolean;
    /** The variables that hold its members (`enum-uses.ts`). */
    readonly members: readonly string[];
  };
}

export type Definition = FunctionDefinition | ClassDefinition;

/** `except type as name:` */
export interface Handler extends Node {
  readonly star?: boolean;
  /** One exception or a tuple; without it, every one. */
  readonly type: Expression | undefined;
  readonly name: string | undefined;
  readonly body: readonly Statement[];
}

/** `from module import name as local`; all names are the one name `*`. */
export interface ImportedNames extends Node {
  readonly kind: "from";
  /** With the dots in front. */
  readonly module: string;
  readonly names: readonly (Node & {
    readonly name: string;
    readonly local: string;
  })[];
}

/** Structural patterns have their own grammar. Capture names are bindings, never value expressions. */
export type Pattern = Node &
  (
    | { readonly form: "capture"; readonly name: string }
    | { readonly form: "value"; readonly value: Expression }
    | { readonly form: "as"; readonly pattern: Pattern; readonly name: string }
    | { readonly form: "or"; readonly alternatives: readonly Pattern[] }
    | { readonly form: "sequence"; readonly items: readonly Pattern[]; readonly star?: number }
    | {
        readonly form: "mapping";
        readonly entries: readonly { readonly key: Expression; readonly pattern: Pattern }[];
        readonly rest?: string;
      }
    | {
        readonly form: "class";
        readonly type: Expression;
        readonly args: readonly Pattern[];
        readonly attributes: readonly { readonly name: string; readonly pattern: Pattern }[];
      }
  );

export type PatternOf<F extends Pattern["form"]> = Extract<Pattern, { readonly form: F }>;

export interface MatchCase extends Node {
  readonly pattern: Pattern;
  readonly names: readonly string[];
  readonly guard?: Expression;
  readonly body: readonly Statement[];
}

export type Statement =
  | FunctionDefinition
  | ClassDefinition
  | (Node &
      (
        | ({ readonly kind: "typeAlias"; readonly value: Expression } & DefinitionName)
        | { readonly kind: "match"; readonly subject: Expression; readonly cases: readonly MatchCase[] }
        /** Code that `leave` with its name gets out of. No program can write the two. */
        | { readonly kind: "block"; readonly name: string; readonly body: readonly Statement[] }
        | { readonly kind: "leave"; readonly name: string }
        | { readonly kind: "expression"; readonly value: Expression }
        | {
            readonly kind: "assign";
            readonly target: Expression;
            /** `also = target = value` */
            readonly also?: readonly Expression[];
            readonly annotation: Annotation | undefined;
            readonly value: Expression;
          }
        /** `target: annotation` */
        | { readonly kind: "declaration"; readonly target: Expression; readonly annotation: Annotation }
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
            readonly otherwise: readonly Statement[];
          }
        | {
            readonly kind: "for";
            readonly delegates?: boolean;
            readonly isAsync?: boolean;
            readonly target: Expression;
            readonly iterable: Expression;
            readonly body: readonly Statement[];
            readonly otherwise: readonly Statement[];
          }
        | { readonly kind: "return"; readonly value: Expression | undefined }
        | {
            readonly kind: "raise";
            /** Without it, the exception that the `except` around it handles. */
            readonly error: Expression | undefined;
            /** `raise error from cause` */
            readonly cause?: Expression;
            /** Any exception, with its text as the whole message: `KeyError` would quote it. */
            readonly isWhole?: boolean;
          }
        | {
            readonly kind: "try";
            readonly body: readonly Statement[];
            readonly handlers: readonly Handler[];
            /** Behind a body without an exception. */
            readonly otherwise: readonly Statement[];
            /** In any case. */
            readonly last: readonly Statement[];
          }
        | { readonly kind: "global"; readonly names: readonly string[] }
        | { readonly kind: "nonlocal"; readonly names: readonly string[] }
        | { readonly kind: "assert"; readonly condition: Expression; readonly message: Expression | undefined }
        | {
            readonly kind: "with";
            readonly isAsync?: boolean;
            readonly items: readonly { readonly context: Expression; readonly target: Expression | undefined }[];
            readonly body: readonly Statement[];
          }
        | { readonly kind: "delete"; readonly targets: readonly Expression[] }
        /** `import a.b` binds `a`. With a private spelling of `a`, bind the root at its mangled name. */
        | { readonly kind: "import"; readonly module: string; readonly local?: string; readonly bindRoot?: boolean }
        | ImportedNames
        /** `from __future__ import annotations`: no annotation is evaluated. */
        | { readonly kind: "future"; readonly names: ImportedNames["names"] }
        | { readonly kind: "break" }
        | { readonly kind: "continue" }
        | { readonly kind: "pass" }
      ));

export type StatementOf<K extends Statement["kind"]> = Extract<Statement, { readonly kind: K }>;
