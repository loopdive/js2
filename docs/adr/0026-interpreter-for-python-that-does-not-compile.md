# ADR-0026: Python that js2 cannot compile runs in CPython's interpreter

Status: Accepted (Thomas, 2026-12-27: "yes but not silently"; [#10103](../../plan/issues/10103-python-interpreter-fallback.md)).

Changes ADR-0025 (CPython's objects for untyped Python), which left the interpreter out.

## Context

Popular packages use all of Python: metaclasses, `exec`, `inspect`, imports by computed names, most of the library. Of 32
small programs that use one popular package each, js2 compiled none.

## Decision

**A program that js2 refuses becomes a module with CPython's interpreter in it, and the compiler always says that, with the
place and the reason.** `--no-interpreter` refuses such a program as before. What js2 compiles does not change.

| Question | Answer |
| --- | --- |
| Which interpreter | CPython 3.14.6 for WASI, unchanged, with zlib, bzip2 and `_ctypes`: the version, compiler and headers of ADR-0025 |
| What it reaches | Time and random bits, through the imports that js2's programs have. No files, network or environment: `scripts/cpython-interpreter/files.c` answers WASI's calls inside of the module |
| Where its files are | In its memory: Python's library, and each package that the program can import |
| How it starts | The compiler starts it, runs the program's first imports and stores the memory as the module's data (`src/link/stored-memory.ts`). The program goes on from there |
| What is not loaded beforehand | An import that asks for the time or for random bits, one that raises, and the program's own files. They run when the program does |
| Parts of packages in C, C++ and Rust | Built beforehand as shared libraries ([#10120](../../plan/issues/10120-python-extensions.md), NumPy: [#10140](../../plan/issues/10140-python-numpy.md), Rust: [#10148](../../plan/issues/10148-python-rust.md)). The compiler loads them into the interpreter that it runs, and puts their code into the module (`src/link/shared-libraries.ts`) |
| How packages are kept | The module with loaded packages, before the program's own files, under a hash of all that it is made of |

The unit is the whole program. A later step can put compiled functions into it: they would work on the same objects.

## Consequences

Measured 2026-12-27, Node 22, 4 cores at 2.1 GHz.

| | |
| --- | --- |
| Programs that print the same as regular Python | 29 of 32. The other three use `transformers`: with NumPy, `regex` and `tokenizers` built for the interpreter its configuration and its tokenizers work, its models need PyTorch |
| Size of `print("hi")` | 22.2 MB, 5.7 MB with Brotli: the interpreter 1.8 MB, the library most of the rest. With `click` 6.2 MB |
| Start and run of `print("hi")` | 45 ms, with `click` loaded 70 ms |
| `fib(27)`, a sum over a range, a dictionary of texts | 70, 400 and 290 ms; CPython 28, 150 to 220 and 70 to 170 ms |

- A program in the interpreter is about 2.5 times slower than CPython, and far larger than a compiled one. So the report
  matters: it names what to change or what js2 lacks.
- The order of a set of texts is the same in each run, as with `PYTHONHASHSEED=0`.
- Parts of packages that are built for this computer are left out, and the report names them. Many packages do without.
- The interpreter exports what parts in C can call, 0.6 MB of code more (0.3 MB with gzip) that each program holds.
- `print` shows nothing before the program ends, as in js2's other Python programs.

## Alternatives

- **Pyodide**: the same interpreter, but it needs Emscripten's JavaScript, and its memory cannot become a module's data as is.
- **To say nothing**: rejected. Nobody would know why a program is large and slow.
- **To refuse**: remains as the option.
