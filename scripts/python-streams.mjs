// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile the repository's existing CPython sources without shipping the
// interpreter archive or a filesystem dependency in the standalone compiler.
import { astNodes } from "./python-ast.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

function checked(files, name, digest) {
  const text = files[name];
  if (!text || createHash("sha256").update(text).digest("hex") !== digest)
    throw new Error("Review CPython sources before updating " + name);
  return text;
}

export function pythonStreams(archive, linesOf) {
  const files = JSON.parse(brotliDecompressSync(readFileSync(archive)).toString());
  const os = checked(files, "os.py", "976bdb3e24925f2fb3ce43a4d788de6dcbb88a7cc8604c60ae690fbdd6507546");
  const io = checked(files, "_pyio.py", "16449264684c4dbccf370e254c414b7234577097391d735a4a8bc22628f57eea");
  const pickle = checked(files, "pickle.py", "c9998751cf3b94536b4c2cffd6bb719fa1ee6027bd1bd37235d597c9ecf9f98c");
  const compat = checked(
    files,
    "_compat_pickle.py",
    "028d2d9845d7acac2e1ceb565aacaee64e3f8019fba96174d65eff1609b50cd0",
  );
  const reg = checked(files, "copyreg.py", "6376eb5722806396f5842997ac18add369ea9ac3ff4fcfe1460c41a088cac425");
  // Keep the original legacy reconstructor. The staged reducer uses the
  // evaluator's class layout in place of CPython's private C type flags.
  const copyreg =
    reg.slice(0, reg.indexOf("def pickle_union(")) +
    reg.slice(reg.indexOf("def _reconstructor("), reg.indexOf("_HEAPTYPE =")) +
    reg.slice(reg.indexOf("def __newobj__("));
  const koi8 = [
    ["r", "4d4e353aee8039bb71e2145a6e68fe1e6833a1b4250b70ee0ac5ec70bbb8c51d"],
    ["t", "9c9043814abdbe7dc39ff98f3857d5d110a84c978ad2304158d810a4e9eacef1"],
    ["u", "d449f9858e357fa8c2edbd4b9fe739337e9f201cac3ded20f99bfcecd4970ff7"],
  ].map(([variant, hash]) => [variant, checked(files, `encodings/koi8_${variant}.py`, hash)]);
  const escape = checked(
    files,
    "encodings/unicode_escape.py",
    "507e7ca8f18df639fd823d7cc23ce4028a3550ceefdfa40b3c76f81d1a94531d",
  );
  const raw = checked(
    files,
    "encodings/raw_unicode_escape.py",
    "fa6328486b8f5a5cbd10e377e80adb8cf94acbbe19c38b4e1bf708d831a80a3a",
  );
  const warnings = checked(
    files,
    "_py_warnings.py",
    "7728580177727fa3b295478cef4777a9d2a364c5cbd809efcea352db31144f85",
  );
  // Use the ordinary (non-contextvars) implementation. The compiler supplies
  // the source frame and resolves imported files from the virtual root.
  const section = (start, end) => extract(warnings, start, end);
  const lineCache = checked(files, "linecache.py", "692daec68e2a419adf46bafc0eb2f8a2fb36c482183fa1ac47e00fec440f7d7e");
  const warningCode = [
    section("__all__ =", "# Normally"),
    section("filters = []", "_lock ="),
    // Import sys where it is used. Publishing sys.modules during import
    // would expose the compiler's module cache to every tensor loop.
    section("def _filters_mutated_lock_held", "def _formatwarnmsg_impl").replace(
      "        file = sys.stderr",
      "        import sys\n        file = sys.stderr",
    ),
    section("def _formatwarnmsg_impl", "    if msg.source is not None:"),
    "    return s\n",
    section("_showwarning_orig =", "class _OptionError"),
    section("def warn(", "    # Get context information"),
    "    globals, filename, lineno = _warning_site(stacklevel, skip_file_prefixes)\n",
    section("    if '__name__' in globals:", "_DEPRECATED_MSG =").replace(
      /^        (?=self\._module = sys\.modules|if self\._module is not sys\.modules)/gm,
      "        import sys\n        ",
    ),
    "import sys\n",
    section("_DEPRECATED_MSG =", "# Private utility function called by _PyErr_WarnUnawaitedCoroutine"),
    // The staged target is a release build without Py_REF_DEBUG.
    "\ndef _setup_defaults():",
    warnings.slice(warnings.indexOf('\n    _wm.filterwarnings("default", category=DeprecationWarning')),
  ].join("");
  const operator = checked(files, "operator.py", "a9f9910965c31f841caad0447ee47299ac539a371422aefe200c86c60f3b4697");
  const struct = checked(files, "struct.py", "50c14e55f94957804c1e45e975fedbe8e86f7e1dbb745b150370ff681155370a");
  const quopri = checked(files, "quopri.py", "744ae69027b180e7155b8be70ea2bb264c2358f7ea4e3af986a215d4c743390f");
  // Select complete method bodies. Omit IOBase.__del__: staged objects have
  // no finalizers. Use a context manager or close() to release descriptors.
  const part = (from, to) => {
    const start = io.indexOf("\n" + from);
    const stop = io.indexOf("\n" + to, start + 1);
    if (start < 0 || stop < 0) throw new Error("Missing _pyio class boundary at " + from);
    return io.slice(start + 1, stop + 1);
  };
  const streams = [
    "import abc\n",
    part("DEFAULT_BUFFER_SIZE =", "# NOTE: Base classes"),
    part("    class UnsupportedOperation(", "class IOBase(").replace(/^    /gm, ""),
    part("class IOBase(", "    def __del__("),
    part("    def seekable(", "io.IOBase.register("),
    part("class RawIOBase(", "io.RawIOBase.register("),
    part("class BufferedIOBase(", "io.BufferedIOBase.register("),
    part("class BytesIO(", "class BufferedReader("),
  ].join("\n");
  const fileStreams = [
    "import errno, stat\nfrom _thread import allocate_lock as Lock\n_setmode = None\nvalid_seek_flags = {0, 1, 2}\n",
    part("def open(", "def _open_code_with_warning("),
    part("class _BufferedIOMixin(", "class BytesIO("),
    // FileIO.readall's final resize only discards unused capacity. Copy the
    // populated prefix instead. Suspended callers may prevent the evaluator
    // from proving that all temporary readinto views have expired.
    part("class BufferedReader(", "class TextIOBase(").replace(
      "        result.resize(bytes_read)\n        return bytes(result)",
      "        return bytes(memoryview(result)[:bytes_read])",
    ),
  ].join("\n");
  const textStreams = [
    "import codecs, os, sys\n",
    "SEEK_SET, SEEK_CUR, SEEK_END = 0, 1, 2\n_CHECK_ERRORS = False\n",
    part("def text_encoding(", "# Wrapper for builtins.open"),
    part("class TextIOBase(", "io.TextIOBase.register("),
    part("class IncrementalNewlineDecoder(", "class StringIO("),
    io.slice(io.indexOf("\nclass StringIO(") + 1),
  ].join("\n");
  const source = (name, code) =>
    "// prettier-ignore\nexport const " + name + " = [\n" + linesOf(code) + '].join("");\n';
  const generated = (...sources) =>
    [
      "// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.",
      "// Generated by scripts/build-python-library.mjs from CPython 3.14.6 (Python Software Foundation).",
      "// See third_party/cpython/interpreter.LICENSE. Do not edit.",
      ...sources,
    ].join("\n");
  const enumSource = checked(files, "enum.py", "fd23a7598fa1104ef892abcd4154d3627283e6361eb7a91cd11dc4a7b6fb3a93");
  const enumClass = enumSource.slice(enumSource.indexOf("class Enum(metaclass=EnumType):"));
  const abc = checked(files, "_collections_abc.py", "50b68b76687edc29824e5d735914b9c9ebb5145b663ba4ab7fce273283356a1c");
  const collections = checked(
    files,
    "collections/__init__.py",
    "dbd563752a57c6633b7566b1e9c95bc8ea81df1a1d213b23f61c5335424e5af5",
  );
  const typing = checked(files, "typing.py", "f8b25b42a5f33096c7d55ec4d0bb26693393648ebf8937add401934e1983c748");
  const functools = checked(files, "functools.py", "9db56d38172c4c9e689b21cc58c8538008b09d86b682faf4dd193b529cdd79d5");
  const contexts = checked(files, "contextlib.py", "c1e0d67b2007de11ae93cd36cf6faf38d9ab32656a832d592a49325eec579f96");
  const inspect = checked(files, "inspect.py", "9e9793a663928e98cb7b5e300a6fd7a747bb977641eec94c22a6074009aa6c46");
  function extract(text, start, end) {
    const from = text.indexOf("\n" + start),
      to = text.indexOf("\n" + end, from + 1);
    if (from < 0 || to < 0) throw new Error("Missing CPython section " + start);
    return text.slice(from + 1, to + 1);
  }
  const bootstrap = checked(
    files,
    "importlib/_bootstrap.py",
    "e50d35b1191ecbc5f7faecc73f54efd242bcf24c510e4ea5eb64bfba9458c0e3",
  );
  const split = pickle.indexOf("# Unpickling machinery");
  if (split < 0) throw new Error("Missing unpickler section");
  return {
    asyncAbc: generated(source("ASYNC_ABC", extract(abc, "class Awaitable(metaclass=ABCMeta):", "class Iterable("))),
    enum: generated(
      source(
        "ENUM_NAMESPACE",
        extract(enumSource, "class nonmember(object):", "def _make_class_unpicklable(") +
          extract(enumSource, "class _auto_null:", "class property(") +
          extract(enumSource, "class EnumDict(dict):", "class EnumType(type):") +
          extract(enumSource, "def _high_bit(value):", "def _dataclass_repr("),
      ),
      source("ENUM_LOOKUP", extract(enumSource, "    def __getitem__(cls, name):", "    @bltns.property")),
      source("ENUM_NEXT", extract(enumClass, "    @staticmethod\n    def _generate_next_value_", "    @classmethod")),
      source(
        "FLAG_NEXT",
        extract(
          enumSource.slice(enumSource.indexOf("class Flag(Enum,")),
          "    @staticmethod\n    def _generate_next_value_",
          "    @classmethod",
        ),
      ),
    ),
    re: generated(
      source(
        "RE",
        checked(files, "re/__init__.py", "741a9de729ed8207bfa19db990f8826f1bf3661f33d0970a80c08cd1338ebc35"),
      ),
      source(
        "RE_CASEFIX",
        checked(files, "re/_casefix.py", "1b12d9136f23db6c3f6f26053fefc15ca964b886838c7b9c1fabf8d2efc1e5c8"),
      ),
    ),
    reParser: generated(
      source(
        "RE_PARSER",
        checked(files, "re/_parser.py", "e57bd194a2d42398355ae7c1ccc2ddfb78421dd431eb81e3809dbe8ca9057dc4"),
      ),
    ),
    reCompiler: generated(
      source(
        "RE_COMPILER",
        checked(files, "re/_compiler.py", "d49f30cf9a1dbae33b200ed8befd9d0ce3ac612783a10ac35196536f98923e91"),
      ),
      source(
        "RE_CONSTANTS",
        checked(files, "re/_constants.py", "42253b3181b81aad6c46392f44a0ab26dcfa31feea411296f43ba16616a1ab0b"),
      ),
    ),
    ast: generated(
      source("AST_NODES", astNodes()),
      source("AST", checked(files, "ast.py", "5ea9a796353544bea0d706153516f04ef3d92be305d15a73238403837d77e34c")),
    ),
    socket: generated(
      source("SOCKET", checked(files, "socket.py", "873ff8912562c0375e75a7301024e61e878eef101b566dc0f3b6644c81874c8e")),
    ),
    processes: generated(
      source("LOCALE", checked(files, "locale.py", "4a33108f9a3bbb8bc7a3923df0dfd7e7e13a89840e01d26e6460e4e3c173de18")),
      source(
        "SELECTORS",
        checked(files, "selectors.py", "4b8a60cfbb619d080f87dffe1578372e56e8c0ac826f043224a154cf7b77606d"),
      ),
      source(
        "SUBPROCESS",
        checked(files, "subprocess.py", "6628ffdd65c093a6c08cae01ffe82877d3ced515aac9e7be0cff16512c30a7d9"),
      ),
    ),
    platform: generated(
      source("EXPORTS_LIST", extract(os, "def _get_exports_list(", "# Any new dependencies")),
      source(
        "ENVIRON",
        extract(os, "class _Environ(", 'if _exists("_create_environ")') +
          extract(os, "def getenv(", "def _fscodec(").replace(/^ *__all__\.extend\(.*$/gm, ""),
      ),
      source("DIRECTORIES", extract(os, "def makedirs(", "def renames(")),
      source("FS_CODEC", extract(os, "def _fscodec():", "# Supply spawn*()")),
      source(
        "CLASS_HELPERS",
        extract(
          checked(files, "types.py", "8c54d3d5ffc1d1204237e6c69b25c27c7b05b483128f185eeed9ba7ef2229ac2"),
          "def new_class(",
          "class _GeneratorWrapper:",
        ),
      ),
      source(
        "SYSCONFIG",
        checked(files, "sysconfig/__init__.py", "b40242a0824caab81d6eab15f249c0a7ff464c6a4b9ad633de0382e0604488e2"),
      ),
      source(
        "WASI_BUILD",
        checked(
          files,
          "_sysconfigdata__wasi_wasm32-wasi.py",
          "ee553de8f5b8e735a4fae2cbf7ca7ab9c327e17ba7fe93073bd9d1c09e274721",
        ),
      ),
      source(
        "IMPORTLIB",
        checked(files, "importlib/__init__.py", "72b07de4133a7e39b2f6a7920465669aa04626f217e800779587bc0713fe002e"),
      ),
    ),
    ipaddress: generated(
      source(
        "IPADDRESS",
        checked(files, "ipaddress.py", "4cba28ab40dc34c685950535cf9adf6251bee5b63c82eed1f315d93853d4eaca"),
      ),
    ),
    imports: generated(
      source(
        "BOOTSTRAP",
        extract(bootstrap, "def _object_name(", "class _List(") +
          extract(bootstrap, "def _call_with_frames_removed(", "def _exec(") +
          extract(bootstrap, "class BuiltinImporter:", "_ERR_MSG_PREFIX =") +
          extract(bootstrap, "def _gcd_import(", "def _handle_fromlist("),
      ),
      source(
        "EXTERNAL",
        checked(
          files,
          "importlib/_bootstrap_external.py",
          "b9af1fb7b625030cf5ee06b39aeb7838c2a30c97ddee09410286b7afbd8b7098",
        ),
      ),
      source(
        "MACHINERY",
        checked(files, "importlib/machinery.py", "34b7583fd83ebb2629b7645c0dd293839ce16b19cf8742801e21a21fe08f5811"),
      ),
      source(
        "IMPORT_ABC",
        checked(files, "importlib/_abc.py", "80aab7931dc999dee581c8b8b56fcd973fe156335a96ceeaf6acfc03cebf10e8"),
      ),
      source(
        "IMPORT_UTIL",
        extract(
          checked(files, "importlib/util.py", "7bdfadad42664ba169ffac8160765673cd79937f74324f4664de8d820c35b863"),
          "from ._abc import Loader",
          "class _LazyModule(",
        ),
      ),
    ),
    logging: generated(
      source(
        "LOGGING",
        checked(files, "logging/__init__.py", "60682a2e00512c56fe9de436034fbe7a882891964145a8e0b438bb2e6b55cd98"),
      ),
      source(
        "TRACEBACK",
        checked(files, "traceback.py", "a8fbeea470aa4e29691560de889de136570bead76d9c8a2b6a891849c047a3b3"),
      ),
      source(
        "TEXTWRAP",
        checked(files, "textwrap.py", "7f05d89c983f5aa8cefcff707a9cc561ed60c51fc8a68e2e3ab61cc6dfa84544"),
      ),
      source("CODEOP", checked(files, "codeop.py", "6777d19fa0f88c415d615c78e214ede057dd7507db8494744ca2c53fe9911a3a")),
      source(
        "TOKENIZE",
        checked(files, "tokenize.py", "65ba1bacdc42e768382208ff27f3001ee77d9d61aafba686c67652d22b84b330"),
      ),
      source("TOKEN", checked(files, "token.py", "61d4270311099c8a0c0b2e45fb363fd1c4e347a720bcc25f682b63dc28c34234")),
      source(
        "_COLORIZE",
        checked(files, "_colorize.py", "15db41bec8e25fd1ba81cf234df2cc7446d0fbc10285fda73186176365efd730"),
      ),
    ),
    threading: generated(
      source(
        "THREADING",
        checked(files, "threading.py", "5323909624ec2165e70b6d31333e4191b63d383d2dc5a7d7d516a3475ea2b7e3"),
      ),
      source(
        "CONTEXTVARS",
        checked(files, "contextvars.py", "cf0d77b49a9cde369bb6fc3e5c3e51658e8878cb9dab64a883b70caa86119007"),
      ),
    ),
    dispatch: generated(
      source("SINGLE_DISPATCH", extract(functools, "def _c3_merge(", "_NOT_FOUND = object()")),
      source(
        "UNWRAP",
        extract(inspect, "def unwrap(", "# -------------------------------------------------- source code extraction"),
      ),
    ),
    dataclasses: generated(
      source(
        "DATACLASSES",
        checked(files, "dataclasses.py", "2dedf70270f45c6a909ae1eac734fcf3ae3f2764bb71a330f4825aca3a79784b"),
      ),
    ),
    opcode: generated(
      source(
        "OPCODE_METADATA",
        checked(files, "_opcode_metadata.py", "d9badc5ab19a66415e230bf8f4299491b2207d584981a92b6e7c447cfa1aeac3"),
      ),
      source(
        "OPCODE_PY",
        checked(files, "opcode.py", "1036d90c917bb27c540ac3205d22896ee747214df1f2682458ab915758e4fdf2"),
      ),
    ),
    dis: generated(
      source("DIS", checked(files, "dis.py", "17d4d9a9195c9ee5aa27a96f3e0871f9363fd501e3a64ef20cb1cc876d7ad553")),
    ),
    functools: generated(
      source(
        "PARTIAL",
        extract(functools, "class _PlaceholderType:", "try:\n    from _functools import partial").replace(
          "    merger = itemgetter(",
          "    if phcount:\n        from operator import itemgetter\n    merger = itemgetter(",
        ) + extract(functools, "class partialmethod:", "# Helper functions"),
      ),
      source("WRAPPERS", extract(functools, "WRAPPER_ASSIGNMENTS = ", "########################")),
      source("ORDERING", extract(functools, "def _gt_from_lt(", "try:")),
      source("CACHED_PROPERTY", extract(functools, "_NOT_FOUND = object()", "def _warn_python_reduce_kwargs(")),
    ),
    inspection: generated(
      source(
        "INSPECTION",
        extract(inspect, "def ismodule(", "def _has_code_flag(") +
          extract(inspect, "def istraceback(", "def isabstract(").replace(
            "    return (isbuiltin(",
            "    import functools\n    return (isbuiltin(",
          ) +
          extract(inspect, "def _getmembers(", "def getmembers_static(") +
          extract(inspect, "def getmro(", "def unwrap(") +
          extract(inspect, "def indentsize(", "def cleandoc(") +
          // Signature and type checks don't need the filesystem modules.
          extract(inspect, "def getfile(", "class ClassFoundException(")
            .replace("    fname = os.path", "    import os, importlib.machinery\n    fname = os.path")
            .replace(
              "    filename = getfile(object)",
              "    import os, importlib.machinery, linecache\n    filename = getfile(object)",
            )
            .replace("    return os.path.normcase", "    import os\n    return os.path.normcase")
            .replace("    for modname, module in sys.modules", "    import os\n    for modname, module in sys.modules"),
      ),
    ),
    introspection: generated(
      source(
        "SIGNAL_PY",
        checked(files, "signal.py", "0363c964c90ac0b3e515de5749205e6e6454051a1211058375d84d91eab6071a"),
      ),
      source("ENUM_CONVERT", extract(enumSource, "    def _convert_(cls,", "    @classmethod")),
      source(
        "KEYWORD",
        checked(files, "keyword.py", "18c2be738c04ad20ad375f6a71db34b3823c7f40b0340f5294d0e89f3c9b093b"),
      ),
      source(
        "REPRLIB",
        checked(files, "reprlib.py", "b04872e10d76252e44eae50cc785eb0fe478491afc4d7f0825a93f82b2eaba5f"),
      ),
      source(
        "SIGNATURES",
        extract(inspect, "def formatannotation(", "def formatannotationrelativeto(") +
          extract(inspect, "def _signature_get_partial(", "def _signature_is_builtin(") +
          extract(inspect, "def _signature_from_function(", "def _descriptor_get(") +
          extract(inspect, "class _void:", "class BufferFlags("),
      ),
    ),
    containers: generated(
      source(
        "TYPED_NAMED_TUPLE",
        extract(typing, "class _LazyAnnotationLib:", "def _type_check(") +
          extract(typing, "def _make_forward_ref(", "def evaluate_forward_ref(") +
          extract(typing, "def _check_generic_specialization(", "def _unpack_args(") +
          extract(typing, "def _is_unpacked_typevartuple(", "def _typevar_subst(") +
          extract(typing, "def _generic_class_getitem(", "def _generic_init_subclass(") +
          extract(typing, "def _caller(", "def _allow_reckless_class_checks(") +
          extract(typing, "def _make_nmtuple(", "def _get_typeddict_qualifiers("),
      ),
      source("NAMED_TUPLE", extract(collections, "def namedtuple(", "########")),
      source(
        "COUNTER",
        extract(collections, "def _count_elements(", "try:") + extract(collections, "class Counter(", "########"),
      ),
      source("CHAIN_MAP", extract(collections, "class ChainMap(", "########")),
      source("USER_STRING", collections.slice(collections.indexOf("class UserString("))),
    ),
    ntpath: generated(
      source(
        "NT_PATH",
        checked(files, "ntpath.py", "42a8e7d4ca3348c1bf2cb336bfcc620136b7cd5ce3b49e32d840f923dad5577f"),
      ),
    ),
    paths: generated(
      source("FSPATH", extract(os, "def _fspath(", "# If there is no C implementation")),
      source("PATH_LIKE", extract(os, "class PathLike(", "if name == 'nt':")),
      source(
        "POSIX_PATH",
        checked(files, "posixpath.py", "8a5bc2b6674e76efe0f507b873a41d746beba466a191153ed18a7580ef6e08e1"),
      ),
      source(
        "GENERIC_PATH",
        checked(files, "genericpath.py", "cdac5a68dd738051e0d66fc81d5947d6a1776248fc6fe862253477608d870ec4"),
      ),
      source("STAT", checked(files, "stat.py", "07217986d9b2172b509dab3578d18ac05ba768b418e1f1e8c90e38a8f7c2b3c6")),
    ),
    annotations: generated(
      source(
        "ANNOTATIONLIB",
        checked(files, "annotationlib.py", "1cce29393714b91e3f71571ffbedacc7f73f11ad26be10701debeb86ec059a32"),
      ),
    ),
    collections: generated(
      source("MAPPING_POP", extract(abc, "    __marker = object()", "    def popitem(self):")),
      source("CHECK_METHODS", extract(abc, "def _check_methods(", "class Hashable(")),
      source(
        "MAPPING_EQUAL",
        extract(
          abc,
          "    def __eq__(self, other):\n        if not isinstance(other, Mapping):",
          "    __reversed__ = None",
        ),
      ),
      source("MAPPING_GET", extract(abc, "    def get(self, key, default=None):", "    def keys(self):")),
      source("MUTABLE_MAPPING_METHODS", extract(abc, "    def popitem(self):", "MutableMapping.register(dict)")),
      source(
        "ENUM_METHODS",
        extract(enumClass, "    def __repr__(self):", "    def __dir__(self):") +
          extract(enumClass, "    @property\n    def name(self):", "class ReprEnum("),
      ),
      source(
        "FUTURE_FEATURES",
        checked(files, "__future__.py", "981d4c398849f9ebcab72300d9c1fe288fd6d7f28957b3b3fa3a493a5836d95c"),
      ),
      source(
        "COPY_MODULE",
        checked(files, "copy.py", "15154fde290d6e65b5007905689a47a9a5a724822c5e06eec35d9ffbb2a3aa69"),
      ),
      source(
        "SUSPENSION_STATES",
        extract(
          inspect,
          "GEN_CREATED = ",
          "# ----------------------------------- asynchronous generator introspection",
        ) + extract(inspect, "AGEN_CREATED = ", "########################"),
      ),
      source("USER_LIST", extract(collections, "class UserList(", "####################")),
      source("USER_DICT", extract(collections, "class UserDict(", "####################")),
      source(
        "CLEANDOC",
        extract(inspect, "def cleandoc(", "def getfile(").replace(
          "    margin = sys.maxsize",
          "    import sys\n    margin = sys.maxsize",
        ),
      ),
    ),
    contextlib: generated(source("CONTEXT_MANAGERS", contexts)),
    warnings: generated(source("WARNING_CODE", warningCode), source("LINE_CACHE", lineCache)),
    binary: generated(
      source("MEMORY_IO", streams),
      source("QUOPRI", quopri),
      source("STRUCT", struct),
      source("OPERATOR", operator),
    ),
    wideUtf: generated(
      ...Object.entries({
        utf_16: "08437559c8d255a5ba1449c1c75beaa62b0834fe4259d161ecf8699381e4c8e1",
        utf_16_be: "3357196f3fa52433326a6626880e34964e00c5570aee50e9a0a0a7c6d86f6e4f",
        utf_16_le: "3aedaf3eb49769282daef1eaedfd4fa1c31fe5eebeff67fe2307c89dc2e2fd80",
        utf_32: "6c235e377e1e277cde5f684cee6f6f8da4c73d153a21891df0cb834f17cd2b6f",
        utf_32_be: "cbba20e1f6d0879c7c4293446c371a9f79e7c90bf3c78a77a9b8fc72b18915dd",
        utf_32_le: "9134b91047d85b442898d59effe23e7e0cf4167ca341ae31119a731dbf880a7b",
      }).map(([name, hash]) => source(name.toUpperCase(), checked(files, `encodings/${name}.py`, hash))),
    ),
    encodings: generated(
      source("UNICODE_ESCAPE", escape),
      source("RAW_UNICODE_ESCAPE", raw),
      ...koi8.map(([variant, text]) => source("KOI8_" + variant.toUpperCase(), text)),
    ),
    pickle: generated(source("PICKLE", pickle.slice(0, split))),
    unpickle: generated(
      source("UNPICKLE", pickle.slice(split)),
      source("COMPAT_PICKLE", compat),
      source("COPYREG", copyreg),
    ),
    files: generated(source("FILE_IO", fileStreams)),
    text: generated(source("TEXT_IO", textStreams)),
  };
}
