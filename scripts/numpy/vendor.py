"""Take the parts of NumPy that js2 compiles out of NumPy's source distribution, into third_party/numpy.

    python3.13 scripts/numpy/vendor.py <the unpacked numpy-2.5.3.tar.gz of pypi.org>

It needs clang, the headers of the Python that runs it, and the same NumPy installed there, for the headers that NumPy's
build makes. Nothing of NumPy is changed: its templates are expanded with its own script and preprocessed for a 32-bit
Wasm machine, and of the result what WANTED_* names is kept, with all that it uses. Python functions are copied as they
are, without their documentation.
"""

import ast
import os
import pathlib
import re
import shutil
import subprocess
import sys
import sysconfig
import tempfile

from extract_c import extracted

VERSION = "2.5.3"
TARGET = pathlib.Path(__file__).parents[2] / "third_party" / "numpy"
CORE = "numpy/_core/src"

NUMBERS = ("BOOL", "LONGLONG", "DOUBLE")
# Without those that NumPy writes in C++, such as sin and logical_and: kernels.ts has them.
WANTED_LOOPS = [
    *(f"{t}_{name}" for name in "equal not_equal less less_equal greater greater_equal matmul".split() for t in NUMBERS),
    *(
        f"{t}_{name}"
        for name in "add subtract multiply divide negative positive absolute sign square remainder power maximum minimum "
        "logical_and logical_or logical_xor logical_not argmax argmin".split()
        for t in NUMBERS[1:]
    ),
    "BOOL_argmax",
    *(f"LONGLONG_{name}" for name in "bitwise_and bitwise_or bitwise_xor invert left_shift right_shift gcd lcm".split()),
    *(
        f"DOUBLE_{name}"
        for name in "sqrt cbrt exp exp2 expm1 log log2 log10 log1p tan arcsin arccos arctan arctan2 sinh cosh "
        "arcsinh arccosh arctanh floor ceil trunc rint floor_divide reciprocal fmax fmin "
        "copysign".split()
    ),
]
LOOPS = {
    "umath": "loops loops_arithm_fp.dispatch loops_arithmetic.dispatch loops_autovec.dispatch loops_comparison.dispatch "
    "loops_exponent_log.dispatch loops_minmax.dispatch loops_modulo.dispatch loops_umath_fp.dispatch "
    "loops_unary.dispatch loops_unary_fp.dispatch matmul",
    "multiarray": "argfunc.dispatch",
}
WANTED_TEXT = ["Dragon4_PrintFloat_IEEE_binary64", "Dragon4_Options"]
# The sources of random numbers, and what they are drawn from: for Generator, and for RandomState with its older ways.
RANDOM = [f"distributions/{name}" for name in "distributions logfactorial random_hypergeometric".split()]
RANDOM += ["legacy/legacy-distributions", "mt19937/mt19937"]
WANTED_RANDOM = [
    *(f"random_standard_{name}" for name in "uniform_fill exponential_fill normal_fill gamma cauchy t".split()),
    *(
        f"random_{name}"
        for name in "interval bounded_uint64 bounded_uint64_fill bounded_bool_fill uniform normal exponential gamma beta f chisquare "
        "noncentral_chisquare noncentral_f vonmises pareto weibull power laplace gumbel logistic lognormal rayleigh wald "
        "triangular poisson binomial negative_binomial geometric hypergeometric zipf logseries multinomial".split()
    ),
    *(
        f"legacy_{name}"
        for name in "gauss normal exponential standard_exponential gamma standard_gamma beta f chisquare "
        "noncentral_chisquare noncentral_f vonmises pareto weibull power lognormal rayleigh wald standard_cauchy standard_t "
        "random_poisson random_binomial negative_binomial random_geometric random_hypergeometric random_zipf logseries "
        "random_multinomial".split()
    ),
    *"mt19937_seed mt19937_init_by_array mt19937_next32 mt19937_next_double".split(),
]
# NumPy calls these through pointers, which the C frontend of js2 does not support: staged/numpy/random/kernels.ts.
BIT_GENERATORS = "bitgen_t next_uint32 next_uint64 next_double legacy_double".split()
# Only functions of the C API that raise use these. What takes their place: packages/frontend-python/src/staged/numpy/kernels.ts.
PYTHON_C_API = ["PyObject", "PyArrayObject", "PyErr_SetString", "PyExc_RuntimeError", "PyExc_ValueError", "npy_gil_error"]

WANTED_PYTHON = {
    "_core/fromnumeric.py": "_wrapreduction _wrapreduction_any_all take reshape repeat swapaxes "
    "transpose matrix_transpose sort argsort argmax argmin searchsorted squeeze diagonal trace ravel nonzero shape "
    "compress clip sum any all cumsum cumprod ptp max min amax amin prod ndim size round around mean std var",
    "_core/_methods.py": "_amax _amin _sum _prod _any _all _count_reduce_items _clip _mean _var _std _ptp",
    "_core/numeric.py": "zeros_like ones ones_like full full_like count_nonzero argwhere flatnonzero outer tensordot roll "
    "rollaxis normalize_axis_tuple moveaxis cross isscalar identity isclose allclose array_equal",
    "_core/shape_base.py": "atleast_1d atleast_2d atleast_3d vstack hstack stack",
    "_core/function_base.py": "linspace logspace geomspace",
    "lib/_function_base_impl.py": "rot90 flip average _weights_are_valid copy diff append trapezoid meshgrid cov corrcoef "
    "select",
    "lib/_shape_base_impl.py": "expand_dims column_stack dstack array_split split hsplit vsplit tile kron",
    "lib/_twodim_base_impl.py": "fliplr flipud eye diag diagflat tri tril triu vander",
}

# A machine with 32-bit addresses, as Wasm is, without NumPy's own vector code.
PYTHON_CONFIG = """
#define SIZEOF_VOID_P 4
#define SIZEOF_LONG 4
#define SIZEOF_LONG_LONG 8
#define SIZEOF_SIZE_T 4
#define SIZEOF_WCHAR_T 4
#define SIZEOF_INT 4
#define SIZEOF_SHORT 2
#define SIZEOF_FLOAT 4
#define SIZEOF_DOUBLE 8
#define SIZEOF_TIME_T 8
#define SIZEOF_PID_T 4
#define SIZEOF_OFF_T 8
#define SIZEOF_FPOS_T 16
#define SIZEOF__BOOL 1
#define ALIGNOF_LONG 4
#define ALIGNOF_MAX_ALIGN_T 16
#define HAVE_STDINT_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_STD_ATOMIC 1
#define HAVE_BUILTIN_ATOMIC 1
#define HAVE_LONG_DOUBLE 1
#define HAVE_PTHREAD_H 1
#define STDC_HEADERS 1
"""
NUMPY_CONFIG = """
#define NPY_HAVE_ENDIAN_H 1
#define NPY_SIZEOF_SHORT 2
#define NPY_SIZEOF_INT 4
#define NPY_SIZEOF_LONG 4
#define NPY_SIZEOF_FLOAT 4
#define NPY_SIZEOF_COMPLEX_FLOAT 8
#define NPY_SIZEOF_DOUBLE 8
#define NPY_SIZEOF_COMPLEX_DOUBLE 16
#define NPY_SIZEOF_LONGDOUBLE 8
#define NPY_SIZEOF_COMPLEX_LONGDOUBLE 16
#define NPY_SIZEOF_PY_INTPTR_T 4
#define NPY_SIZEOF_INTP 4
#define NPY_SIZEOF_UINTP 4
#define NPY_SIZEOF_WCHAR_T 4
#define NPY_SIZEOF_OFF_T 8
#define NPY_SIZEOF_PY_LONG_LONG 8
#define NPY_SIZEOF_LONGLONG 8
#define NPY_NO_SMP 1
#define NPY_VISIBILITY_HIDDEN
#define NPY_ABI_VERSION 0x02000000
#define NPY_API_VERSION 0x00000016
"""
BUILD_CONFIG = """
#define SIZEOF_PY_INTPTR_T 4
#define HAVE___BUILTIN_EXPECT 1
#define HAVE___BUILTIN_MUL_OVERFLOW 1
#define HAVE_LDOUBLE_IEEE_DOUBLE_LE 1
"""
DISPATCH = """
#undef NPY_MTARGETS_CONF_BASELINE
#undef NPY_MTARGETS_CONF_DISPATCH
#undef NPY__MTARGETS_EXPAND
#define NPY_MTARGETS_CONF_BASELINE(CB, ...) NPY__MTARGETS_EXPAND(CB(__VA_ARGS__))
#define NPY_MTARGETS_CONF_DISPATCH(T, CB, ...)
#define NPY__MTARGETS_EXPAND(X) X
"""


class Preprocessor:
    def __init__(self, source, work):
        self.source, self.work = source, work
        self.expand = source / "numpy/_build_utils/process_src_template.py"
        import numpy

        assert numpy.__version__ == VERSION, f"NumPy {VERSION} has to be installed"
        made = work / "made"
        dispatch = (source / "meson_cpu/main_config.h.in").read_text()
        # Python.h takes the configuration beside it first.
        python = shutil.copytree(sysconfig.get_paths()["include"], work / "python")
        (python / "pyconfig.h").write_text(PYTHON_CONFIG)
        shutil.copytree(source / "numpy/_core/include", made)
        for header in pathlib.Path(numpy.get_include(), "numpy").glob("__*_api.h"):
            shutil.copy(header, made / "numpy")
        for name, text in {
            "numpy/_numpyconfig.h": NUMPY_CONFIG,
            "config.h": BUILD_CONFIG,
            "npy_cpu_dispatch_config.h": re.sub(r"@\w+@", "", dispatch.replace("@P@", "NPY_")),
        }.items():
            (made / name).write_text(text)
        for template in source.glob(f"{CORE}/**/*.dispatch.*"):
            (made / (template.name.split(".")[0] + ".dispatch.h")).write_text(DISPATCH)
        for template in source.glob(f"{CORE}/**/*.h.src"):
            self.expanded(template, made / template.name[: -len(".src")])
        folders = [made, *(source / CORE / part for part in "common umath npymath multiarray".split())]
        folders += [source / "numpy/random", source / "numpy/random/src"]
        includes = [*folders, python]
        defines = "NDEBUG NPY_INTERNAL_BUILD=1 HAVE_NPY_CONFIG_H=1 NPY_DISABLE_OPTIMIZATION".split()
        self.command = [
            os.environ.get("CC", "clang"),
            *"-E -P --target=wasm32-wasip1 -w -U__SIZEOF_INT128__".split(),
            *(f"-D{define}" for define in defines),
            *(f"-I{folder}" for folder in includes),
            # The headers of any C library do: only declarations come from them.
            *os.environ.get("C_LIBRARY", "").split(),
        ]

    def expanded(self, template, target):
        subprocess.run([sys.executable, self.expand, template, "-o", target], check=True)
        return target

    def text(self, path):
        template = path.with_name(path.name + ".src")
        if template.exists():
            path = self.expanded(template, self.work / path.name)
        return subprocess.run([*self.command, path], check=True, stdout=subprocess.PIPE, text=True).stdout


def python_functions(path, wanted):
    """The functions as they stand in the file, without the text that documents them and without decorators."""
    lines = path.read_text().split("\n")
    found = {}
    for each in ast.parse("\n".join(lines)).body:
        if not isinstance(each, ast.FunctionDef) or each.name not in wanted:
            continue
        first, start = each.body[0], each.lineno - 1
        is_text = isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant)
        kept = lines[start : first.lineno - 1] + lines[first.end_lineno : each.end_lineno] if is_text else lines[
            start : each.end_lineno
        ]
        found[each.name] = "\n".join(line for line in kept if line.strip() and not line.strip().startswith("#"))
    assert not set(wanted) - set(found), set(wanted) - set(found)
    return "\n\n\n".join(found.values()) + "\n"


def main():
    source = pathlib.Path(sys.argv[1]).resolve()
    note = f"NumPy {VERSION}, Copyright (c) 2005-2025, NumPy Developers. Licence: LICENSE.txt. Made by scripts/numpy/vendor.py."
    TARGET.mkdir(parents=True, exist_ok=True)
    (TARGET / "LICENSE.txt").write_text((source / "LICENSE.txt").read_text())
    licences = ["LICENSE.md", *(f"src/{part}/LICENSE.md" for part in ("distributions", "mt19937", "pcg64"))]
    texts = [f"# numpy/random/{name}\n\n{(source / 'numpy/random' / name).read_text().strip()}\n" for name in licences]
    (TARGET / "LICENSE-random.txt").write_text("\n\n".join(texts))
    with tempfile.TemporaryDirectory() as work:
        preprocessor = Preprocessor(source, pathlib.Path(work))
        loops = [
            preprocessor.text(source / CORE / folder / f"{name}.c") for folder, names in LOOPS.items() for name in names.split()
        ]
        printing = source / CORE / "multiarray/dragon4.c"
        text = preprocessor.text(printing)
        random = [preprocessor.text(source / "numpy/random/src" / f"{name}.c") for name in RANDOM]
    licence = printing.read_text().split("*/")[0] + "*/\n"
    for name, kept in {
        "loops.c": extracted(loops, WANTED_LOOPS, PYTHON_C_API),
        "dragon4.c": licence + extracted([text], WANTED_TEXT, PYTHON_C_API),
        "random.c": extracted(random, WANTED_RANDOM, BIT_GENERATORS),
    }.items():
        (TARGET / name).write_text(f"/* {note} */\n{kept}")
    for name, wanted in WANTED_PYTHON.items():
        text = python_functions(source / "numpy" / name, wanted.split())
        (TARGET / pathlib.Path(name).name.lstrip("_")).write_text(f"# {note}\n{text}")


main()
