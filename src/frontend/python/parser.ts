// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements. */
import { refuse } from "./diagnostics.js";
import { ExpressionParser } from "./expressions.js";
import type {
  Annotation,
  ArithmeticOperator,
  ClassDefinition,
  Declaration,
  Expression,
  FunctionDefinition,
  Handler,
  Node,
  Parameter,
  Statement,
} from "./syntax.js";
import { tokenize } from "./tokens.js";

const AUGMENTED = /^(?:[-+*/%@|&^]|\*\*|\/\/|<<|>>)=$/;

class StatementParser extends ExpressionParser {
  /** What a statement that starts with this keyword goes on with. The other statements start with an expression. */
  private readonly keywords: Readonly<Record<string, (at: Node) => Statement>> = {
    def: (at) => this.definition(at),
    class: (at) => this.classDefinition(at),
    if: (at) => this.conditional(at),
    while: (at) => ({
      kind: "while",
      condition: this.named(),
      body: this.loopBody(),
      ...at,
    }),
    for: (at) => {
      const target = this.targets();
      this.expect("in");
      return {
        kind: "for",
        target,
        iterable: this.values(),
        body: this.loopBody(),
        ...at,
      };
    },
    return: (at) =>
      this.simple({
        kind: "return",
        value: this.endsLine() ? undefined : this.values(),
        ...at,
      }),
    raise: (at) => {
      const error = this.endsLine() ? undefined : this.expression();
      // The cause only shows in the report of an exception that ends the program, above its last line.
      if (error && this.accept("from")) this.expression();
      return this.simple({ kind: "raise", error, ...at });
    },
    try: (at) => this.guarded(at),
    global: (at) => this.outerNames("global", at),
    nonlocal: (at) => this.outerNames("nonlocal", at),
    import: (at) => this.simple(this.importedModule(at)),
    assert: (at) => {
      const condition = this.expression();
      return this.simple({
        kind: "assert",
        condition,
        message: this.accept(",") ? this.expression() : undefined,
        ...at,
      });
    },
    with: (at) => this.context(at),
    del: (at) => {
      const targets = this.values();
      return this.simple({ kind: "delete", targets: targets.kind === "tuple" ? targets.elements : [targets], ...at });
    },
    from: (at) => this.simple(this.importedNames(at)),
    break: (at) => this.simple({ kind: "break", ...at }),
    continue: (at) => this.simple({ kind: "continue", ...at }),
    pass: (at) => this.simple({ kind: "pass", ...at }),
  };

  program(): readonly Statement[] {
    const statements: Statement[] = [];
    while (!this.atA("end")) statements.push(this.statement());
    const start = isDocstring(statements[0]) ? 1 : 0;
    const late = statements.find(({ kind }, index) => kind === "future" && index !== start);
    if (late) refuse("this import has to be the first statement of the file", late);
    return statements;
  }

  private statement(): Statement {
    const { token } = this;
    if (this.at("@")) return this.decorated();
    const read = token.kind === "name" && Object.hasOwn(this.keywords, token.text) && this.keywords[token.text];
    if (!read) return this.simple(this.assignment());
    this.take();
    return read({ position: token.position });
  }

  private outerNames(kind: "global" | "nonlocal", at: Node): Statement {
    const names = [this.name()];
    while (this.accept(",")) names.push(this.name());
    return this.simple({ kind, names, ...at });
  }

  private decorated(): Statement {
    const { position } = this.token;
    const decorators: Expression[] = [];
    while (this.accept("@")) decorators.push(this.simple(this.expression()));
    if (this.accept("class")) return { ...this.classDefinition({ position }), decorators };
    this.expect("def");
    return { ...this.definition({ position }), decorators };
  }

  private context(at: Node): Statement {
    const items: { context: Expression; target: Expression | undefined }[] = [];
    do items.push({ context: this.expression(), target: this.accept("as") ? this.arithmetic(0) : undefined });
    while (this.accept(","));
    return { kind: "with", items, body: this.statements(), ...at };
  }

  private guarded(at: Node): Statement {
    const body = this.statements();
    const handlers: Handler[] = [];
    for (let { position } = this.token; this.accept("except"); { position } = this.token) {
      const type = this.at(":") ? undefined : this.expression();
      handlers.push({ type, name: this.accept("as") ? this.name() : undefined, body: this.statements(), position });
    }
    const unnamed = handlers.find(({ type }, index) => !type && index + 1 < handlers.length);
    if (unnamed) refuse("default 'except:' must be last", unnamed);
    const otherwise = handlers.length && this.accept("else") ? this.statements() : [];
    const last = this.accept("finally") ? this.statements() : [];
    if (!handlers.length && !last.length) refuse("expected 'except' or 'finally' block", this.token);
    return { kind: "try", body, handlers, otherwise, last, ...at };
  }

  private importedModule(at: Node): Statement {
    const module = this.moduleName();
    if (this.at(",")) refuse("an import of several modules in one statement is not supported", at);
    return { kind: "import", module, ...(this.accept("as") && { local: this.name() }), ...at };
  }

  private moduleName(): string {
    let dots = "";
    while (this.at(".") || this.at("...")) dots += this.take().text;
    if (dots && this.at("import")) return dots;
    const names = [this.name()];
    while (this.accept(".")) names.push(this.name());
    return dots + names.join(".");
  }

  private importedNames(at: Node): Statement {
    const module = this.moduleName();
    this.expect("import");
    if (this.at("*")) refuse("'import *' is not supported", at);
    const imported = () => {
      const { position } = this.token;
      const name = this.name();
      return { name, local: this.accept("as") ? this.name() : name, position };
    };
    const isEnclosed = this.accept("(");
    const names = isEnclosed ? this.listUntil(")", imported) : [imported()];
    while (!isEnclosed && this.accept(",")) names.push(imported());
    if (module !== "__future__") return { kind: "from", module, names, ...at };
    if (names.length !== 1 || names[0]!.name !== "annotations")
      refuse("of __future__ only the annotations are supported", at);
    return { kind: "future", ...at };
  }

  private endsLine(): boolean {
    return this.atA("newline") || this.at(";");
  }

  /** `statement`, which has to be the last thing on its line or in front of a semicolon. */
  private simple<T>(statement: T): T {
    const { token } = this;
    if (this.accept(";")) {
      if (this.atA("newline")) this.take();
    } else if (token.kind === "newline") this.take();
    else refuse(`'${token.text}' is not supported here`, token);
    return statement;
  }

  private assignment(): Statement {
    const value = () => this.yielding(() => this.values());
    const target = value();
    const { position } = target;
    const annotation = this.accept(":") ? this.annotation() : undefined;
    const { token } = this;
    if (this.accept("=")) {
      const values = [value()];
      while (this.accept("=")) values.push(value());
      return {
        kind: "assign",
        target,
        annotation,
        value: values.pop()!,
        position,
        ...(values.length && { also: values }),
      };
    }
    if (annotation) return { kind: "declaration", target, annotation, position };
    if (token.kind !== "operator" || !AUGMENTED.test(token.text))
      return { kind: "expression", value: target, position };
    this.take();
    const operator = token.text.slice(0, -1) as ArithmeticOperator;
    return {
      kind: "augmented",
      target,
      operator,
      value: value(),
      position,
    };
  }

  /** The block behind a colon; `item` reads one of its statements. */
  private block<T>(item: () => T): readonly T[] {
    this.expect(":");
    const items: T[] = [];
    if (!this.atA("newline")) {
      // The statements on the line of the colon, which can go on behind a line break.
      do items.push(item());
      while (this.last.kind !== "newline");
      return items;
    }
    this.take();
    const start = this.take();
    if (start.kind !== "indent") refuse("expected an indented block", start);
    while (!this.atA("dedent")) items.push(item());
    this.take();
    return items;
  }

  private statements(): readonly Statement[] {
    return this.block(() => this.statement());
  }

  private loopBody(): readonly Statement[] {
    const body = this.statements();
    if (this.at("else")) refuse("'else' behind a loop is not supported", this.token);
    return body;
  }

  private conditional(at: Node): Statement {
    const condition = this.named();
    const then = this.statements();
    const { position } = this.token;
    const otherwise = this.accept("elif")
      ? [this.conditional({ position })]
      : this.accept("else")
        ? this.statements()
        : [];
    return { kind: "if", condition, then, otherwise, ...at };
  }

  /** `className`: the class whose method this is. */
  private definition(at: Node, className?: string): FunctionDefinition {
    const name = this.name();
    this.expect("(");
    if (className !== undefined && !this.atA("name"))
      refuse(`the method '${name}' needs a parameter for the instance`, at);
    let instance = className;
    const parameters = this.parameters(")", () => {
      const parameter = instance === undefined ? this.parameter(true) : this.instance(instance);
      instance = undefined;
      return parameter;
    });
    const returns = this.accept("->") ? this.annotation() : undefined;
    return {
      kind: "function",
      name,
      parameters,
      returns,
      body: this.statements(),
      ...at,
    };
  }

  /** A method's first parameter, which mostly has no annotation. */
  private instance(className: string): Parameter {
    const { position } = this.token;
    const name = this.name();
    const type: Annotation = { kind: "name", name: className, position };
    if (this.accept(":")) return { name, annotation: this.annotation(), standard: undefined, position };
    if (!this.at(",") && !this.at(")")) refuse(`the parameter '${name}' stands for the instance alone`, { position });
    return { name, annotation: { kind: "quoted", type, position }, standard: undefined, position };
  }

  private classDefinition(at: Node): ClassDefinition {
    const name = this.name();
    let metaclass: Expression | undefined;
    const bases = !this.accept("(")
      ? []
      : this.listUntil(")", () => {
          const base = this.expression();
          if (!this.accept("=")) return [base];
          if (base.kind !== "name" || base.name !== "metaclass")
            refuse("only the keyword 'metaclass' is supported here", base);
          metaclass = this.expression();
          return [];
        }).flat();
    const body = this.block(() => {
      const { position } = this.token;
      return this.accept("def") ? this.definition({ position }, name) : this.statement();
    });
    const fields = body.flatMap((statement): Declaration[] =>
      statement.kind === "declaration" && statement.target.kind === "name"
        ? [{ name: statement.target.name, annotation: statement.annotation, position: statement.position }]
        : [],
    );
    const methods = body.filter((statement): statement is FunctionDefinition => statement.kind === "function");
    return { kind: "class", name, bases, ...(metaclass && { metaclass }), fields, methods, body, ...at };
  }

  protected override annotation(): Annotation {
    const { position } = this.token;
    return this.either(
      () => {
        const type = this.typedAnnotation();
        if (![",", ")", "=", ":"].some((end) => this.at(end)) && !this.endsLine())
          refuse("this type is not supported", { position });
        return type;
      },
      (detail) => {
        this.expression();
        return { kind: "other", detail, position };
      },
    );
  }

  /** One that the typed translation takes. */
  private typedAnnotation(): Annotation {
    const { position } = this.token;
    const type = this.annotatedType();
    if (!this.accept("|")) return type;
    const other = this.annotatedType();
    if (this.at("|") || (type.kind === "none") === (other.kind === "none"))
      refuse("of the unions of types only 'X | None' is supported", { position });
    return { kind: "optional", type: type.kind === "none" ? other : type, position };
  }

  private annotatedType(): Annotation {
    const { token } = this;
    const { position } = token;
    if (token.kind === "str") {
      this.take();
      const inside = tokenize(token.value.trim()).map((part) => ({ ...part, position }));
      return { kind: "quoted", type: new StatementParser(inside).wholeAnnotation(), position };
    }
    if (this.accept("None")) return { kind: "none", position };
    const name = this.name();
    if (!this.accept("[")) return { kind: "name", name, position };
    const element = this.typedAnnotation();
    if (name !== "list" || !this.accept("]")) refuse(`the type '${name}[...]' is not supported`, { position });
    return { kind: "list", element, position };
  }

  private wholeAnnotation(): Annotation {
    return this.simple(this.annotation());
  }
}

const isDocstring = (statement: Statement | undefined): boolean =>
  statement?.kind === "expression" && statement.value.kind === "str";

export const parsePython = (source: string): readonly Statement[] => new StatementParser(tokenize(source)).program();
