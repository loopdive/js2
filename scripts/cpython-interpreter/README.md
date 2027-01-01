# CPython with its interpreter

`build.sh <work folder>` writes `third_party/cpython/interpreter.wasm` and `interpreter-library.json.br`. It downloads the
sources of CPython 3.14.6, SQLite, zlib, bzip2, XZ Utils, Zstandard, OpenSSL and libffi plus the WASI SDK
into the work folder. The build needs a host C compiler (`cc`), `python3.14`, Perl and Node on the PATH. For the interpreter design see
[ADR-0026](../../docs/adr/0026-interpreter-for-python-that-does-not-compile.md).

The package includes the [tzdata 2026.6 wheel](https://pypi.org/project/tzdata/2026.6/)
(IANA 2026f). The packer checks its SHA-256 digest even when reusing the cached
wheel. CPython's `zoneinfo` reads the original TZif resources offline via
`importlib.resources`. A project's installed packages still precede the bundled
library on the import path. This provides named zones independently of the
C library's local time settings.

The build compiles the host tool `zic` from the same IANA release as
the guest C code. It reads the wheel's `tzdata.zi` with `-b fat` to install
both transition tables in the guest's `/usr/share/zoneinfo`. This lets
older readers use the 32-bit table, empty in the wheel's slim files.
Python's default lookup keeps using the wheel, since changing the table
layout can change how `ZoneInfo` infers DST and repeated local times.
Programs can select the system copy via `zoneinfo.reset_tzpath`.

The build verifies [IANA tzcode 2026f](https://data.iana.org/time-zones/releases/tzcode2026f.tar.gz)
and links its local time functions into the guest. With no `TZ` the guest
uses UTC. After `time.tzset()`, POSIX rules and names such as
`Australia/Lord_Howe` work in `time.localtime`, `time.mktime` and
`datetime.fromtimestamp`. Named zones use the bundled TZif files.
In the temporary copy of `localtime.c`, the build takes the weekday
modulo seven before narrowing to `int`. POSIX rules repeat in 400-year
cycles from the lower limit of 64-bit `time_t`, where the intermediate
day count can overflow a 32-bit field even for current dates.

CPython 3.14.6 froze its zoneinfo fixtures at IANA 2020a. For a separate
build with those historical rules, set `JS2_TZDATA_VERSION=2020.1` when
running the build script. This selects the matching release of the complete
wheel for every program in that build. Keep the default for normal use.
Report the version with each result. A test failure caused by later changes
to historic rules remains visible with the current database.

CPython's built-in docstrings include the signatures that `inspect.signature`
uses for C functions. Both builds keep them. The packaged library includes the
original `pydoc_data` help topics, module links and stylesheet. For example,
`help("yield")` can display the language reference without network access.
The compiler also installs bytecode for the sources of loaded frozen modules.
This lets `pydoc.synopsis` read a module's summary from the standard cache
when Python reloads the module from disk. Runtime writes stay disabled for
the packaged library.

The build reads the signatures of the C API from a temporary Wasm link of libpython using Node's
`--experimental-wasm-type-reflection`. It never executes that module. The final interpreter has a sorted index of
the guest's CPython functions and data for `ctypes.pythonapi`. No host libraries are available. Declare argument
and return types as on CPython, using the guest's 32-bit pointer and long sizes. The bridge handles scalar signatures
from the archive. Clang identifies variadic functions declared by `Python.h` so they receive an argument block even
when it is empty. The build sets `FUNCFLAG_PYTHONAPI` in a temporary copy of CPython's `callproc.c` to keep the GIL
and propagate Python exceptions through `CDLL(None)` too. The original source tree and tests stay unchanged by this step.
The Wasm call bridge passes multi-field structures in private copies and returns them through a result address.
A 128-bit `long double` argument occupies two 64-bit slots. Guest C can hold 16 simultaneous Python callbacks,
including destructors. Keep their Python objects alive while C needs them. The bridge checks supported shapes
against the Wasm table. As in CPython, invalid addresses and incorrect pointer declarations are unsafe.

CPython's original `Modules/_lzmamodule.c` and `Modules/_zstd` provide the built-in modules for `lzma` and
`compression.zstd`. The build verifies the SHA-256 digests of the XZ Utils and Zstandard sources and compiles
the single-threaded libraries for WASI. Zstandard includes dictionary training. Parallel compression and
the optional decoders for pre-1.0 Zstandard frames are disabled.

CPython's original `Modules/_hashopenssl.c` provides `_hashlib` for `hashlib` and `hmac`, including
`pbkdf2_hmac` and `scrypt`. The build verifies the OpenSSL 3.5.7 source with the SHA-256 digest from
[CPython's installer](https://github.com/python/cpython/blob/v3.14.6/Mac/BuildScript/build-installer.py).
It links libcrypto and libssl statically. WASI supplies locks and thread-local storage. The guest has no worker
pool, locked pages, dynamic providers or host configuration files. Entropy comes through
`getentropy` and the existing host random service. A missing random word returns an I/O error.

CPython's original `Modules/socketmodule.c` uses private IPv4 loopback sockets. Subinterpreters
in the same WASI guest share its TCP listeners, UDP ports and bounded buffers.
Bind to `127.0.0.1` or the guest wildcard.
`localhost` names the guest. The resolver accepts numeric IPv4 addresses and the HTTP and HTTPS
service names. Connections and datagrams can reach only that guest's loopback range. There is no
host DNS lookup, host socket, external network access or IPv6 transport.

TCP uses one pipe buffer in each direction and preserves the other direction on half-close.
Data reaches the peer's buffer immediately, so positive linger needs no extra delay. Enabling
`SO_LINGER` with a zero timeout resets the connection after the peer drains queued bytes.
UDP keeps each message and its sender together. The guest has no out-of-band transport.
`select` validates all descriptor sets and returns an empty exceptional set.
A closed descriptor produces `POLLNVAL` in `poll` and `EBADF` in `select`.

CPython's `Modules/_ssl.c` supports both `ssl.MemoryBIO` and TLS streams. OpenSSL is built with
`no-sock`. The build redirects its one `SSL_set_fd` call to `ssl-fd.h`, which uses OpenSSL's
non-owning descriptor BIO with guest reads and writes. A failed synchronous connection is final.
Before retrying a blocking operation, CPython's `PySSL_select` checks the current descriptor flags
because `os.set_blocking` on a duplicate can leave the socket object's timeout unchanged.
The guest cannot access the host trust store. Supply trusted certificates to a verifying context
with `load_verify_locations` or `create_default_context(cadata=...)`.

The build compiles CPython's original `_interpreters`, `_interpqueues` and `_interpchannels` modules.
`concurrent.interpreters.create()` gives a program a separate Python namespace and module state.
Use `Interpreter.exec()` or `Interpreter.call()` to run code synchronously, exchange values through
`create_queue()` and close the interpreter when finished. Queues and channels support nonblocking
operations. The guest filesystem and descriptors belong to the process and remain shared.
Subinterpreters share the same security boundary.

The bundled interpreter and the `--test-modules` build run one thread. In both, `pthread_create`
returns `ENOSYS`, extensions see no `Py_CAN_START_THREADS` and Python reports
`sys.thread_info.name == "pthread-stubs"`. WASI SDK 29 still provides locks and thread-local keys.
A blocking operation that needs a peer on another thread returns `EDEADLK` in these builds.
Use nonblocking endpoints and `select` to drive both peers on the same thread.

`build.sh <work folder> --threads` builds an interpreter with shared memory, pthreads and
the [Wasm test libraries](test-modules.txt) in `<work folder>/threaded`. It keeps its own build cache.
The C extensions use the same pthread target and obtain errno through the reactor's
libc accessor. Each file retains all of its CPython initializers, including aliases.
The descriptor lock protects each readiness check and registration for wakeup.
Blocking operations release the lock while waiting. Poll rechecks every descriptor after
a change and keeps the original deadline. A transfer already in progress retains its open
file description across close or `dup2`. Poll, accept and datagram receive detect descriptor
reuse. Nonblocking calls return `EAGAIN` in all builds.

The private filesystem reports packaged files as read-only (0444), implicit directories as
searchable (0555) and `/dev/null` as readable and writable (0666). Both path and descriptor forms of stat
report these bits. This lets `py_compile` preserve read permission on a bytecode copy under `/tmp`.
Temporary files and directories keep their own inode modes.

Guest files and directories under `/tmp` support CPython's `os.*xattr` functions.
The guest stores `user.*` and `trusted.*` as private byte strings. Neither namespace
grants host privileges. Names use up to 255 bytes. Values and the list of names
each have a 64 KiB limit. Hard links share attributes and a descriptor keeps them
alive after unlink. The owner read and write bits govern value access. A lookup
with `follow_symlinks=False` addresses the link itself. Packaged files have no
attributes and remain read-only. Anonymous streams reject attribute operations.

The build checks the SQLite archive against its pinned SHA3-256 digest and compiles CPython's original
`Modules/_sqlite` sources. Databases live in memory or in guest files under `/tmp`. SQLite's Unix VFS coordinates
connections by inode. The guest has one process and shares no files with other processes. The build supports
rollback journals, serialization, FTS4, FTS5 and RTree. WAL and loadable SQLite extensions are disabled.

The guest builds CPython's original `Modules/grpmodule.c`. Its group database
contains `guest` (1000) for the process, private files and streams, and `root` (0)
for read-only packaged objects. Paths and file descriptors use the same group
lookup. Following a symbolic link reports the target's group. The guest has
no host accounts, supplementary memberships, user lookup or group changes.

CPython's `os.pipe()` and `os.pipe2(flags)` create two guest descriptors sharing a 64 KiB FIFO.
`O_NONBLOCK` applies to both ends before they become visible to other threads.
The WASI SDK defines `O_CLOEXEC` as zero because guest descriptors cannot be inherited.
Other flag bits raise `EINVAL`. Writes of up to
4096 bytes are atomic. Duplicates share blocking flags and keep their end open. An empty
pipe reports EOF only after its last writer closes. WASI polling can report queued data,
remaining space and hangup. No host pipe is opened. CPython's vector I/O functions are enabled here
because both the file and pipe implementations support multiple buffers in one request.

`os.listdir(fd)` and `os.scandir(fd)` enumerate a guest directory through SDK 29's
`fdopendir` and the guest's `fd_readdir`. CPython duplicates the descriptor, so
closing the iterator leaves the caller's handle open. This also enables
`os.fwalk` and the descriptor-based implementation of `shutil.rmtree`.

Named pipes created with `os.mkfifo(path, mode, dir_fd=...)` use the same buffer,
polling and transfer code. Names, links and modes belong to the private filesystem.
Independent opens join the live channel on that inode. Unlinking the name leaves open
ends usable. Closing the last description drops any buffered data. A nonblocking
write-only open requires a reader (`ENXIO`). A blocking open can wait for a peer
with `--threads`. With one thread an impossible wait returns `EDEADLK`.

The guest builds CPython's `Modules/fcntlmodule.c`. The build passes typed arguments and
buffer lengths to the guest instead of treating Python integers as pointers. `F_DUPFD`
and `F_DUPFD_CLOEXEC` share the file offset and status flags. All descriptors stay
close-on-exec. Clearing that flag is unsupported. `flock` belongs to an open file
description. It conflicts with separate opens of the same inode, including hard links.
The final close releases the lock. A blocking conflict without threads reports
`EDEADLK`. POSIX record locks (`lockf` and `F_*LK`) belong to the single guest
process, so its own valid ranges never conflict. No lock reaches the host.

Pipes initially hold 64 KiB. `F_SETPIPE_SZ` changes the writable limit in powers of two
from 4 to 64 KiB without moving buffered data. Shrinking below the queued length fails.
The WASI SDK's `FIONBIO` and `FIONREAD` requests take an integer buffer. The latter
reports remaining file bytes, queued pipe or stream bytes, or the next datagram size.
Terminal controls and process inheritance are unavailable.

The guest builds CPython's original `Modules/mmapmodule.c`. Anonymous and private
maps have independent memory. Shared views of a file use ordinary guest storage
outside the mapped ranges. Inside a range all file descriptors and contained
views see the same bytes. Flush and final close write changes back a page at
a time. If allocation fails on final close, the affected range remains part of
the inode until truncation or deletion. Unlinking or closing a descriptor does
not invalidate live views.

Linear memory cannot alias two arbitrary virtual addresses. Partially overlapping
shared ranges that would require moving a live view fail with `EBUSY`. The same
restriction applies to resizing a shared range while another view exists.
Only this module defers the file size change until the new storage is available.
CPython still enforces the usual buffer and access rules. Executable mappings
are denied. No host files, processes or executable memory are involved.

| File | |
| --- | --- |
| `program.c` | what the compiler and the program's host call |
| `files.c`, `tree.c` | WASI's functions for files: those of the compiler, and temporary ones in `/tmp` that the program writes |
| `paths.c` | resolves up to 40 symbolic links per lookup, relative to their parent or to the guest root. Temporary names can contain raw bytes. The compiler exchanges paths as UTF-8. |
| `streams.c`, `streams.h` | guest descriptor locking, wakeups and descriptor reuse tracking |
| `file-control.sh`, `file-control.c` | adapt the original fcntl module and manage guest locks |
| `pipes.c` | anonymous and named pipes shared by guest descriptors, including across subinterpreters |
| `xattr.c`, `xattr.h` | extended attributes for CPython and guest C extensions |
| `modes.c` | creation masks and file permissions for the single guest user |
| `mappings.c` | anonymous memory, independent copies and shared mappings of guest file ranges |
| `copy-range.c` | positioned copies between regular guest files, with the same sparse and mapped contents as reads and writes |
| `storage.c` | contiguous bytecode and file prefixes, with 4 KiB pages for distant writes and zero reads across holes |
| `sqlite.c` | SQLite build options and the Unix VFS record locks for the private filesystem |
| `system.c` | the rest of WASI: the time and random bits from the host, and what does not exist here |
| `rust-calls.c` | WASI under the names by which Rust calls it |
| `api.mjs`, `symbols.c` | derive the indirect calls and resolve C API addresses inside the guest |
| `foreign-calls.c`, `ffi-closures.c` | convert libffi values for `_ctypes` and manage Python callbacks |
| `calls.s` | calls a function of a package with as many arguments as it takes |
| `library.mjs` | packs `Lib/` and the guest's `_sysconfigdata` module |
| `build_settings.py` | reads the WASI Makefile and `pyconfig.h` for packages and the interpreter |
| `extension.py` | builds a package with parts in C, C++ or Rust |
| `compiler.sh`, `exceptions.c` | clang as the build of a package calls it, and what C++ needs of its runtime |

Use a fresh work folder after changing compiler flags. The build rejects older caches that
omit built-in docstrings or embed absolute source paths in CPython's objects.

Pass `--test-modules` after the work folder to build the interpreter and
CPython's C test extensions in `<work folder>/test-modules`. This mode
leaves the production files in `third_party/cpython` untouched. See the
[CPython test runner](../../tests/dogfood/cpython/README.md) for a complete example.

## Caching modules created at run time

The default build starts with `sys.dont_write_bytecode` set to true.
To let CPython cache imports from writable guest directories such as
`/tmp`, set `JS2_PYTHON_WRITE_BYTECODE=1` when running `build.sh`.
Set it to `0` or leave it unset for the default. The build always
recompiles the startup code, even when it reuses libpython.

The setting applies to all programs in that build. CPython uses its
normal `__pycache__` files and checks them against the source when it
reloads a module. Packaged files remain read-only. The cache under
`/tmp` lasts for one program invocation. The compiler's package cache
is independent of this setting.

## Packages with parts in C, C++ or Rust

Once `build.sh` has run, this builds a package from its source at PyPI for the interpreter, with the package's own build
(setuptools, Meson, maturin), and unpacks it into the folder, from which js2 takes it (`scripts/run-python.mts --packages <folder>`):

```
python3.14 extension.py <work folder> regex==2026.12.28 <folder>
python3.14 extension.py <work folder> tokenizers==0.23.3 <folder>
python3.14 extension.py <work folder> numpy==2.5.5 <folder> -Csetup-args=-Ddisable-optimization=true
```

The compiler installs each linked extension as a read-only guest file under `/packages` or `/program`.
CPython's normal file finder and `ExtensionFileLoader` choose the module and its initializer. The interpreter
accepts the platform suffix, `.abi3.so` and tagless `.so` files containing Wasm libraries. Each original
image stays readable at `__file__`, in addition to the code linked into the program. This increases the
size of programs with extensions. There is no second copy for an alias or another initializer in the same file.

The guest resolves `dlopen` by file identity. A symlink works. A copy has no linked code. A handle exposes
that library's public C functions and relocated data. Python initializers still require `() -> i32`.
Opening the program exposes the guest Python API and scalar functions from the guest math library.

For a C file that accepts Python callbacks, export the entry points with default visibility and run
`bash scripts/cpython-interpreter/ctypes-library.sh "$work" example.so example.c`. For a threaded guest
add `--threads` just before the source file. This single-source build records Clang's function-pointer
parameters in a Wasm custom section. Without those declarations a pointer stays opaque. Do not pass
callbacks to unannotated libraries. Supported callbacks include unary integer and double functions,
two-pointer comparisons, five integer or double arguments and a multi-field struct passed to a void
function. An unsupported annotated callback raises `TypeError` before entering C.

NumPy takes about 3 minutes; the option leaves out its code for the vector instructions of processors. A part is a
[shared library](https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md) under CPython's name for it,
such as `_regex.cpython-314-wasm32-wasi.so`. Python's functions and the C library come from the interpreter, which exports
them for this; a library in C++ has what it uses of the C++ library in itself. An exception that is thrown in C++ ends the
program with a message, also where the package would catch it: wasi-sdk 29 has no runtime for them.

Rust needs `rustup toolchain install stable --component rust-src`: Rust's own library is compiled with each package, because
the one that comes with Rust cannot be a part of a shared library. A panic ends the program with its message. There are no
threads; pools such as rayon's work on the one that there is.
