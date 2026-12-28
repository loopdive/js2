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

/** The classes of `typing` and `collections.abc` for what a generator returns. */
export const ITERATORS: ReadonlySet<string> = new Set(["Iterator", "Iterable", "Generator"]);

class StatementParser extends ExpressionParser {
  private inLoop = false;

  /** What a statement that starts with this keyword goes on with. The other statements start with an expression. */
  private readonly keywords: Readonly<Record<string, (at: Node) => Statement>> = {
    def: (at) => this.definition(at),
    class: (at) => this.classDefinition(at),
    if: (at) => this.conditional(at),
    while: (at) => ({
      kind: "while",
      condition: this.named(),
      body: this.statements(true),
      otherwise: this.otherwise(),
      ...at,
    }),
    for: (at) => {
      const target = this.targets();
      this.expect("in");
      return {
        kind: "for",
        target,
        iterable: this.values(),
        body: this.statements(true),
        otherwise: this.otherwise(),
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
      const cause = error && this.accept("from") ? this.expression() : undefined;
      return this.simple({ kind: "raise", error, ...(cause && { cause }), ...at });
    },
    try: (at) => this.guarded(at),
    global: (at) => this.outerNames("global", at),
    nonlocal: (at) => this.outerNames("nonlocal", at),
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
    while (!this.atA("end")) this.appendStatement(statements);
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
    if (!this.inLoop && token.text === "break") refuse("'break' outside loop", token);
    if (!this.inLoop && token.text === "continue") refuse("'continue' not properly in loop", token);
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

  /** Each clause of an import loads a module and binds its name before the next clause runs. */
  private appendStatement(items: Statement[], className?: string): void {
    let { position } = this.token;
    if (this.accept("import")) {
      for (;;) {
        const module = this.dottedName();
        const first = module.split(".")[0]!;
        const root = this.mangle(first);
        const binding = this.accept("as")
          ? { local: this.name() }
          : root === first
            ? {}
            : { local: root, bindRoot: true };
        items.push({ kind: "import", module, ...binding, position });
        if (!this.accept(",")) break;
        position = this.token.position;
      }
      this.simple(undefined);
    } else if (className && this.accept("def")) items.push(this.definition({ position }, className));
    else items.push(this.statement());
  }

  private dottedName(): string {
    const names = [this.identifier()];
    while (this.accept(".")) names.push(this.identifier());
    return this.mangle(names.join("."));
  }

  private importedNames(at: Node): Statement {
    let dots = "";
    while (this.at(".") || this.at("...")) dots += this.take().text;
    const module = dots && this.at("import") ? dots : dots + this.dottedName();
    this.expect("import");
    if (this.accept("*")) return { kind: "from", module, names: [{ name: "*", local: "*", ...at }], ...at };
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
    const target = this.values();
    const { position } = target;
    const annotation = this.accept(":") ? this.annotation() : undefined;
    const { token } = this;
    if (this.accept("=")) {
      const values = [this.values()];
      while (this.accept("=")) values.push(this.values());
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
    if (token.kind !== "operator" || !AUGMENTED.test(token.text)) return evaluated(target);
    this.take();
    const operator = token.text.slice(0, -1) as ArithmeticOperator;
    return {
      kind: "augmented",
      target,
      operator,
      value: this.values(),
      position,
    };
  }

  /**
   * A suite after a colon. Direct definitions in the class `className` are methods. The else suite of a loop inherits
   * the enclosing context, as do the arms of an if.
   */
  private statements(inLoop = this.inLoop, className?: string): readonly Statement[] {
    this.expect(":");
    const outer = this.inLoop;
    this.inLoop = inLoop;
    const items: Statement[] = [];
    if (!this.atA("newline")) {
      // The statements on the line of the colon, which can go on behind a line break.
      do this.appendStatement(items, className);
      while (this.last.kind !== "newline");
    } else {
      this.take();
      const start = this.take();
      if (start.kind !== "indent") refuse("expected an indented block", start);
      while (!this.atA("dedent")) this.appendStatement(items, className);
      this.take();
    }
    this.inLoop = outer;
    return items;
  }

  private otherwise(): readonly Statement[] {
    return this.accept("else") ? this.statements() : [];
  }

  private conditional(at: Node): Statement {
    const condition = this.named();
    const then = this.statements();
    const { position } = this.token;
    const otherwise = this.accept("elif") ? [this.conditional({ position })] : this.otherwise();
    return { kind: "if", condition, then, otherwise, ...at };
  }

  private guarded(at: Node): Statement {
    const body = this.statements();
    const handlers: Handler[] = [];
    for (let { position } = this.token; this.accept("except"); { position } = this.token) {
      if (this.at("*")) refuse("'except*' is not supported", { position });
      const type = this.at(":") ? undefined : this.expression();
      handlers.push({ type, name: this.accept("as") ? this.name() : undefined, body: this.statements(), position });
    }
    const unnamed = handlers.find(({ type }, index) => !type && index + 1 < handlers.length);
    if (unnamed) refuse("default 'except:' must be last", unnamed);
    const otherwise = handlers.length ? this.otherwise() : [];
    const last = this.accept("finally") ? this.statements() : [];
    if (!handlers.length && !last.length) refuse("expected 'except' or 'finally' block", this.token);
    return { kind: "try", body, handlers, otherwise, last, ...at };
  }

  /** A private definition keeps its own __name__ even when its binding changes. */
  private definitionName() {
    const declaredName = this.identifier();
    const name = this.mangle(declaredName);
    return { name, ...(name !== declaredName && { declaredName }) };
  }

  /** `className`: the class whose method this is. */
  private definition(at: Node, className?: string): FunctionDefinition {
    const binding = this.definitionName();
    this.expect("(");
    if (className !== undefined && !this.atA("name"))
      refuse(`the method '${binding.name}' needs a parameter for the instance`, at);
    let instance = className;
    const parameters = this.parameters(")", () => {
      const parameter = instance === undefined ? this.parameter(true) : this.instance(instance);
      instance = undefined;
      return parameter;
    });
    const returns = this.accept("->") ? this.annotation() : undefined;
    const outside = this.yields;
    this.yields = 0;
    const body = this.statements(false);
    const isGenerator = this.yields > 0;
    this.yields = outside;
    return {
      kind: "function",
      ...binding,
      parameters,
      returns,
      body,
      ...(isGenerator && { isGenerator }),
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
    const binding = this.definitionName();
    const classKeywords: { name: string; value: Expression }[] = [];
    const bases = !this.accept("(")
      ? []
      : this.listUntil(")", () => {
          const first = this.token;
          const base = this.expression();
          if (!this.accept("=")) {
            if (classKeywords.length) refuse("a positional argument follows a keyword argument", base);
            return [base];
          }
          if (base.kind !== "name" || first.kind !== "name") return refuse("a class keyword needs a name", base);
          if (classKeywords.some(({ name }) => first.text === name))
            refuse(`keyword argument repeated: ${first.text}`, base);
          classKeywords.push({ name: first.text, value: this.expression() });
          return [];
        }).flat();
    // Bases and decorators belong to the outer scope. Nested functions in the suite inherit its class.
    const outer = this.privateClass;
    this.privateClass = binding.declaredName ?? binding.name;
    const body = this.statements(false, binding.name);
    this.privateClass = outer;
    const fields = body.flatMap((statement): Declaration[] =>
      statement.kind === "declaration" && statement.target.kind === "name"
        ? [{ name: statement.target.name, annotation: statement.annotation, position: statement.position }]
        : [],
    );
    const methods = body.filter((statement): statement is FunctionDefinition => statement.kind === "function");
    return {
      kind: "class",
      ...binding,
      bases,
      ...(classKeywords.length && { classKeywords }),
      fields,
      methods,
      body,
      ...at,
    };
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
    const all = [this.annotatedType()];
    while (this.accept("|")) all.push(this.annotatedType());
    if (all.length === 1) return all[0]!;
    const types = all.filter(({ kind }) => kind !== "none");
    if (!types.length) refuse("None is no type of a value", { position });
    const type: Annotation = types.length === 1 ? types[0]! : { kind: "union", types, position };
    return types.length === all.length ? type : { kind: "optional", type, position };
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
    if (name === "tuple")
      return { kind: "tuple", elements: this.listUntil("]", () => this.typedAnnotation()), position };
    const element = this.typedAnnotation();
    if (name === "dict") {
      this.expect(",");
      const value = this.typedAnnotation();
      this.expect("]");
      return { kind: "dict", key: element, value, position };
    }
    if (ITERATORS.has(name)) {
      if (name === "Generator")
        for (const _ of ["sent", "returned"]) {
          this.expect(",");
          this.expect("None");
        }
      this.expect("]");
      return { kind: "iterator", name, element, position };
    }
    if ((name !== "list" && name !== "set" && name !== "frozenset") || !this.accept("]"))
      return refuse(`the type '${name}[...]' is not supported`, { position });
    return name === "list" ? { kind: "list", element, position } : { kind: "set", name, element, position };
  }

  private wholeAnnotation(): Annotation {
    return this.simple(this.annotation());
  }
}

/** `value` as a statement. */
function evaluated(value: Expression): Statement {
  const { position } = value;
  if (value.kind !== "yield" || !value.isFrom || !value.value) return { kind: "expression", value, position };
  // Nothing can be sent to a generator, so this gives one value after the other.
  const each: Expression = { kind: "name", name: `$each ${position.line}:${position.column}`, position };
  const given: Expression = { kind: "yield", value: each, isFrom: false, position };
  return {
    kind: "for",
    target: each,
    iterable: value.value,
    otherwise: [],
    body: [{ kind: "expression", value: given, position }],
    position,
  };
}

const isDocstring = (statement: Statement | undefined): boolean =>
  statement?.kind === "expression" && statement.value.kind === "str";

export const parsePython = (source: string): readonly Statement[] => new StatementParser(tokenize(source)).program();
