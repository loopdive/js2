// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The packages and calls of the npm corpus (#8906). A row is a package of `package.json`, the import clause
 * its program starts with, and the calls whose results js2 must share with Node. A call is one expression; its value
 * is compared as JSON text, so it must be plain data and must not depend on time, locale or randomness. A fourth
 * element is the specifier to import where that is not the package's name.
 */
export const PACKAGES = [
  // Strings and numbers
  ["ms", "p", ["p('2 days')", "p(60000)", "p(2 * 3600000, { long: true })", "p('-1.5h')"]],
  ["bytes", "p", ["p(1024)", "p('1.5GB')", "p(123456789, { decimalPlaces: 1, unitSeparator: ' ' })"]],
  ["leven", "p", ["p('kitten', 'sitting')", "p('', 'abc')"]],
  [
    "fastest-levenshtein",
    "{ distance, closest }",
    ["distance('kitten', 'sitting')", "closest('fast', ['slow', 'faster', 'fastest'])"],
  ],
  ["escape-string-regexp", "p", ["p('How much $ for a 🦄? (a.b)*')", "new RegExp(p('a.b')).test('axb')"]],
  ["ansi-regex", "p", ["'\\u001B[4mcake\\u001B[0m'.match(p())", "p({ onlyFirst: true }).flags"]],
  ["strip-ansi", "p", ["p('\\u001B[4mUnicorn\\u001B[0m')", "p('plain')"]],
  [
    "decamelize",
    "p",
    ["p('unicornRainbow')", "p('myURLString', { separator: '-', preserveConsecutiveUppercase: true })"],
  ],
  ["camelcase", "p", ["p('foo-bar')", "p('--foo.bar', { pascalCase: true })", "p(['foo', 'bar'])"]],
  ["pluralize", "p", ["p('test')", "p('person', 5, true)", "p.singular('mice')", "p.isPlural('boxes')"]],
  ["slash", "p", ["p('foo\\\\bar')"]],
  ["indent-string", "p", ["p('Unicorns\\nRainbows', 4)", "p('a\\n\\nb', 1, { indent: '>', includeEmptyLines: true })"]],
  ["strip-indent", "p", ["p('\\tunicorn\\n\\t\\tcake')"]],
  ["min-indent", "p", ["p('  \\tunicorns\\n cake')"]],
  ["string-width", "p", ["p('a古b')", "p('\\u001B[1m古\\u001B[22m')"]],
  ["wrap-ansi", "p", ["p('The quick brown fox jumped', 10)"]],
  ["emoji-regex", "p", ["'a\\u{1F600}b'.match(p())"]],
  [
    "he",
    "* as p",
    ["p.encode('foo © bar ≠ baz')", "p.decode('foo &copy; bar &ne; baz &#x1D306;')", "p.escape('<a href=\"x\">')"],
  ],
  [
    "entities",
    "{ decodeHTML, encodeXML, escapeText }",
    ["decodeHTML('&lt;a&gt; &eacute;')", "encodeXML('<ü>')", "escapeText('a & b')"],
  ],
  ["escape-html", "p", ["p('<script>alert(\"hi\") & more</script>')", "p('plain')"]],
  ["lines-and-columns", "{ LinesAndColumns }", ["new LinesAndColumns('hello\\nworld').locationForIndex(8)"]],
  [
    "punycode",
    "p",
    ["p.encode('mañana')", "p.decode('maana-pta')", "p.toASCII('mañana.com')", "p.ucs2.decode('a\\uD834\\uDF06')"],
  ],
  [
    "change-case",
    "{ camelCase, snakeCase, capitalCase }",
    ["camelCase('two words')", "snakeCase('twoWordsHere')", "capitalCase('a-b_c')"],
  ],
  ["title-case", "{ titleCase }", ["titleCase('the quick fox of the world')"]],
  [
    "big.js",
    "p",
    ["new p('0.1').plus('0.2').toString()", "new p(10).div(3).toFixed(5)", "new p('123.456').times(-2).toString()"],
  ],
  [
    "bignumber.js",
    "p",
    ["new p('0.1').plus(0.2).toString()", "new p('1e30').div(7).toFixed(3)", "new p(255).toString(16)"],
  ],
  ["decimal.js", "p", ["new p('0.1').plus('0.2').toString()", "p.sqrt(2).toString()", "new p(5).pow(20).toString()"]],
  ["fraction.js", "p", ["new p('1.5').add('1/3').toFraction()", "new p(0.75).toString()"]],
  ["crc-32", "p", ["p.str('SheetJS')", "p.buf([1, 2, 3, 4])"]],
  ["murmurhash-js", "p", ["p.murmur3('hello', 25)", "p.murmur2('hello', 25)"]],
  ["md5", "p", ["p('message')", "p('')"]],
  ["js-md5", "{ md5 }", ["md5('hello')"]],
  ["js-sha256", "{ sha256 }", ["sha256('hello')", "sha256.hmac('key', 'data')"]],
  ["hash-sum", "p", ["p({ a: 1, b: [1, 2] })", "p('x')"]],
  ["object-hash", "p", ["p({ a: 1 }, { algorithm: 'passthrough' })"]],
  [
    "base64-js",
    "p",
    [
      "p.toByteArray('aGVsbG8=').length",
      "p.fromByteArray(new Uint8Array([104, 105, 33, 0]))",
      "p.byteLength('aGVsbG8=')",
    ],
  ],
  [
    "ieee754",
    "p",
    [
      "(() => { const b = new Uint8Array(8); p.write(b, 42.42, 0, true, 52, 8); return Array.from(b); })()",
      "p.read(new Uint8Array([0, 0, 40, 66]), 0, true, 23, 4)",
    ],
  ],
  ["roman-numerals", "p", ["p.toRoman(1987)", "p.toArabic('XLII')"]],
  // Colors
  [
    "color-convert",
    "p",
    ["p.rgb.hsl(140, 200, 100)", "p.keyword.rgb('blue')", "p.hex.lab('DEADBF')", "p.rgb.hex.raw(1.5, 2, 3)"],
  ],
  ["color-name", "p", ["p.rebeccapurple"]],
  ["color-string", "p", ["p.get.rgb('#FFF8')", "p.to.hex([1, 2, 3])", "p.get('hsl(360, 100%, 50%)')"]],
  ["color", "p", ["p('#7743CE').alpha(0.5).lighten(0.5).rgb().string()", "p('red').hex()"]],
  [
    "tinycolor2",
    "p",
    ["p('red').toHexString()", "p('#f0f').lighten(10).toString()", "p({ r: 1, g: 2, b: 3 }).toHsl()"],
  ],
  ["picocolors", "p", ["p.createColors(true).red('x')", "p.createColors(false).bold('x')"]],
  ["ansi-styles", "p", ["p.green.open", "p.hexToAnsi256('#C0FFEE')", "p.rgbToAnsi256(199, 20, 250)"]],
  // Objects and values
  ["fast-deep-equal", "p", ["p({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })", "p([1, 2], [1, 3])", "p(NaN, NaN)"]],
  [
    "dequal",
    "{ dequal }",
    ["dequal({ a: new Map([[1, { b: 2 }]]) }, { a: new Map([[1, { b: 2 }]]) })", "dequal(new Set([1]), new Set([2]))"],
  ],
  ["deepmerge", "p", ["p({ a: { b: 1 }, c: [1] }, { a: { d: 2 }, c: [2] })", "p.all([{ a: 1 }, { b: 2 }, { a: 3 }])"]],
  ["object-assign", "p", ["p({ a: 0 }, { b: 1 }, null, { a: 2 })"]],
  ["extend", "p", ["p(true, { a: { b: 1 } }, { a: { c: 2 } })", "p({ a: 1 }, { a: undefined, b: 2 })"]],
  [
    "klona",
    "{ klona }",
    ["(() => { const a = { x: [1, { y: 2 }], d: new Date(5) }; const b = klona(a); b.x[1].y = 3; return [a, b]; })()"],
  ],
  ["dlv", "p", ["p({ a: { b: { c: 1 } } }, 'a.b.c')", "p({}, 'a.b', 'none')"]],
  ["dset", "{ dset }", ["(() => { const o = {}; dset(o, 'a.0.b', 1); return o; })()"]],
  [
    "dot-prop",
    "{ getProperty, setProperty, hasProperty }",
    [
      "getProperty({ foo: { bar: 'unicorn' } }, 'foo.bar')",
      "setProperty({}, 'a.b[1]', 2)",
      "hasProperty({ a: {} }, 'a.b')",
    ],
  ],
  [
    "flat",
    "{ flatten, unflatten }",
    ["flatten({ key1: { keyA: 'a' }, key2: [1, 2] })", "unflatten({ 'a.b.0': 1, 'a.c': 2 })"],
  ],
  [
    "fast-json-stable-stringify",
    "p",
    ["p({ c: 8, b: [{ z: 6, y: 5 }, 7], a: 3 })", "p({ b: 1, a: 2 }, (x, y) => (x.key < y.key ? 1 : -1))"],
  ],
  ["json-stringify-safe", "p", ["(() => { const o = { a: 1 }; o.self = o; return p(o); })()"]],
  ["clsx", "p", ["p('a', { b: true, c: 0 }, ['d', [null, 'e']])"]],
  ["classnames", "p", ["p('a', { b: true, c: false }, ['d', { e: 1 }])"]],
  ["kind-of", "p", ["p([])", "p(/x/)", "p(null)", "p(new Map())", "p(function* () {})", "p(new Date())", "p(1)"]],
  ["is-plain-object", "{ isPlainObject }", ["isPlainObject({})", "isPlainObject(new (class A {})())"]],
  ["is-number", "p", ["p('0x1f')", "p('abc')", "p(NaN)"]],
  ["is-extglob", "p", ["p('?(abc)')", "p('abc')"]],
  ["is-glob", "p", ["p('src/*.js')", "p('src/a.js')", "p('{a,b}.js')"]],
  ["is-regex", "p", ["p(/a/g)", "p({})"]],
  ["is-callable", "p", ["p(function () {})", "p({})", "p(class A {})"]],
  ["has-symbols", "p", ["p()"]],
  ["hasown", "p", ["p({ a: 1 }, 'a')", "p({}, 'toString')"]],
  ["es-errors", "p", ["new p('x').message"]],
  ["function-bind", "p", ["p.call(function (a, b) { return [this.x, a, b]; }, { x: 1 }, 2)(3)"]],
  [
    "define-properties",
    "p",
    ["(() => { const o = { a: 1 }; p(o, { a: 10, b: 20 }); return [o.a, o.b, Object.keys(o)]; })()"],
  ],
  [
    "lodash",
    "p",
    [
      "p.chunk([1, 2, 3, 4, 5], 2)",
      "p.camelCase('Foo Bar')",
      "p.groupBy([6.1, 4.2, 6.3], Math.floor)",
      "p.get({ a: [{ b: 1 }] }, 'a[0].b')",
      "p.sortBy([{ a: 2 }, { a: 1 }], 'a')",
    ],
  ],
  ["lodash.isequal", "p", ["p({ a: [1, 2] }, { a: [1, 2] })", "p({ a: 1 }, { a: 2 })"]],
  ["lodash.merge", "p", ["p({ a: [{ b: 2 }] }, { a: [{ c: 3 }] })"]],
  [
    "ramda",
    "{ map, compose, path, groupBy }",
    [
      "map((x) => x * 2, [1, 2])",
      "compose((x) => x + 1, (x) => x * 2)(5)",
      "path(['a', 'b'], { a: { b: 2 } })",
      "groupBy((s) => s[0], ['ab', 'ac', 'b'])",
    ],
  ],
  // State and collections
  [
    "redux",
    "{ createStore, combineReducers, applyMiddleware }",
    [
      "(() => { const s = createStore((n = 0, a) => (a.type === 'inc' ? n + 1 : n)); s.dispatch({ type: 'inc' }); return s.getState(); })()",
      "(() => { const s = createStore(combineReducers({ a: (n = 1) => n, b: (n = 2, x) => (x.type === 'b' ? x.v : n) })); s.dispatch({ type: 'b', v: 5 }); return s.getState(); })()",
      "(() => { const log = []; const s = createStore((n = 0) => n, applyMiddleware(() => (next) => (a) => { log.push(a.type); return next(a); })); s.dispatch({ type: 'x' }); return log; })()",
    ],
  ],
  [
    "immer",
    "{ produce }",
    [
      "(() => { const a = { x: [1], y: { z: 1 } }; const b = produce(a, (d) => { d.x.push(2); }); return [a, b, a.y === b.y]; })()",
    ],
  ],
  [
    "mitt",
    "p",
    [
      "(() => { const e = p(); const seen = []; e.on('foo', (x) => seen.push(x)); e.on('*', (t, x) => seen.push(t)); e.emit('foo', 1); return seen; })()",
    ],
  ],
  [
    "eventemitter3",
    "p",
    [
      "(() => { const e = new p(); const seen = []; e.once('a', (x) => seen.push(x)); e.on('a', (x) => seen.push(x * 2)); e.emit('a', 1); e.emit('a', 2); return [seen, e.listenerCount('a')]; })()",
    ],
  ],
  [
    "nanoevents",
    "{ createNanoEvents }",
    [
      "(() => { const e = createNanoEvents(); const s = []; const off = e.on('t', (x) => s.push(x)); e.emit('t', 1); off(); e.emit('t', 2); return s; })()",
    ],
  ],
  [
    "yallist",
    "{ Yallist }",
    [
      "(() => { const l = Yallist.create([1, 2, 3]); l.unshift(0); return [l.length, l.map((x) => x * 2).toArray()]; })()",
    ],
  ],
  [
    "lru-cache",
    "{ LRUCache }",
    [
      "(() => { const c = new LRUCache({ max: 2 }); c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3); return [c.has('a'), c.has('b'), c.size]; })()",
    ],
  ],
  [
    "quick-lru",
    "p",
    [
      "(() => { const c = new p({ maxSize: 2 }); c.set('a', 1).set('b', 2).set('c', 3); return [c.has('a'), c.get('c')]; })()",
    ],
  ],
  ["tiny-invariant", "p", ["(() => { try { p(false, 'boom'); } catch (e) { return e.message; } })()"]],
  ["react-is", "p", ["p.isElement({ $$typeof: Symbol.for('react.transitional.element') })", "p.isFragment({})"]],
  [
    "react",
    "p",
    [
      "p.createElement('div', { id: 'a', key: 'k' }, 'x').props",
      "p.isValidElement(p.createElement('b'))",
      "p.Children.count([1, 2, [3]])",
    ],
  ],
  // Parsers and text formats
  [
    "minimist",
    "p",
    [
      "p(['-x', '3', '--name=ed', '--no-flag', 'rest'])",
      "p(['-abc', '--n', '5'], { boolean: ['a'], default: { z: 1 } })",
    ],
  ],
  ["yargs-parser", "p", ["p(['--foo=33', '--bar', 'hello', '-v'])"]],
  [
    "argparse",
    "{ ArgumentParser }",
    [
      "(() => { const a = new ArgumentParser(); a.add_argument('-f', { type: 'int' }); return a.parse_args(['-f', '5']).f; })()",
    ],
  ],
  ["arg", "p", ["p({ '--port': Number, '-p': '--port' }, { argv: ['-p', '80', 'x'] })"]],
  [
    "ini",
    "{ parse, stringify }",
    ["parse('a=1\\n[s]\\nb=true\\nc[]=x\\nc[]=y')", "stringify({ a: 1, s: { b: 'x' } })"],
  ],
  ["js-yaml", "{ load, dump }", ["load('a: 1\\nb: [x, 2]\\nc:\\n  d: true')", "dump({ a: 1, b: ['x'] })"]],
  ["yaml", "{ parse, stringify }", ["parse('a: 1\\nb:\\n  - x\\n  - 2')", "stringify({ a: 1, b: ['x'] })"]],
  ["json5", "p", ["p.parse(\"{a: 1, 'b': [1,], c: 0xF, // x\\n}\")", "p.stringify({ a: 1, 'b-c': 'x' })"]],
  [
    "smol-toml",
    "{ parse, stringify }",
    ['parse(\'a = 1\\n[s]\\nb = ["x", "y"]\')', "stringify({ a: 1.5, s: { b: 'x' } })"],
  ],
  ["parse-json", "p", ["p('{\"a\":[1]}')", "(() => { try { p('{'); } catch (e) { return e.name; } })()"]],
  ["csv-parse", "{ parse }", ["parse('a,b\\n1,\"2,3\"', { columns: true })"], "csv-parse/sync"],
  ["papaparse", "p", ["p.parse('a,b\\n1,\"2,3\"').data", "p.unparse([{ a: 1, b: 'x,y' }])"]],
  [
    "marked",
    "{ marked }",
    ["marked.parse('# Hi\\n\\n*a* **b** `c`')", "marked.parse('- a\\n- b\\n\\n[x](http://y.z)')"],
  ],
  ["markdown-it", "p", ["new p().render('# Hi\\n\\n*a*')"]],
  ["esprima", "{ parseScript, tokenize }", ["parseScript('var a = 1 + 2;').body[0].type", "tokenize('a => 1')"]],
  ["acorn", "{ parse }", ["parse('let x = a ?? 1;', { ecmaVersion: 2022 }).body[0].declarations[0].init"]],
  ["esutils", "p", ["p.keyword.isIdentifierES6('abc', true)", "p.code.isWhiteSpace(32)"]],
  [
    "estraverse",
    "p",
    [
      "(() => { const s = []; p.traverse({ type: 'Program', body: [{ type: 'EmptyStatement' }] }, { enter(n) { s.push(n.type); } }); return s; })()",
    ],
  ],
  [
    "source-map-js",
    "{ SourceMapGenerator }",
    [
      "(() => { const g = new SourceMapGenerator({ file: 'o.js' }); g.addMapping({ generated: { line: 1, column: 0 }, source: 's.js', original: { line: 2, column: 3 } }); return g.toString(); })()",
    ],
  ],
  [
    "@jridgewell/sourcemap-codec",
    "{ encode, decode }",
    ["decode('AAAA,CAAC;AACA')", "encode([[[0, 0, 0, 0], [5, 0, 1, 2]], [[1]]])"],
  ],
  ["postcss-value-parser", "p", ["p('rgba(1, 2, 3)').nodes.length", "p('url(a.png) 1px').toString()"]],
  [
    "cookie",
    "* as p",
    [
      "p.parseCookie('foo=bar; equation=E%3Dmc%5E2')",
      "p.stringifySetCookie({ name: 'a', value: 'b c', httpOnly: true, maxAge: 5 })",
    ],
  ],
  [
    "content-type",
    "* as p",
    ["p.parse('image/svg+xml; charset=utf-8')", "p.format({ type: 'text/html', parameters: { charset: 'x' } })"],
  ],
  ["qs", "p", ["p.parse('a[b]=c&d[]=1&d[]=2')", "p.stringify({ a: { b: 'c' }, d: [1, 2] })"]],
  ["mime", "p", ["p.getType('a.txt')", "p.getExtension('text/html')"]],
  ["path-to-regexp", "{ match, compile }", ["match('/user/:id')('/user/42').params", "compile('/a/:b')({ b: 'x y' })"]],
  [
    "semver",
    "p",
    [
      "p.valid('v1.2.3')",
      "p.satisfies('1.2.3', '^1.0.0 || >=3')",
      "p.inc('1.2.3', 'prerelease', 'beta')",
      "p.sort(['2.0.0', '1.0.0-rc.1', '1.0.0'])",
    ],
  ],
  [
    "compare-versions",
    "{ compareVersions, satisfies }",
    ["compareVersions('10.1.8', '10.0.4')", "satisfies('1.4.0', '^1.2')"],
  ],
  // Globs, trees, search, algorithms
  ["balanced-match", "{ balanced }", ["balanced('{', '}', 'pre{in{nested}}post')"]],
  ["brace-expansion", "{ expand }", ["expand('file-{a,b,c}.jpg')", "expand('{1..5..2}')"]],
  ["fill-range", "p", ["p(1, 5)", "p('a', 'e', 2)", "p(1, 100, { toRegex: true })"]],
  ["to-regex-range", "p", ["p('1', '255')", "p('5', '10', { capture: true })"]],
  ["braces", "p", ["p('a/{x,y}/b', { expand: true })", "p('{1..3}')"]],
  ["picomatch", "p", ["p('*.js')('abc.js')", "p.makeRe('**/*.{a,b}').source"]],
  ["micromatch", "p", ["p(['foo.js', 'bar.md'], '*.js')", "p.isMatch('a/b.js', '**/*.js')"]],
  ["minimatch", "{ minimatch }", ["minimatch('bar.foo', '*.foo')", "minimatch('a/b/c.js', 'a/**/*.js')"]],
  ["diff", "{ diffChars, createPatch }", ["diffChars('abc', 'abd')", "createPatch('f', 'a\\nb\\n', 'a\\nc\\n')"]],
  [
    "fuse.js",
    "p",
    ["new p([{ t: 'Old Man' }, { t: 'Lock' }], { keys: ['t'] }).search('od man').map((r) => r.refIndex)"],
  ],
  ["graphemer", "p", ["new p.default().splitGraphemes('a\\u0301b')"]],
  ["toposort", "p", ["p([['a', 'b'], ['b', 'c']])"]],
  ["pako", "{ deflate, inflate }", ["Array.from(inflate(deflate(new Uint8Array([1, 2, 3, 3, 3]))))"]],
  ["fflate", "{ zlibSync, unzlibSync }", ["Array.from(unzlibSync(zlibSync(new Uint8Array([1, 2, 3, 3, 3]))))"]],
  ["uuid", "{ v5, validate, parse }", ["v5('hello', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')", "validate('not')"]],
  ["seedrandom", "p", ["new p('hello.').int32()"]],
  // Dates and schemas
  [
    "moment",
    "p",
    ["p.utc('2020-02-29T10:00:00Z').add(1, 'year').format('YYYY-MM-DD')", "p.duration(90, 'minutes').humanize()"],
  ],
  [
    "dayjs",
    "p",
    ["p('2020-02-29T10:00:00').add(1, 'month').format('YYYY-MM-DD HH:mm')", "p('2020-01-01').isBefore('2020-01-02')"],
  ],
  [
    "date-fns",
    "{ addDays, format, differenceInDays }",
    [
      "format(addDays(new Date(2020, 1, 28), 2), 'yyyy-MM-dd')",
      "differenceInDays(new Date(2020, 0, 10), new Date(2020, 0, 1))",
    ],
  ],
  ["zod", "{ z }", ["z.object({ a: z.string() }).parse({ a: 'x' })", "z.number().min(3).safeParse(1).success"]],
];
