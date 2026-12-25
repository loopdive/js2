// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The npm packages that the website offers as WebAssembly (#9462). Versions are those of the npm corpus
 * (`scripts/npm-corpus/package.json`).
 *
 * - `imports`: the import clause of the program; `from` where that is not the package's name.
 * - `functions`: what the module offers. `is` is the function as JavaScript; it takes and gives plain data, which
 *   crosses the boundary as JSON. `example` holds its arguments on the page. `host` is one more argument, an expression
 *   that the JavaScript beside the module evaluates for each call: the module itself has no clock and no randomness.
 * - `replacer`: for a result that JSON cannot hold.
 */
const RANDOM = "random: [...crypto.getRandomValues(new Uint8Array(16))]";

export const PACKAGES = [
  {
    name: "acorn",
    about: "Parses JavaScript into a syntax tree",
    imports: "{ parse }",
    // ESTree: a BigInt that the host cannot hold is null, its digits are in `bigint`.
    replacer: '(key, value) => (typeof value === "bigint" ? null : value)',
    functions: {
      parse: {
        is: "parse",
        parameters: ["source", "options"],
        example: ["const answer = (a, b) => a ?? b * 42;", { ecmaVersion: "latest" }],
      },
    },
  },
  {
    name: "uuid",
    about: "Creates and checks UUIDs",
    imports: "* as uuid",
    // The files for browsers: those for Node take their hashes from node:crypto.
    from: "./node_modules/uuid/dist/index.js",
    functions: {
      v4: { is: "uuid.v4", parameters: [], example: [], host: `{ ${RANDOM} }` },
      v7: { is: "uuid.v7", parameters: [], example: [], host: `{ msecs: Date.now(), ${RANDOM} }` },
      v5: {
        is: "uuid.v5",
        parameters: ["name", "namespace"],
        example: ["js2", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"],
      },
      validate: { is: "uuid.validate", parameters: ["text"], example: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"] },
      version: { is: "uuid.version", parameters: ["id"], example: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"] },
    },
  },
  {
    name: "js-yaml",
    about: "Reads and writes YAML",
    imports: "{ load, dump }",
    functions: {
      load: {
        is: "load",
        parameters: ["text"],
        example: ["name: js2\ntargets:\n  - browser\n  - server\nsettings:\n  optimize: true\n  level: 3\n"],
      },
      dump: { is: "dump", parameters: ["value"], example: [{ name: "js2", targets: ["browser", "server"] }] },
    },
  },
  {
    name: "markdown-it",
    about: "Turns Markdown into HTML",
    imports: "MarkdownIt",
    functions: {
      render: {
        is: "(text, options) => new MarkdownIt(options ?? {}).render(text)",
        parameters: ["text", "options"],
        example: ["# Hello\n\nThis is *Markdown*, rendered by **WebAssembly**.\n\n- one\n- two\n", { linkify: false }],
      },
    },
  },
  {
    name: "papaparse",
    about: "Reads and writes CSV",
    imports: "Papa",
    functions: {
      parse: {
        is: "(text, options) => Papa.parse(text, options)",
        parameters: ["text", "options"],
        example: ['name,age\n"Doe, Jo",42\nKim,37\n', { header: true, dynamicTyping: true, skipEmptyLines: true }],
      },
      unparse: {
        is: "(rows, options) => Papa.unparse(rows, options)",
        parameters: ["rows", "options"],
        example: [[{ name: "Doe, Jo", age: 42 }]],
      },
    },
  },
  {
    name: "json5",
    about: "Reads and writes JSON with comments and trailing commas",
    imports: "JSON5",
    functions: {
      parse: {
        is: "(text) => JSON5.parse(text)",
        parameters: ["text"],
        example: ["{\n  // comments are fine\n  unquoted: 'yes',\n  hex: 0xFF,\n  list: [1, 2,],\n}"],
      },
      stringify: {
        is: "(value, space) => JSON5.stringify(value, null, space)",
        parameters: ["value", "space"],
        example: [{ unquoted: "yes", "needs-quotes": 1 }, 2],
      },
    },
  },
  {
    name: "semver",
    about: "Compares version numbers as npm does",
    imports: "semver",
    functions: {
      satisfies: {
        is: "(version, range) => semver.satisfies(version, range)",
        parameters: ["version", "range"],
        example: ["1.2.3", "^1.0.0 || >=3"],
      },
      maxSatisfying: {
        is: "(versions, range) => semver.maxSatisfying(versions, range)",
        parameters: ["versions", "range"],
        example: [["1.2.3", "1.9.0", "2.0.0"], "^1.2"],
      },
      inc: {
        is: "(version, release, identifier) => semver.inc(version, release, identifier)",
        parameters: ["version", "release", "identifier"],
        example: ["1.2.3", "prerelease", "beta"],
      },
      sort: {
        is: "(versions) => semver.sort(versions)",
        parameters: ["versions"],
        example: [["2.0.0", "1.0.0", "1.0.0-rc.1"]],
      },
    },
  },
  {
    name: "decimal.js",
    about: "Calculates with decimal numbers of any precision",
    imports: "Decimal",
    functions: {
      add: {
        is: "(a, b) => new Decimal(a).plus(b).toString()",
        parameters: ["a", "b"],
        example: ["0.1", "0.2"],
      },
      multiply: {
        is: "(a, b) => new Decimal(a).times(b).toString()",
        parameters: ["a", "b"],
        example: ["123.456", "-2"],
      },
      divide: {
        is: "(a, b, digits) => new (Decimal.clone({ precision: digits ?? 20 }))(a).div(b).toString()",
        parameters: ["a", "b", "digits"],
        example: ["1", "7", 40],
      },
      squareRoot: {
        is: "(a, digits) => new (Decimal.clone({ precision: digits ?? 20 }))(a).sqrt().toString()",
        parameters: ["a", "digits"],
        example: ["2", 60],
      },
    },
  },
  {
    name: "tinycolor2",
    about: "Reads, converts and changes colors",
    imports: "tinycolor",
    functions: {
      toHexString: {
        is: "(color) => tinycolor(color).toHexString()",
        parameters: ["color"],
        example: ["rebeccapurple"],
      },
      toHsl: { is: "(color) => tinycolor(color).toHsl()", parameters: ["color"], example: ["#0f8"] },
      lighten: {
        is: "(color, percent) => tinycolor(color).lighten(percent).toString()",
        parameters: ["color", "percent"],
        example: ["#663399", 20],
      },
    },
  },
];
