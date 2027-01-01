// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that evaluated programs can import, written in Python. */
import { RE, RE_CASEFIX } from "../../../../stdlib/generated/python-re.js";
import { RE_PARSER } from "../../../../stdlib/generated/python-re-parser.js";
import { RE_COMPILER, RE_CONSTANTS } from "../../../../stdlib/generated/python-re-compiler.js";
import { FILE_IO } from "../../../../stdlib/generated/python-file-io.js";
import { UNRAISABLE } from "./unraisable.js";
import { SOURCE_IO } from "./source-io.js";
import { SRE } from "./regular-expressions.js";
import { AST } from "../../../../stdlib/generated/python-ast.js";
import { ANNOTATIONLIB } from "../../../../stdlib/generated/python-annotationlib.js";
import { AST_TYPES } from "./ast-types.js";
import { TEMPLATES } from "./templates.js";
import { UNPICKLE, COMPAT_PICKLE, COPYREG } from "../../../../stdlib/generated/python-unpickle.js";
import { PICKLE } from "../../../../stdlib/generated/python-pickle.js";
import {
  KOI8_R,
  KOI8_T,
  KOI8_U,
  UNICODE_ESCAPE,
  RAW_UNICODE_ESCAPE,
} from "../../../../stdlib/generated/python-koi8.js";
import {
  UTF_16,
  UTF_16_BE,
  UTF_16_LE,
  UTF_32,
  UTF_32_BE,
  UTF_32_LE,
} from "../../../../stdlib/generated/python-wide-utf.js";
import { TEXT_IO } from "../../../../stdlib/generated/python-text-io.js";
import { MEMORY_IO, QUOPRI, STRUCT, OPERATOR } from "../../../../stdlib/generated/python-streams.js";
import { pythonFiles, pythonLibrary } from "../../../../stdlib/generated/python-library.js";
import type { SourceFile } from "../program.js";
import type { StagedLibrary } from "../libraries.js";
import { IMP } from "./imp.js";
import { ARRAY, ENUM } from "./pattern-types.js";
import { COLLECTIONS, PUBLIC_ABC } from "./collections.js";
import { IMPORTLIB, SYSCONFIG, WASI_BUILD } from "../../../../stdlib/generated/python-platform.js";
import {
  LOGGING,
  TRACEBACK,
  TEXTWRAP,
  CODEOP,
  TOKENIZE,
  TOKEN,
  _COLORIZE,
} from "../../../../stdlib/generated/python-logging.js";
import { THREADING, CONTEXTVARS } from "../../../../stdlib/generated/python-threading.js";
import { AT_EXIT } from "./atexit.js";
import { THREAD } from "./thread.js";
import { CONTEXT_VARS } from "./contextvars.js";
import { WEAK_SET } from "./weak-set.js";
import { DATACLASSES } from "../../../../stdlib/generated/python-dataclasses.js";
import {
  BOOTSTRAP,
  EXTERNAL,
  MACHINERY,
  IMPORT_UTIL,
  IMPORT_ABC,
} from "../../../../stdlib/generated/python-imports.js";
import { LOCALE, SUBPROCESS, SELECTORS } from "../../../../stdlib/generated/python-processes.js";
import { SOCKET } from "../../../../stdlib/generated/python-socket.js";
import { SOCKET_CORE } from "./socket.js";
import { SELECT } from "./select.js";
import { OPCODE } from "./opcode.js";
import { SIGNAL } from "./signal.js";
import { SIGNAL_PY, KEYWORD, REPRLIB } from "../../../../stdlib/generated/python-introspection.js";
import { OPCODE_METADATA, OPCODE_PY } from "../../../../stdlib/generated/python-opcode-tables.js";
import { DIS } from "../../../../stdlib/generated/python-dis.js";
import { NT_PATH } from "../../../../stdlib/generated/python-ntpath.js";
import { POSIX_PATH, GENERIC_PATH, STAT } from "../../../../stdlib/generated/python-paths.js";
import { ERRNO } from "./errno.js";
import { IPADDRESS } from "../../../../stdlib/generated/python-ipaddress.js";
import { EXCEPTIONS } from "./exceptions.js";
import { OS, POSIX } from "./posix.js";
import { RANDOM } from "./random.js";
import { CLOCKS, TIME } from "./time.js";
import { STRUCT_TYPES } from "./struct.js";
import { LINECACHE, WARNINGS } from "./warnings.js";
import { CONTEXT_MANAGERS } from "../../../../stdlib/generated/python-contextlib.js";
import { FUTURE_FEATURES } from "../../../../stdlib/generated/python-collections.js";
import { BINASCII } from "./binascii.js";
import { NUMBERS, TOOLS } from "./tools.js";
import { TYPING } from "./typing.js";

/** These extensions may be absent from the guest. Explicit sources and native bindings take precedence. */
export const OPTIONAL_MODULES: ReadonlySet<string> = new Set([
  "_testinternalcapi",
  "_abc",
  "msvcrt",
  "nt",
  "pwd",
  "_winapi",
  "fcntl",
  "readline",
  "_posixsubprocess",
  "_asyncio",
  "_bisect",
  "_heapq",
  "_pickle",
  "_testcapi",
  "_stat",
]);

/** Constants used by the bundled codecs and streams on our 32-bit WASI target. */
const SYS = `
class _Stream:
    encoding = "utf-8"
    def isatty(self):
        return False

class _Input(_Stream):
    name = "<stdin>"
    mode = "r"
    def fileno(self):
        return 0
    def readable(self):
        return True
    def writable(self):
        return False

class _Output(_Stream):
    def fileno(self):
        return 1
    def write(self, text, /):
        if not isinstance(text, str):
            raise TypeError("write() argument must be str")
        print(text, end="", file=self)
        return len(text)
    def flush(self):
        pass
stdin = __stdin__ = _Input()
stdout = __stdout__ = _Output()
def displayhook(value, /):
    if value is not None:
        import builtins
        builtins._ = None
        stdout.write(repr(value))
        stdout.write("\\n")
        builtins._ = value
__displayhook__ = displayhook
stderr = None
def excepthook(exc_type, exc_value, tb, /):
    import traceback
    traceback.print_exception(exc_type, exc_value, tb)
__excepthook__ = excepthook
${UNRAISABLE}
byteorder = "little"
platform = "wasi"
def getrecursionlimit(): return 1000
def getfilesystemencoding(): return "utf-8"
def getfilesystemencodeerrors(): return "surrogateescape"
# CPython language and ABI targeted by the standalone frontend.
class _Version(tuple):
    __slots__=()
    @property
    def major(self): return self[0]
    @property
    def minor(self): return self[1]
    @property
    def micro(self): return self[2]
    @property
    def releaselevel(self): return self[3]
    @property
    def serial(self): return self[4]
version_info = _Version((3,14,6,"final",0))
version = "3.14.6 (js2, wasm32-wasi)"
hexversion = 51250928
api_version = 1013
class _Implementation:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)
    name = "js2"
    _multiarch = "wasm32-wasi"
    version = version_info
    hexversion = 51250928
    cache_tag = None
    supports_isolated_interpreters = False
implementation = _Implementation()
abiflags = executable = _base_executable = ""
_home = None
platlibdir = "lib"
_stdlib_dir = "/python/lib/python3.14"
path = ["/program","/packages",_stdlib_dir]
argv = [""]
meta_path = []
float_repr_style = "short"
def __getattr__(name):
    global monitoring
    if name == "monitoring":
        import _staged
        monitoring = _staged.monitoring()
        return monitoring
    assert name in ("winver","getwindowsversion","tracebacklimit","gettotalrefcount","getobjects","getandroidapilevel"), f"sys.{name} is not supported"
    raise AttributeError(f"module 'sys' has no attribute '{name}'")
prefix = base_prefix = exec_prefix = base_exec_prefix = "/python"
maxunicode = 0x10ffff
_hooks = []
def audit(event, *args):
    for hook in _hooks:
        hook(event, args)

def addaudithook(hook):
    try:
        audit("sys.addaudithook")
    except RuntimeError:
        return
    _hooks.append(hook)

maxsize = 2147483647
class float_info:
    __slots__ = ()
    max = 1.7976931348623157e308
    max_exp = 1024
    max_10_exp = 308
    min = 2.2250738585072014e-308
    min_exp = -1021
    min_10_exp = -307
    dig = 15
    mant_dig = 53
    epsilon = 2.220446049250313e-16
    radix = 2
    rounds = 1
float_info = float_info()
class flags:
    __slots__ = ()
    debug = inspect = interactive = optimize = 0
    dont_write_bytecode = no_user_site = ignore_environment = isolated = 1
    no_site = verbose = bytes_warning = quiet = hash_randomization = 0
    safe_path = True
    thread_inherit_context = 0
    context_aware_warnings = False
    dev_mode = False
    utf8_mode = 1
    warn_default_encoding = 0
    int_max_str_digits = 4300
flags = flags()
# This target compiles ahead of time, with no free-threaded or JIT build.
class _Jit:
    __slots__ = ()
    def is_available(self): return False
    def is_enabled(self): return False
    def is_active(self): return False
_jit = _Jit()
def _is_gil_enabled(): return True
class hash_info:
    __slots__ = ()
    width = hash_bits = 32
    modulus = 2147483647
    inf = 314159
    nan = cutoff = 0
    imag = 1000003
    algorithm = "fnv"
    seed_bits = 64
hash_info = hash_info()
class thread_info:
    __slots__ = ()
    name = "pthread-stubs"
    lock = "mutex+cond"
    version = None
thread_info = thread_info()
class int_info:
    __slots__ = ()
    bits_per_digit = 30
    sizeof_digit = 4
    default_max_str_digits = 4300
    str_digits_check_threshold = 640
int_info = int_info()
`;

export const STANDARD: StagedLibrary = {
  modules: new Map([
    ["builtins", EXCEPTIONS],
    [
      "_statistics",
      '"""Accelerators for the statistics module."""\nfrom _staged import statistics_normal as _bind\n_normal_dist_inv_cdf = _bind()\ndel _bind\n',
    ],
    ["sys", SYS],
    ["select", SELECT],
    ["_weakrefset", WEAK_SET],
    ["collections", COLLECTIONS],
    ["enum", ENUM],
    ["colorsys", pythonLibrary("colorsys")!],
    ["collections.abc", PUBLIC_ABC],
    ["errno", ERRNO],
    ["_signal", SIGNAL],
    ["time", TIME],
    ["_template", TEMPLATES],
    ["typing", TYPING],
    ["typing_extensions", TYPING],
    ...TOOLS,
    ["os", OS],
    ["posix", POSIX],
    ...RANDOM,
  ]),
  kernels: [CLOCKS],
};

/** Let a supplied numbers.py provide the full ABC hierarchy. Standalone programs
 * without a standard library still have the built-in numeric predicates. */
const numericPredicates = { name: "numbers.py", text: NUMBERS };
export const defaultSource = (name: string): SourceFile | undefined =>
  name === "numbers" ? numericPredicates : ORIGINALS.get(name);

/** The remaining bundled sources run as user Python so their exceptions reach their callers. */
export const ORIGINALS: ReadonlyMap<string, SourceFile> = new Map<string, SourceFile>([
  ["__future__", { name: "__future__.py", text: FUTURE_FEATURES }],
  ["contextlib", { name: "contextlib.py", text: CONTEXT_MANAGERS }],
  ["re", { name: "re/__init__.py", text: RE }],
  ["re._casefix", { name: "re/_casefix.py", text: RE_CASEFIX }],
  ["re._parser", { name: "re/_parser.py", text: RE_PARSER }],
  ["re._compiler", { name: "re/_compiler.py", text: RE_COMPILER }],
  ["re._constants", { name: "re/_constants.py", text: RE_CONSTANTS }],
  ["socket", { name: "socket.py", text: SOCKET }],
  ["_socket", { name: "_socket.py", text: SOCKET_CORE }],
  ["array", { name: "array.py", text: ARRAY }],
  ["binascii", { name: "binascii.py", text: BINASCII }],
  ["_opcode", { name: "_opcode.py", text: OPCODE }],
  ["_opcode_metadata", { name: "_opcode_metadata.py", text: OPCODE_METADATA }],
  ["opcode", { name: "opcode.py", text: OPCODE_PY }],
  ["dis", { name: "dis.py", text: DIS }],
  ["_sre", { name: "_sre.py", text: SRE }],
  ["_ast", { name: "_ast.py", text: AST_TYPES }],
  ["ast", { name: "ast.py", text: AST }],
  ["sysconfig", { name: "sysconfig/__init__.py", text: SYSCONFIG }],
  ["_sysconfigdata__wasi_wasm32-wasi", { name: "_sysconfigdata__wasi_wasm32-wasi.py", text: WASI_BUILD }],
  ["_imp", { name: "_imp.py", text: IMP }],
  ["importlib.machinery", { name: "importlib/machinery.py", text: MACHINERY }],
  ["importlib.util", { name: "importlib/util.py", text: IMPORT_UTIL }],
  ["importlib._abc", { name: "importlib/_abc.py", text: IMPORT_ABC }],
  ["importlib", { name: "importlib/__init__.py", text: IMPORTLIB }],
  [
    "_frozen_importlib",
    {
      name: "_frozen_importlib.py",
      text: "import sys, _imp\nfrom builtins import __import__\nfrom _staged import _find_and_load\n" + BOOTSTRAP,
    },
  ],
  [
    "_frozen_importlib_external",
    {
      name: "_frozen_importlib_external.py",
      text:
        EXTERNAL + "\nimport _frozen_importlib as _bootstrap\n_bootstrap._bootstrap_external = sys.modules[__name__]\n",
    },
  ],
  ["atexit", { name: "atexit.py", text: AT_EXIT }],
  ["_thread", { name: "_thread.py", text: THREAD }],
  ["logging", { name: "logging/__init__.py", text: LOGGING }],
  ["traceback", { name: "traceback.py", text: TRACEBACK }],
  ["textwrap", { name: "textwrap.py", text: TEXTWRAP }],
  ["codeop", { name: "codeop.py", text: CODEOP }],
  ["tokenize", { name: "tokenize.py", text: TOKENIZE }],
  ["token", { name: "token.py", text: TOKEN }],
  ["_colorize", { name: "_colorize.py", text: _COLORIZE }],
  ["locale", { name: "locale.py", text: LOCALE }],
  ["selectors", { name: "selectors.py", text: SELECTORS }],
  ["subprocess", { name: "subprocess.py", text: SUBPROCESS }],
  ["threading", { name: "threading.py", text: THREADING }],
  ["_contextvars", { name: "_contextvars.py", text: CONTEXT_VARS }],
  ["contextvars", { name: "contextvars.py", text: CONTEXTVARS }],
  ["dataclasses", { name: "dataclasses.py", text: DATACLASSES }],
  ["signal", { name: "signal.py", text: SIGNAL_PY }],
  ["keyword", { name: "keyword.py", text: KEYWORD }],
  ["reprlib", { name: "reprlib.py", text: REPRLIB }],
  ["genericpath", { name: "genericpath.py", text: GENERIC_PATH }],
  ["posixpath", { name: "posixpath.py", text: POSIX_PATH }],
  ["ntpath", { name: "ntpath.py", text: NT_PATH }],
  ["stat", { name: "stat.py", text: STAT }],
  ["annotationlib", { name: "annotationlib.py", text: ANNOTATIONLIB }],
  ["linecache", { name: "linecache.py", text: LINECACHE }],
  ["warnings", { name: "warnings.py", text: WARNINGS }],
  ["encodings.unicode_escape", { name: "encodings/unicode_escape.py", text: UNICODE_ESCAPE }],
  ["encodings.raw_unicode_escape", { name: "encodings/raw_unicode_escape.py", text: RAW_UNICODE_ESCAPE }],
  ["encodings.utf_16", { name: "encodings/utf_16.py", text: UTF_16 }],
  ["encodings.utf_16_be", { name: "encodings/utf_16_be.py", text: UTF_16_BE }],
  ["encodings.utf_16_le", { name: "encodings/utf_16_le.py", text: UTF_16_LE }],
  ["encodings.utf_32", { name: "encodings/utf_32.py", text: UTF_32 }],
  ["encodings.utf_32_be", { name: "encodings/utf_32_be.py", text: UTF_32_BE }],
  ["encodings.utf_32_le", { name: "encodings/utf_32_le.py", text: UTF_32_LE }],
  ["encodings.koi8_r", { name: "encodings/koi8_r.py", text: KOI8_R }],
  ["encodings.koi8_u", { name: "encodings/koi8_u.py", text: KOI8_U }],
  ["encodings.koi8_t", { name: "encodings/koi8_t.py", text: KOI8_T }],
  ["_pyio", { name: "_pyio.py", text: MEMORY_IO + "\n" + TEXT_IO + "\n" + FILE_IO + SOURCE_IO }],
  [
    "io",
    {
      name: "io.py",
      text: "from _pyio import DEFAULT_BUFFER_SIZE, SEEK_SET, SEEK_CUR, SEEK_END, IOBase, RawIOBase, BufferedIOBase, FileIO, BufferedReader, BufferedWriter, BufferedRandom, BufferedRWPair, BytesIO, TextIOBase, TextIOWrapper, IncrementalNewlineDecoder, StringIO, UnsupportedOperation\nfrom builtins import open\n",
    },
  ],
  ["_struct", { name: "_struct.py", text: STRUCT_TYPES }],
  ["pickle", { name: "pickle.py", text: PICKLE + UNPICKLE }],
  ["copyreg", { name: "copyreg.py", text: COPYREG }],
  ["_compat_pickle", { name: "_compat_pickle.py", text: COMPAT_PICKLE }],
  [
    "_operator",
    {
      name: "_operator.py",
      text: '__doc__="Operator helpers."\nimport _staged\ndef index(a, /): return _staged.index(a)\n',
    },
  ],
  ["operator", { name: "operator.py", text: OPERATOR }],
  ["ipaddress", { name: "ipaddress.py", text: IPADDRESS }],
  ["struct", { name: "struct.py", text: STRUCT }],
  ["quopri", { name: "quopri.py", text: QUOPRI }],
  ...[...pythonFiles]
    .filter(([module]) => !STANDARD.modules.has(module))
    .map(([module, name]) => [module, { name, text: pythonLibrary(module)! }] as const),
]);
