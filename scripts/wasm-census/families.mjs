// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-census/families.mjs — what kind of function a census row counts (#8014, slice 1 of #7986).
//
// FAMILIES is the project lead's family table of 2026-12-15 as data, with families for the helpers it missed
// (13 at main 9f759c8dd0: receiver layouts, compact records, two identity tests, two string reads; and
// __bind_direct_layout, new at 9dc213c3ba). A pattern matches the whole name after the realm prefix is
// shortened to "NR:"; the first family with a matching pattern wins. A name no family matches is the
// program's when it starts with neither `__` nor `native-realm:`, and `unclassified` otherwise (an unnamed
// function included).

const NR_PREFIX = /^native-realm:"ir-source:v1:[0-9a-f]+:entry:[^"]+":/;
const SO = "NR:source-objects:js\\.object\\.";
const PROGRAM_NAME = /^(?!__|native-realm:)./;

const family = (id, label, patterns) => ({ id, label, patterns: patterns.map((p) => new RegExp(`^(?:${p})$`)) });

const FAMILIES = [
  family("read", "Property read helpers", [
    "__get_with_property_read_base|__property_read_base|__ordinary_object_(lookup|has)",
    `${SO}(get|has|has-own|unheld|inherits|key-path-unresolved|string-primitive-index)`,
    "NR:builtins:(lookup|findOwn|getOwn|get|has|hasOwn|ownDescriptor|getPrototypeOf|objectPrototype|stringVirtualOwn)",
  ]),
  family("hash", "Hash-table primitives shared by reads, writes and the fused helpers", [
    "__ordinary_object_(findOwn|hash|keyEquals)|NR:builtins:bag",
  ]),
  family("layout", "Receiver layout caches: bind, look up, retire", [
    "__(bind|bind_direct|retire)_layout|__lookup_layout_(own|parent)|__bind_module_field",
  ]),
  family("write", "Property write / define helpers", [
    `${SO}(set|try-initialize-fresh|try-initialize-fresh-three|try-copy-own-data|try-copy-four-own-data)`,
    `${SO}(try-replace-data-pair|descriptors-define)|NR:source-objects:helper:toPropertyDescriptor`,
    "__ordinary_object_(define_data|data_body|insert|grow|define_accessor|accessor_body|define_attributes)",
    "NR:builtins:(defineData|defineAccessor|defineAttributes|writeOwn|writeOwnStrict|deleteOwn|preventExtensions)",
    "NR:builtins:setPrototypeOf",
  ]),
  family("record", "Compact records: create, transition, check the parents, materialize", [
    "__create_compact_record|__record_(transition|absent_on_parents)|__materialize_record",
  ]),
  family("kind", "Kind predicates (is this value a number / string / undefined / function / ...)", [
    "__typeof_(number|boolean|bigint|string|function)|__(extern|closure)_is_undefined|__realm_is_regexp",
    `NR:builtins:(match|isExtensible|realmIdentity)|${SO}(is-ordinary-carrier|is-constructor)`,
    `${SO}(has-source-closure-layout|has-brand)`,
  ]),
  family("truthy", "__is_truthy", ["__is_truthy"]),
  family("eq", "Strict / loose equality and ordering; identity tests of a read's result", [
    "__js_(strict|loose)_eq|__bigint_carrier_eq|__js_string_compare|__same_read_(builtin|object)",
  ]),
  family("objis", "__object_is (SameValue)", ["__object_is"]),
  family("num", "Box / unbox / to-number / to-primitive / number formatting", [
    "__box_(number|boolean|bigint|symbol)|__unbox_(number|boolean)|__read_bigint_carrier|__str_to_number",
    "__to_primitive_.*|__fmod|__primitive_wrapper_.*|__ir_number_toString_native|number_toString(_radix)?",
    `${SO}(parse-float|parse-int|bigint-from-number|bigint-from-string|bigint-to-string|wrapper-data)`,
    "NR:source-objects:helper:bigint-format-(narrow|wide)|__num_.*|__nfd_.*|__ryu_.*|__sh_num_toString_radix",
  ]),
  family("call", "Call dispatchers and calling-convention helpers", [
    "__call_fn_method_\\d+|NR:builtins:(callVector|method\\d|construct|arity|initialName)",
    "__builtin_(argument|argument_count|apply_arguments|arguments)|__(install|realm)_builtin_caller",
    "__closure_(receiver|arguments_length|extras_vector|undefined)|__objvec_(new|push)",
  ]),
  family("guarded", "Guarded method wrappers", ["__guarded_method_\\d+_\\d+"]),
  family("getter", "Builtin function singleton accessors (`...:getter`, used as identity guards)", [
    `NR:builtins:.*:getter|${SO}intrinsic`,
  ]),
  family("builtin", "Builtin function bodies (`...:algorithm`, `...:lifted`)", [
    "NR:builtins:.*:(algorithm|lifted)|NR:builtins:unmodelled(:.*)?",
  ]),
  family("scan", "Fused scanner helpers (pattern-matched tokenizer loops)", [
    `${SO}(scan-ascii-word|scan-proven-trivia|try-ascii-token-region|scan-ascii-terminator|advance-ascii-prefix)`,
    `${SO}(try-regexp-line-terminator-range|init-ascii-method)`,
  ]),
  family("string", "String helpers", [
    "__str_(flatten|equals|concat|copy_tree)|__new_flat_string_if_needed|__js_as_string|__strlit_materialize_\\d+",
    `${SO}(string-char-code-at|string-substring|string-index-of|string-last-index-of|string-split)`,
    `${SO}(string-buffer|string-buffer-put)`,
  ]),
  family("array", "Array helpers", [
    "NR:array-(create|define|index-key)|NR:builtins:(arrayIndex|keyBefore|ownKeys)",
    `${SO}(try-array-push-one|try-array-pop|try-array-tail-read|key-list-get|key-list-length|for-in-keys)`,
    `${SO}own-enumerable-names`,
  ]),
  family("regexp", "RegExp", ["__regex_.*|__regexp_.*|__realm_regexp_.*|__rx_.*"]),
  family("alloc", "Object allocation helpers", [
    `__ordinary_object_create(Default|Null|WithPrototype)|${SO}(create-default|create-with-prototype|init-function)`,
  ]),
  family("error", "Error construction", [
    `__new_(Type|Range|Syntax)Error|NR:error-create|${SO}error-to-string|__js_value_unsupported(_at)?`,
  ]),
  family("const", "Constant accessors", ["__js_undefined"]),
  family("realm", "Realm bookkeeping", ["NR:builtins:initialize"]),
  family("init", "Module initialisation", ["<module-init>|__module_init|__module_init_chunk_.*"]),
  family("stdout", "Console output", ["__stdout_.*"]),
];

const LABELS = new Map([
  ...FAMILIES.map(({ id, label }) => [id, label]),
  ["program", "The program's own functions"],
  ["unclassified", "No family matches"],
]);

export const shortName = (name) => name.replace(NR_PREFIX, "NR:");

export function familyOf(name) {
  const short = shortName(name);
  const match = FAMILIES.find(({ patterns }) => patterns.some((pattern) => pattern.test(short)));
  if (match !== undefined) return match.id;
  return PROGRAM_NAME.test(name) ? "program" : "unclassified";
}

/** Entries per family over the entered functions, largest first: [{ family, label, functions, entries }]. */
export function summarize(functions) {
  const rows = new Map();
  for (const { name, entries } of functions) {
    if (entries === 0) continue;
    const id = familyOf(name);
    const row = rows.get(id) ?? { family: id, label: LABELS.get(id), functions: 0, entries: 0 };
    row.functions += 1;
    row.entries += entries;
    rows.set(id, row);
  }
  return [...rows.values()].sort((a, b) => b.entries - a.entries);
}
