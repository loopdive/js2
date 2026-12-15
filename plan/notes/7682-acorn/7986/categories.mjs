// Function categories for the census. First matching rule wins; a function no rule matches is "other".
// Names are the binary's function names with the realm prefix
//   native-realm:"ir-source:v1:0000000000000001:entry:driver.ts":
// shortened to "NR:".
export const NR_PREFIX = /^native-realm:"ir-source:v1:[0-9a-f]+:entry:[^"]+":/;
export const shortName = (binaryName) => binaryName.replace(NR_PREFIX, "NR:");

const SO = "NR:source-objects:js\\.object\\.";
const rx = (...parts) => parts.map((p) => new RegExp("^(?:" + p + ")$"));
export const CATEGORIES = [
  [
    "read",
    "Property read helpers",
    rx(
      "__get_with_property_read_base",
      "__property_read_base",
      SO + "(get|has|has-own|unheld|inherits|key-path-unresolved)",
      "NR:builtins:(lookup|findOwn|getOwn|get|has|hasOwn|ownDescriptor|getPrototypeOf|objectPrototype)",
      "__ordinary_object_(lookup|has)",
    ),
  ],
  [
    "hash",
    "Hash-table primitives shared by reads, writes and the fused helpers",
    rx("__ordinary_object_(findOwn|hash|keyEquals)", "NR:builtins:bag"),
  ],
  [
    "write",
    "Property write / define helpers",
    rx(
      SO +
        "(set|try-initialize-fresh|try-initialize-fresh-three|try-copy-own-data|try-copy-four-own-data|try-replace-data-pair|descriptors-define)",
      "__ordinary_object_(define_data|data_body|insert|grow|define_accessor|accessor_body|define_attributes)",
      "NR:builtins:(defineData|defineAccessor|defineAttributes|writeOwn|writeOwnStrict|deleteOwn|preventExtensions|setPrototypeOf)",
      "NR:source-objects:helper:toPropertyDescriptor",
    ),
  ],
  [
    "kind",
    "Kind predicates (is this value a number / string / undefined / function / ...)",
    rx(
      "__typeof_(number|boolean|bigint|string|function)",
      "__extern_is_undefined",
      "__closure_is_undefined",
      "NR:builtins:match",
      SO + "(is-ordinary-carrier|is-constructor|has-source-closure-layout|has-brand)",
      "__realm_is_regexp",
      "NR:builtins:(isExtensible|realmIdentity)",
    ),
  ],
  ["truthy", "__is_truthy", rx("__is_truthy")],
  [
    "eq",
    "Strict / loose equality and ordering",
    rx("__js_strict_eq", "__js_loose_eq", "__bigint_carrier_eq", "__js_string_compare"),
  ],
  ["objis", "__object_is (SameValue)", rx("__object_is")],
  [
    "num",
    "Box / unbox / to-number / to-primitive / number formatting",
    rx(
      "__box_(number|boolean|bigint|symbol)",
      "__unbox_(number|boolean)",
      "__read_bigint_carrier",
      "__str_to_number",
      "__to_primitive_.*",
      "__fmod",
      "__primitive_wrapper_.*",
      SO + "(parse-float|parse-int|bigint-from-number|bigint-from-string|bigint-to-string|wrapper-data)",
      "NR:source-objects:helper:bigint-format-(narrow|wide)",
      "__ir_number_toString_native",
      "number_toString(_radix)?",
      "__num_.*",
      "__nfd_.*",
      "__ryu_.*",
      "__sh_num_toString_radix",
    ),
  ],
  [
    "call",
    "Call dispatchers and calling-convention helpers",
    rx(
      "__call_fn_method_\\d+",
      "NR:builtins:(callVector|method\\d|construct|arity|initialName)",
      "__builtin_(argument|argument_count|apply_arguments|arguments)",
      "__install_builtin_caller",
      "__realm_builtin_caller",
      "__closure_(receiver|arguments_length|extras_vector|undefined)",
      "__objvec_(new|push)",
    ),
  ],
  ["guarded", "Guarded method wrappers", rx("__guarded_method_\\d+_\\d+")],
  [
    "getter",
    "Builtin function singleton accessors (`...:getter`, used as identity guards)",
    rx("NR:builtins:.*:getter", SO + "intrinsic"),
  ],
  [
    "builtin",
    "Builtin function bodies (`...:algorithm`, `...:lifted`)",
    rx("NR:builtins:.*:(algorithm|lifted)", "NR:builtins:unmodelled(:.*)?"),
  ],
  [
    "scan",
    "Fused scanner helpers (pattern-matched tokenizer loops)",
    rx(
      SO +
        "(scan-ascii-word|scan-proven-trivia|try-ascii-token-region|scan-ascii-terminator|advance-ascii-prefix|try-regexp-line-terminator-range|init-ascii-method)",
    ),
  ],
  [
    "string",
    "String helpers",
    rx(
      "__str_(flatten|equals|concat|copy_tree)",
      "__new_flat_string_if_needed",
      "__js_as_string",
      "__strlit_materialize_\\d+",
      SO +
        "(string-char-code-at|string-substring|string-index-of|string-last-index-of|string-split|string-buffer|string-buffer-put)",
    ),
  ],
  [
    "array",
    "Array helpers",
    rx(
      "NR:array-(create|define|index-key)",
      SO +
        "(try-array-push-one|try-array-pop|try-array-tail-read|key-list-get|key-list-length|for-in-keys|own-enumerable-names)",
      "NR:builtins:(arrayIndex|keyBefore|ownKeys)",
    ),
  ],
  ["regexp", "RegExp", rx("__regex_.*", "__regexp_.*", "__realm_regexp_.*", "__rx_.*")],
  [
    "alloc",
    "Object allocation helpers",
    rx(
      "__ordinary_object_create(Default|Null|WithPrototype)",
      SO + "(create-default|create-with-prototype|init-function)",
    ),
  ],
  [
    "error",
    "Error construction",
    rx("__new_(Type|Range|Syntax)Error", "NR:error-create", SO + "error-to-string", "__js_value_unsupported(_at)?"),
  ],
  ["const", "Constant accessors", rx("__js_undefined")],
  ["realm", "Realm bookkeeping", rx("NR:builtins:initialize")],
  ["init", "Module initialisation", rx("<module-init>", "__module_init", "__module_init_chunk_.*")],
  ["stdout", "Console output", rx("__stdout_.*")],
];
/** `sourceNames` is the set of binary names that are the program's own functions. */
export function categoryOf(binaryName, sourceNames) {
  if (sourceNames.has(binaryName)) return "source";
  const n = shortName(binaryName);
  for (const [id, , rules] of CATEGORIES) if (rules.some((r) => r.test(n))) return id;
  return "other";
}
export const CATEGORY_LABEL = Object.fromEntries([
  ...CATEGORIES.map(([id, label]) => [id, label]),
  ["source", "Source functions (acorn and the driver)"],
  ["other", "Everything else"],
]);
