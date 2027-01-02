// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10244, #11072) Public APIs of the popular packages at the work they are installed for, not upstream tests.
import { coloredLog, css, html, javascript, paths } from "../workloads/texts.mjs";
import { variants, workload } from "../workloads/workload.mjs";

/** Each sample is a list, one entry per line. */
const lists = (...samples) => samples.map((entries) => entries.join("\n"));
/** Its `Function` texts are observed in a Node process of their own. */
const profiled = { observeFunctions: true };
/** Package entries and performance drivers share the same instance-local Node modules. */
export const PRIVATE_NODE = Object.freeze({ privateFs: true, platform: "node" });
/** (#10743) The driver first puts these two programs, which Node finds on the machine, into its own filesystem. */
const BESIDE_SHELL = { ...PRIVATE_NODE, guestExecutables: ["/bin/sh", "/bin/ls"] };
const globs = (first) => [first, "**/*.test.*", "dist/**", "src/{util,lib}/*.ts", "!**/node_modules/**"];

export const popularSpecs = {
  semver: workload(
    "maxSatisfying, rsort and inc over 20 versions",
    ["^1.2.0 || >=3.1.0 <4", "~2.3.1", ">1.0.0-beta.2 <=2.9"],
    (semver) => {
      const versions = [];
      for (let i = 0; i < 20; i++) versions.push(`${1 + (i % 4)}.${(i * 7) % 10}.${i}${i % 5 ? "" : "-beta." + i}`);
      return (range) => {
        const best = semver.maxSatisfying(versions, range);
        const sorted = semver.rsort(versions.slice());
        return semver.minor(best) * 100 + semver.major(sorted[3]) + semver.inc(best, "minor").length;
      };
    },
  ),
  minimatch: workload(
    "40 paths against 5 globs",
    variants((n) => globs(`src/**/*-${n}*.js`).join("\n")),
    ({ Minimatch }) => {
      const files = [];
      for (let i = 0; i < 40; i++)
        files.push(`${["src/util", "test", "dist/a/b"][i % 3]}/f-${i}${i % 5 ? "" : ".test"}.js`);
      return (text) => {
        let hits = 0;
        for (const glob of text.split("\n")) {
          const matcher = new Minimatch(glob, { dot: true });
          for (const file of files) if (matcher.match(file)) hits++;
        }
        return hits;
      };
    },
    { names: ["Minimatch"] },
  ),
  debug: workload(
    "enable(names), then 10 loggers with 3 messages each",
    ["app:*", "app:http,app:db*", "*,-app:db"],
    (debug) => (names) => {
      let written = 0;
      debug.enable(names);
      for (let i = 0; i < 10; i++) {
        const log = debug(["app:http", "app:db", "app:db:pool", "other"][i % 4]);
        log.log = () => written++;
        log("%s %s took %d ms", "GET", "/users/" + i, i);
        log("no arguments");
        log(new Error("lost"));
      }
      debug.disable();
      return written;
    },
  ),
  "ansi-styles": workload(
    "20 hex colors to both kinds of terminal color",
    variants((n) =>
      Array.from({ length: 20 }, (_, i) => `#${(i * 811_003 + n * 77 + 0x10000).toString(16)}`).join("\n"),
    ),
    (styles) => (text) => {
      let length = 0;
      for (const hex of text.split("\n")) {
        const code = styles.hexToAnsi256(hex);
        length += (styles.color.ansi256(code) + hex + styles.color.close).length + styles.ansi256ToAnsi(code);
        length += styles.bgColor.ansi16m(...styles.hexToRgb(hex)).length;
      }
      return length;
    },
  ),
  "brace-expansion": workload(
    "expand(a pattern for 60 files)",
    ["{src,test}/{a,b,c}{1..5}.{js,ts}", "{lib,bin}/x{01..10}/{in,out,tmp}.json", "{a..e}/{m,n}-{1..6}.css"],
    ({ expand }) =>
      (pattern) =>
        expand(pattern).join("").length,
    { names: ["expand"] },
  ),
  "lru-cache": workload(
    "300 reads of 55 keys through a cache of 50",
    ["user", "order", "image"],
    ({ LRUCache }) =>
      (kind) => {
        const cache = new LRUCache({ max: 50 });
        let misses = 0;
        for (let i = 0; i < 300; i++) {
          const key = kind + ((i * i * i + 7 * i) % 83);
          if (cache.get(key) === undefined) {
            misses++;
            cache.set(key, i);
          }
        }
        return misses * 1000 + cache.size;
      },
    { names: ["LRUCache"] },
  ),
  ms: workload(
    "parse and format 12 durations",
    lists(
      ["2 days", "1d", "10h", "2.5 hrs", "2h", "1m", "5s", "1y", "100", "-3 days", "90 msecs", ".5m"],
      ["3 days", "2d", "12h", "1.5 hrs", "3h", "4m", "9s", "2y", "250", "-1 hour", "15 msecs", ".25h"],
      ["7 days", "3w", "36h", "0.5 hrs", "9h", "59m", "1s", "1 year", "1", "-10 min", "1 msec", "1.75d"],
    ),
    (ms) => (text) => {
      let sum = 0;
      for (const duration of text.split("\n")) {
        const time = ms(duration);
        sum += time / 1000 + ms(time).length + ms(time, { long: true }).length;
      }
      return sum;
    },
  ),
  commander: workload(
    "declare a command with 6 options, parse its arguments, write the help",
    [
      "build src -o dist --watch --level 3",
      "build lib --out=out -l 5 --no-color -t es5 node",
      "build . -wo tmp -t a b c",
    ],
    ({ Command }) =>
      (line) => {
        let found = 0;
        const program = new Command("tool").description("A tool").version("1.2.3");
        const build = program
          .command("build <folder>")
          .description("Build a folder")
          .option("-o, --out <folder>", "where the result goes", "dist")
          .option("-w, --watch", "build again after a change")
          .option("-l, --level <number>", "how much to optimize", Number, 2)
          .option("-t, --target <names...>", "what to build for")
          .option("--no-color", "plain text")
          .option("--config <file>", "settings", "tool.json")
          .action((folder, options) => {
            found = folder.length + JSON.stringify(options).length;
          });
        program.parse(line.split(" "), { from: "user" });
        return found * 10_000 + build.helpInformation().length;
      },
    { names: ["Command"] },
  ),
  picomatch: workload(
    "40 paths against 5 globs",
    variants((n) => globs(`src/**/*-${n}*.js`).join("\n")),
    (picomatch) => {
      const files = [];
      for (let i = 0; i < 40; i++)
        files.push(`${["src/util", "test", "dist/a/b"][i % 3]}/f-${i}${i % 5 ? "" : ".test"}.js`);
      return (text) => {
        let hits = 0;
        for (const glob of text.split("\n")) {
          const matches = picomatch(glob, { dot: true });
          for (const file of files) if (matches(file)) hits++;
        }
        return hits;
      };
    },
  ),
  "string-width": workload("12 colored log lines", variants(coloredLog), (stringWidth) => (log) => {
    let widest = 0;
    for (const line of log.split("\n")) widest += stringWidth(line);
    return widest;
  }),
  "strip-ansi": workload(
    "a colored log of 12 lines",
    variants(coloredLog),
    (stripAnsi) => (log) => stripAnsi(log).length,
  ),
  "ansi-regex": workload(
    "every escape sequence of a colored log",
    variants(coloredLog),
    (ansiRegex) => (log) => log.match(ansiRegex()).length,
  ),
  tslib: workload(
    "__extends, __assign, __rest, __spreadArray and __values, as compiled TypeScript calls them",
    ["x", "xx", "xxx"],
    (tslib) => (name) => {
      function Shape(size) {
        this.size = size;
      }
      Shape.prototype.area = function () {
        return this.size * this.size;
      };
      const Square = (function (parent) {
        tslib.__extends(Square, parent);
        function Square(size) {
          const made = parent.call(this, size) || this;
          made.name = name;
          return made;
        }
        return Square;
      })(Shape);
      let sum = 0;
      let all = [];
      for (let i = 0; i < 20; i++) {
        const square = new Square(i);
        const { name: text, ...given } = { name, a: i };
        const rest = tslib.__rest(tslib.__assign(tslib.__assign({ b: 2 }, square), given), ["size"]);
        all = tslib.__spreadArray(
          tslib.__spreadArray([], all, true),
          [square.area(), rest.a + rest.name.length],
          false,
        );
        sum += text.length;
      }
      for (const values = tslib.__values(all), step = { now: values.next() }; !step.now.done; step.now = values.next())
        sum += step.now.value;
      return sum;
    },
    { names: "*" },
  ),
  "supports-color": Object.freeze({
    ...workload(
      "createSupportsColor(stream), once per program",
      ["1", "0", "true"],
      ({ createSupportsColor }) =>
        (s) =>
          createSupportsColor({ isTTY: s === "1" }, { sniffFlags: false }).level || 0,
      { names: ["createSupportsColor"] },
    ),
    // GitHub Actions on a Unix terminal. Clear earlier overrides (including Azure Pipelines).
    environment: Object.freeze({
      CI: "true",
      GITHUB_ACTIONS: "true",
      TERM: "xterm",
      FORCE_COLOR: null,
      TF_BUILD: null,
    }),
  }),
  chalk: workload(
    "10 log lines with nested styles",
    ["build", "test", "deploy"],
    ({ Chalk }) => {
      const chalk = new Chalk({ level: 3 });
      return (task) => {
        let length = 0;
        for (let i = 0; i < 10; i++) {
          const name = chalk.hex("#ff8800")(task + i);
          length +=
            `${chalk.green.bold("done")} ${chalk.red(`${name} took ${chalk.underline(i)} s`)} ${chalk.bgBlue.white(i)}`
              .length;
        }
        return length;
      };
    },
    { names: ["Chalk"] },
  ),
  "balanced-match": workload(
    "every outer block of a style sheet",
    variants(css),
    ({ balanced }) =>
      (text) => {
        let length = 0;
        for (let found = balanced("{", "}", text); found; found = balanced("{", "}", found.post))
          length += found.body.length;
        return length;
      },
    { names: ["balanced"] },
  ),
  "emoji-regex": workload(
    "every emoji of a chat of 20 lines",
    variants((n) =>
      Array.from(
        { length: 20 },
        (_, i) => `user ${i}: well done ${["🎉", "👩‍💻", "🇩🇪 and 🇫🇷", "👍🏽", "none"][(i + n) % 5]} see you at ${i}:00`,
      ).join("\n"),
    ),
    (emojiRegex) => (chat) => chat.match(emojiRegex()).join("").length,
  ),
  "wrap-ansi": workload(
    "a colored log to 40 columns",
    variants(coloredLog),
    (wrapAnsi) => (log) => wrapAnsi(log, 40, { hard: true }).length,
  ),
  ajv: workload(
    "30 records against a compiled schema",
    ["ada", "x", "grace hopper"],
    (Ajv) => {
      const validate = new Ajv({ allErrors: true }).compile({
        type: "object",
        required: ["id", "name", "tags"],
        additionalProperties: false,
        properties: {
          id: { type: "integer", minimum: 1 },
          name: { type: "string", minLength: 2, maxLength: 40 },
          role: { enum: ["admin", "editor", "reader"] },
          zip: { type: "string", pattern: "^[0-9]{5}$" },
          tags: { type: "array", items: { type: "string" }, maxItems: 3 },
        },
      });
      return (name) => {
        let problems = 0;
        for (let i = 0; i < 30; i++) {
          const record = {
            id: i,
            name,
            role: i % 4 ? "reader" : "owner",
            zip: i % 5 ? String(10_000 + i) : "none",
            tags: ["a", "b", i % 6 ? "c" : i],
          };
          if (!validate(record)) problems += validate.errors.length;
        }
        return problems;
      };
    },
    profiled,
  ),
  "eslint-visitor-keys": workload(
    "the children of every kind of node, with added kinds",
    ["Extra", "Custom", "Another"],
    ({ KEYS, getKeys, unionWith }) => {
      const kinds = Object.keys(KEYS);
      return (kind) => {
        const all = unionWith({ [kind]: ["left", "right"], Program: ["comments"] });
        let length = getKeys({ type: kind, parent: null, left: 1, right: 2 }).length;
        for (const name of kinds) for (const key of all[name]) length += key.length;
        return length;
      };
    },
    { names: ["KEYS", "getKeys", "unionWith"] },
  ),
  entities: workload(
    "decode and encode a page of HTML",
    variants(html),
    ({ decodeHTML, encodeHTML, escapeUTF8 }) =>
      (text) =>
        decodeHTML(text).length + encodeHTML(text).length + escapeUTF8(text).length,
    { names: ["decodeHTML", "encodeHTML", "escapeUTF8"] },
  ),
  glob: workload(
    "globSync over 60 files in memory",
    ["**/*.js", "src/**/{a,b}*.ts", "*/lib/**"],
    ({ globSync }) => {
      // The files come from the program, so that both engines list the same ones and the disk is not measured.
      const tree = {};
      for (const top of ["src", "test", "docs"])
        for (const folder of ["lib", "util"])
          for (let i = 0; i < 10; i++) {
            const files = ((tree[top] ??= {})[folder] ??= {});
            files[`${"abcde"[i % 5]}${i}.${i % 2 ? "js" : "ts"}`] = null;
          }
      const at = (path) => {
        let node = tree;
        for (const part of path.split("/")) if (part !== "" && node) node = node[part];
        return node;
      };
      const entry = (name, node) => ({
        name,
        isFile: () => node === null,
        isDirectory: () => node !== null,
        isSymbolicLink: () => false,
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      });
      const fs = {
        readdirSync: (path) => Object.entries(at(path)).map(([name, node]) => entry(name, node)),
        lstatSync: (path) => entry(path, at(path)),
        readlinkSync: (path) => path,
        realpathSync: (path) => path,
      };
      return (pattern) =>
        globSync(pattern, { cwd: "/", fs, platform: "linux", ignore: "docs/**" }).sort().join().length;
    },
    { names: ["globSync"], ...PRIVATE_NODE },
  ),
  "escape-string-regexp": workload("40 paths", variants(paths), (escape) => (text) => {
    let length = 0;
    for (const path of text.split("\n")) length += escape(path).length;
    return length;
  }),
  "json-schema-traverse": workload("a schema of 60 parts", ["user", "order", "product"], (traverse) => {
    const person = {
      type: "object",
      properties: { name: { type: "string" }, born: { type: "string", format: "date" } },
    };
    const item = { anyOf: [person, { type: "array", items: person, minItems: 1 }, { not: { type: "null" } }] };
    return (name) => {
      const properties = { [name]: item, backup: { allOf: [item, { $ref: "#/definitions/a" }] } };
      const schema = {
        definitions: { a: item, b: person },
        properties,
        patternProperties: { "^x-": item },
        if: person,
        then: item,
      };
      let length = 0;
      traverse(schema, { allKeys: true, cb: (part, pointer) => (length += pointer.length + (part.type ? 1 : 0)) });
      return length;
    };
  }),
  "readable-stream": workload(
    "20 writes through an upper-case Transform, read again",
    ["a", "bytes", "sample"],
    ({ Transform }) =>
      (word) => {
        const upper = new Transform({
          transform(chunk, encoding, done) {
            done(null, chunk.toString().toUpperCase());
          },
        });
        let length = 0;
        for (let i = 0; i < 20; i++) {
          upper.write(word + i);
          for (let chunk = upper.read(); chunk !== null; chunk = upper.read()) length += chunk.length;
        }
        return length;
      },
    { names: ["Transform"], ...PRIVATE_NODE },
  ),
  // The published entry initializes read-wasm.js, which requires fs even for SourceNode (#10279).
  "source-map": workload(
    "the code and the source map of 40 generated lines",
    ["x", "total", "index"],
    ({ SourceNode }) =>
      (name) => {
        const file = new SourceNode(null, null, null, []);
        for (let i = 0; i < 40; i++) {
          const call = new SourceNode(i + 1, 4, "a.js", ["call(", name + i, ")"], name);
          file.add(new SourceNode(i + 1, 0, "a.js", ["const c" + i + " = ", call, ";\n"]));
        }
        const { code, map } = file.toStringWithSourceMap({ file: "out.js" });
        return code.length * 1000 + map.toString().length;
      },
    { names: ["SourceNode"], ...PRIVATE_NODE },
  ),
  which: workload(
    "find a command on a path of 4 folders (Node asks the disk, js2 files in memory)",
    ["sh", "js2-nonexistent-xyz", "ls"],
    (which) => (command) =>
      Number(Boolean(which.sync(command, { nothrow: true, path: "/opt/none:/usr/none:/none:/bin" }))),
    BESIDE_SHELL,
  ),
  "react-is": workload("the kind of 15 elements", ["div", "main", "span"], (is) => {
    const sign = (name) => Symbol.for("react." + name);
    const memo = { $$typeof: sign("memo"), type: () => null };
    const ref = { $$typeof: sign("forward_ref"), render: () => null };
    const types = [sign("fragment"), memo, ref, sign("suspense"), { $$typeof: sign("context") }, () => null];
    return (tag) => {
      const all = [tag, ...types, null, undefined, 3];
      let sum = 0;
      for (const type of all) {
        const element = { $$typeof: sign("transitional.element"), type, key: null, props: {} };
        sum = (sum * 2 + is.isFragment(element) + is.isMemo(element) * 3 + is.isForwardRef(element) * 5) % 65_521;
        sum +=
          is.isSuspense(element) + is.isValidElementType(type) + is.isContextProvider(element) + is.isElement(type);
      }
      return sum;
    };
  }),
  postcss: workload(
    "parse a style sheet, change its colors, write it",
    variants(css),
    (postcss) => (text) => {
      const root = postcss.parse(text);
      root.walkDecls("color", (declaration) => {
        declaration.value = "var(--main, " + declaration.value + ")";
      });
      root.walkAtRules("media", (rule) => rule.append({ prop: "color", value: "red" }));
      return root.toString().length;
    },
    PRIVATE_NODE,
  ),
  zod: workload(
    "20 records against a schema",
    ["ada", "x", "grace hopper"],
    ({ z }) => {
      const schema = z.array(
        z.object({
          id: z.number().int().positive(),
          name: z.string().min(2).max(40),
          role: z.enum(["admin", "editor", "reader"]).default("reader"),
          address: z.object({ city: z.string(), zip: z.string().regex(/^\d{5}$/) }).optional(),
          contact: z.discriminatedUnion("type", [
            z.object({ type: z.literal("phone"), number: z.string() }),
            z.object({ type: z.literal("none") }),
          ]),
          tags: z.array(z.string().trim().toLowerCase()).max(3),
        }),
      );
      return (name) => {
        const records = [];
        for (let i = 0; i < 20; i++)
          records.push({
            id: i + 1,
            name,
            role: i % 3 ? "admin" : undefined,
            address: i % 2 ? { city: "Oslo", zip: String(10_000 + i) } : undefined,
            contact: i % 3 ? { type: "phone", number: String(i) } : { type: "none" },
            tags: [" A", "b", "c", "d"].slice(i % 4),
          });
        const good = schema.safeParse(records.slice(1, 4));
        const { success, error } = schema.safeParse(records);
        return (good.success ? good.data[0].tags.join("").length : 100) * 1000 + (success ? 0 : error.issues.length);
      };
    },
    { names: ["z"] },
  ),
  "safe-buffer": workload(
    "encode, join, cut and write a text in three encodings",
    variants(coloredLog),
    ({ Buffer }) =>
      (text) => {
        const bytes = Buffer.from(text, "utf8");
        const all = Buffer.concat([Buffer.alloc(16, 1), bytes, Buffer.from("00ff10", "hex")]);
        return (
          all.toString("base64").length + all.slice(16, 200).toString("hex").length + bytes.toString("utf8").length
        );
      },
    { names: ["Buffer"] },
  ),
  esbuild: workload(
    "transformSync(60 lines)",
    variants(javascript),
    ({ transformSync }) =>
      (source) =>
        transformSync(source, { minify: true }).code.length,
    { names: ["transformSync"], unsupported: "Starts its own native program, which a compiled module can't do" },
  ),
  ignore: workload("40 paths against 6 rules", variants(paths), (ignore) => (text) => {
    const rules = ignore().add(["node_modules", "dist/", "*.log", "!keep.log", "src/**/*.test.js", "/.github"]);
    return rules.filter(text.split("\n")).join("").length;
  }),
  "color-name": workload(
    "the hex codes of 12 names",
    lists(
      ["blue", "orange", "gray", "tomato", "teal", "gold", "navy", "plum", "peru", "snow", "tan", "lime"],
      ["red", "pink", "aqua", "beige", "coral", "indigo", "khaki", "linen", "olive", "orchid", "salmon", "wheat"],
      ["black", "white", "azure", "brown", "cyan", "crimson", "green", "ivory", "maroon", "purple", "silver", "yellow"],
    ),
    (colors) => (text) => {
      let sum = 0;
      for (const name of text.split("\n")) {
        const [red, green, blue] = colors[name];
        sum += Number.parseInt(((red << 16) | (green << 8) | blue).toString(16), 16);
      }
      return sum;
    },
  ),
  "p-limit": workload(
    "run 20 tasks, a few at a time",
    ["1", "3", "8"],
    (pLimit) => async (concurrency) => {
      const limit = pLimit(Number(concurrency));
      let most = 0;
      const task = async (i) => {
        most = Math.max(most, limit.activeCount);
        await null;
        return i;
      };
      const tasks = [];
      for (let i = 0; i < 20; i++) tasks.push(limit(task, i));
      const results = await Promise.all(tasks);
      return results.reduce((sum, i) => sum + i, most * 1000);
    },
    { isAsync: true },
  ),
  "mime-db": workload(
    "a table from file extensions to types, out of the whole database",
    ["text/", "image/", "application/"],
    (db) => (prefix) => {
      const types = new Map();
      for (const type of Object.keys(db)) {
        const { extensions, source } = db[type];
        if (extensions)
          for (const extension of extensions)
            if (source !== "apache" || !types.has(extension)) types.set(extension, type);
      }
      let found = 0;
      for (const type of types.values()) if (type.startsWith(prefix)) found++;
      return found * 10_000 + types.size;
    },
  ),
  "iconv-lite": workload(
    "a text to windows-1252, UTF-16 and Shift_JIS and back",
    variants((n) => `Café Nr. ${n}: größer, naïve, 20 €. `.repeat(12) + "日本語テキスト".repeat(6)),
    (iconv) => (text) => {
      let length = 0;
      for (const encoding of ["win1252", "utf16", "shift_jis"]) {
        const bytes = iconv.encode(text, encoding);
        length += bytes.length + iconv.decode(bytes, encoding).length;
      }
      return length;
    },
  ),
  "color-convert": workload(
    "12 colors from hex to HSL, LAB, CMYK and a name",
    variants((n) =>
      Array.from({ length: 12 }, (_, i) => (i * 1_358_931 + n * 7_001 + 0x10000).toString(16).padStart(6, "0")).join(
        "\n",
      ),
    ),
    (convert) => (text) => {
      let sum = 0;
      for (const hex of text.split("\n")) {
        const rgb = convert.hex.rgb(hex);
        const [hue, , light] = convert.rgb.hsl(rgb);
        sum += hue + light + convert.hex.lab(hex)[0] + convert.rgb.cmyk(rgb)[3] + convert.rgb.keyword(rgb).length;
        sum += convert.hsl.hex(convert.rgb.hsl(rgb)).length;
      }
      return sum;
    },
  ),
  "glob-parent": workload(
    "12 globs",
    variants((n) =>
      Array.from(
        { length: 12 },
        (_, i) => ["src/*", `public/js${n}/**/*.js`, "a/{b,c}/d", "x/y\\*/z?", "./[ab]/c", "plain/file.js"][i % 6],
      ).join("\n"),
    ),
    (globParent) => (text) => {
      let length = 0;
      for (const glob of text.split("\n")) length += globParent(glob).length;
      return length;
    },
  ),
  "mime-types": workload("the content type of 40 files", variants(paths), (mime) => (text) => {
    let length = 0;
    for (const path of text.split("\n")) {
      const type = mime.lookup(path);
      if (type) length += mime.contentType(type).length + mime.extension(type).length;
    }
    return length;
  }),
  ws: workload(
    "write and read 20 text messages as frames",
    ["hello", '{"type":"ping"}', "größer"],
    ({ Receiver, Sender }) => {
      const options = { fin: true, rsv1: false, opcode: 1, mask: false, readOnly: false };
      return (word) => {
        let length = 0;
        const receiver = new Receiver();
        receiver.on("message", (data) => {
          length += data.toString().length;
        });
        for (let i = 0; i < 20; i++)
          for (const part of Sender.frame(Buffer.from((word + i).repeat(1 + (i % 4) * 20)), options))
            receiver.write(part);
        return length;
      };
    },
    { names: ["Receiver", "Sender"], ...PRIVATE_NODE },
  ),
  "magic-string": workload(
    "20 edits of a source text, its code and its source map",
    variants(javascript),
    (MagicString) => (source) => {
      const edited = new MagicString(source);
      for (let at = source.indexOf("const "); at >= 0; at = source.indexOf("const ", at + 6))
        edited.overwrite(at, at + 5, "var");
      for (let at = source.indexOf("sum"); at >= 0; at = source.indexOf("sum", at + 3))
        edited.appendLeft(at, "/* s */");
      edited.prepend("// edited\n").append("\nexport {};\n");
      return edited.toString().length * 1000 + edited.generateMap({ hires: true }).mappings.length;
    },
  ),
  isexe: workload(
    "whether a file can be executed (Node asks the disk, js2 files in memory)",
    ["/bin/sh", "/js2-missing-executable", "/bin/ls"],
    (isexe) => (path) => Number(isexe.sync(path, { ignoreErrors: true })),
    { ...BESIDE_SHELL, names: "*" },
  ),
  "path-key": workload("an environment of 30 names", ["PATH", "Path", "path"], (pathKey) => {
    const names = Array.from({ length: 29 }, (_, i) => "NAME_" + i);
    return (key) => {
      const env = { [key]: "bin" };
      for (const name of names) env[name] = name;
      return pathKey({ platform: "win32", env }).charCodeAt(1) + pathKey({ platform: "linux", env }).length;
    };
  }),
  nanoid: workload(
    "10 ids of 21 letters from given bytes",
    ["0123456789abcdef", "abcdefghijklmnopqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"],
    ({ customRandom }) =>
      (alphabet) => {
        let state = alphabet.length;
        const id = customRandom(alphabet, 21, (count) => {
          const bytes = new Uint8Array(count);
          for (let i = 0; i < count; i++) bytes[i] = state = (state * 73 + 41) & 255;
          return bytes;
        });
        let sum = 0;
        for (let i = 0; i < 10; i++) sum += id().charCodeAt(i);
        return sum;
      },
    { names: ["customRandom"] },
  ),
  "find-up": workload(
    "find a file in the folders above (Node asks the disk, js2 files in memory)",
    ["package.json", "js2-missing-file", "node_modules"],
    ({ findUpSync }) =>
      (file) =>
        Number(Boolean(findUpSync(file))),
    { names: ["findUpSync"], ...PRIVATE_NODE },
  ),
  "@babel/parser": workload(
    "parse(60 lines).end",
    variants(javascript),
    ({ parse }) =>
      (source) => {
        const { program, comments } = parse(source, { sourceType: "module", plugins: ["typescript"] });
        return program.end * 100 + program.body.length + comments.length;
      },
    { names: ["parse"] },
  ),
  "@babel/types": workload(
    "build, copy, compare and walk a function of 10 statements",
    ["a", "alpha", "test"],
    (t) => (name) => {
      const body = [];
      for (let i = 0; i < 10; i++) {
        const sum = t.binaryExpression("+", t.identifier(name), t.numericLiteral(i));
        body.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name + i), sum)]));
      }
      const made = t.functionDeclaration(t.identifier(name), [t.identifier(name)], t.blockStatement(body));
      const copy = t.cloneNode(made);
      let nodes = 0;
      t.traverseFast(copy, (node) => {
        nodes += t.isIdentifier(node) ? node.name.length : 1;
      });
      return nodes + (t.isNodesEquivalent(made, copy) ? 1000 : 0);
    },
    { names: "*" },
  ),
  "signal-exit": workload(
    "add and remove 10 handlers",
    ["SIGINT", "SIGTERM", "SIGUSR2"],
    ({ onExit, signals }) =>
      (signal) => {
        const removals = [];
        const first = process.listenerCount("SIGHUP");
        for (let i = 0; i < 10; i++) removals.push(onExit(() => undefined, { alwaysLast: i % 2 === 0 }));
        const held = process.listenerCount("SIGHUP") - first;
        for (const remove of removals) remove();
        const left = process.listenerCount("SIGHUP") - first;
        return held * 100 + left * 10 + Number(signals.includes(signal));
      },
    { names: ["onExit", "signals"], ...PRIVATE_NODE },
  ),
  "content-type": workload(
    "read and write 8 headers",
    lists(
      ["text/html", "application/json; charset=utf-8", 'multipart/form-data; boundary="a b"', "image/png"],
      ["text/plain; charset=us-ascii", "application/xml", 'text/html; charset="utf-8"; q=1', "font/woff2"],
      ["application/javascript; charset=utf-8", "text/css", 'image/svg+xml; title="a\\"b"', "audio/ogg; codecs=opus"],
    ),
    ({ format, parse }) =>
      (text) => {
        let length = 0;
        for (const header of (text + "\n" + text).split("\n")) {
          const { type, parameters } = parse(header);
          length += type.length + format({ type, parameters }).length;
        }
        return length;
      },
    { names: ["format", "parse"] },
  ),
};
