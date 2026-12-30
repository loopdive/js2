# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Exercise the native Python library boundary and CPython's own test runner."""
import argparse
import colorsys
import hashlib
import inspect
import math
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import FunctionType
import xml.etree.ElementTree as ET


def check_reentry():
    # Give just this function an exception class that calls back into js2.
    # Holding the instance lock across PyErr_SetObject would deadlock here.
    class Reenter(ValueError):
        def __init__(self, *args):
            super().__init__(*args)
            self.result = colorsys.rgb_to_hsv(0.0, 1.0, 1.0)

    def invoke():
        colorsys.hsv_to_rgb(math.nan, 1.0, 1.0)

    local = dict(colorsys=colorsys, math=math, __builtins__={"ValueError": Reenter})
    try:
        FunctionType(invoke.__code__, local)()
    except Reenter as exc:
        if exc.result == (0.5, 1.0, 1.0):
            return
    raise RuntimeError("incorrect reentrant call")


def exercise(i, rgb, expected):
    import _statistics
    import colorsys
    import math

    invalid, error = (math.inf, OverflowError) if i % 2 else (math.nan, ValueError)
    for n in range(5000):
        if _statistics._normal_dist_inv_cdf(0.5, i, 1.0) != i:
            raise RuntimeError("another caller changed the scalar result")
        if colorsys.rgb_to_hsv(*rgb) != expected:
            raise RuntimeError("another caller changed the result slots")
        if n % 100 == 0:
            try:
                colorsys.hsv_to_rgb(invalid, 1.0, 1.0)
            except error:
                continue
            raise RuntimeError("lost a compiled exception")


def check_subinterpreter():
    import _statistics
    import unittest
    import colorsys
    from test import test_colorsys

    if colorsys.__spec__.origin != "built-in" or _statistics._normal_dist_inv_cdf(0.5, 1, 1) != 1:
        raise RuntimeError("missing compiled module in subinterpreter")
    result = unittest.TestResult()
    unittest.defaultTestLoader.loadTestsFromModule(test_colorsys).run(result)
    if not result.wasSuccessful() or result.skipped or result.testsRun != 7:
        raise RuntimeError(f"subinterpreter test_colorsys failed: {result}")


def check_concurrent(*, isolated):
    from concurrent.futures import ThreadPoolExecutor
    from concurrent import interpreters
    import threading

    workers = 8
    start = threading.Barrier(workers, timeout=30)

    def convert(i):
        rgb = (i / 8, (i + 1) / 8, (8 - i) / 8)
        expected = colorsys.rgb_to_hsv(*rgb)
        if not isolated:
            start.wait()
            return exercise(i, rgb, expected)
        interp = interpreters.create()
        try:
            interp.prepare_main(index=i)
            interp.exec("import colorsys; colorsys.owner = index")
            start.wait()
            interp.call(exercise, i, rgb, expected)
            interp.call(check_subinterpreter)
            interp.exec("if colorsys.owner != index: raise RuntimeError('shared module dict')")
        finally:
            interp.close()

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(convert, range(workers)))
    if hasattr(colorsys, "owner"):
        raise RuntimeError("subinterpreter modified the main module")
    if "t" in sys.abiflags and sys._is_gil_enabled():
        raise RuntimeError("an import enabled the GIL")


def check_statistics():
    import _statistics
    import statistics
    from test.support.import_helper import import_fresh_module

    f = _statistics._normal_dist_inv_cdf
    if os.environ.get("CPYTHON_STATISTICS") == "python" and _statistics.__spec__.origin != "built-in":
        raise RuntimeError("expected built-in _statistics")
    if (not inspect.isbuiltin(f)
            or f is not statistics._normal_dist_inv_cdf
            or str(inspect.signature(f)) != "(p, mu, sigma, /)"):
        raise RuntimeError("expected the compiled statistics accelerator")
    original = import_fresh_module("statistics", blocked=["_statistics"])._normal_dist_inv_cdf
    if _statistics.__spec__.origin == "built-in":
        # A one-ulp change to log(p) used to change both of these tail results.
        for p in (0.04269070459477253, 0.9459472542536107):
            if f(p, 0.0, 1.0).hex() != original(p, 0.0, 1.0).hex():
                raise RuntimeError(f"inverse CDF rounding mismatch at {p}")
    for p in (0.0, -1.0, 1.0, math.inf):
        try:
            f(p, 0, 1)
        except ValueError as exc:
            if str(exc) == "inv_cdf undefined for these parameters":
                continue
        raise RuntimeError(f"missing accelerator domain error for {p}")
    try:
        f(0.5, mu=1, sigma=2)
    except TypeError:
        pass
    else:
        raise RuntimeError("accepted keywords on a positional-only function")
    try:
        f(0.5, 1)
    except TypeError as exc:
        if str(exc) != "_normal_dist_inv_cdf expected 3 arguments, got 2":
            raise
    else:
        raise RuntimeError("accepted too few arguments")
    # Include the branch boundaries, subnormals, and both tails.
    for p in (math.ulp(0.0), math.exp(-25), 0.075, 0.5, 0.925, 1 - math.exp(-25), math.nextafter(1, 0)):
        if not math.isclose(f(p, 1.5, 2.0), original(p, 1.5, 2.0), rel_tol=1e-14):
            raise RuntimeError(f"wrong inverse CDF at {p}")
    if not math.isnan(f(math.nan, 0, 1)):
        raise RuntimeError("lost NaN in the inverse CDF")


def check_runtime():
    if sys.version_info[:3] != (3, 14, 6) or sys.maxsize != 2**63 - 1:
        raise RuntimeError("expected 64-bit CPython 3.14.6")
    original = runpy.run_path(str(Path(sys._stdlib_dir) / "colorsys.py"))
    if colorsys.__spec__.origin != "built-in" or colorsys.__all__ != original["__all__"]:
        raise RuntimeError("expected js2's compiled colorsys")
    for name in [*original["__all__"], "_v"]:
        method, source = getattr(colorsys, name), original[name]
        if not inspect.isbuiltin(method) or inspect.signature(method) != inspect.signature(source):
            raise RuntimeError(f"mismatched compiled signature for {name}")
        if method.__doc__ != source.__doc__:
            raise RuntimeError(f"mismatched docstring for {name}")
    for value, error in [(math.nan, ValueError), (math.inf, OverflowError)]:
        try:
            colorsys.hsv_to_rgb(value, 1.0, 1.0)
        except error:
            pass
        else:
            raise RuntimeError(f"missing {error.__name__}")
    if colorsys.rgb_to_hsv(b=0.5, g=0.5, r=0.0) != (0.5, 1.0, 0.5):
        raise RuntimeError("could not call a compiled function after an exception")
    check_reentry()
    check_statistics()
    check_concurrent(isolated=True)
    if "t" in sys.abiflags:
        check_concurrent(isolated=False)


LARGE_CASES = (
    "test_hmac_digest_no_overflow_error_in_fallback",
    "test_hmac_digest_overflow_error_builtin_only",
    "test_hmac_digest_overflow_error_openssl_only",
)
# Sorted JUnit names of test_colorsys and test_hmac from the 3.14.6 release.
INVENTORY = "a97bcd5d1fc75c8f945bb8278b4628d304e25bc7f738a8b5668142c067285ad2"


def partitions(split):
    # Mocks can retain multi-GiB arguments until cyclic garbage collection.
    # Bound their lifetime by ending the worker after each large case.
    ignore = [arg for name in LARGE_CASES for arg in ("-i", name)] if split else []
    yield [*ignore, "test_colorsys", "test_hmac"]
    if split:
        for name in LARGE_CASES:
            yield ["-m", name, "test_hmac"]


def run_suite(args):
    flags = ["-M", "9G"] if args.bigmem or args.split_bigmem else []
    report = ET.Element("testsuites")
    with tempfile.TemporaryDirectory() as work:
        for index, selection in enumerate(partitions(args.split_bigmem)):
            path = Path(work) / f"part-{index}.xml"
            command = [sys.executable, "-IBS", "-m", "test", "-j1", "--timeout", "900",
                       "--junit-xml", str(path)]
            result = subprocess.run([*command, *flags, *selection], cwd=work)
            if path.exists():
                report.extend(ET.parse(path).getroot())
                for key in ("tests", "errors", "failures"):
                    report.set(key, str(sum(int(s.get(key, 0)) for s in report)))
                ET.ElementTree(report).write(args.xml, encoding="utf-8")
            result.check_returncode()
    return list(report.iter("testcase"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    memory = parser.add_mutually_exclusive_group()
    memory.add_argument("--bigmem", action="store_true", help="enable large cases with -M 9G")
    memory.add_argument("--split-bigmem", action="store_true", help="use -M 9G and isolate each large case")
    parser.add_argument("--xml", type=Path, required=True)
    args = parser.parse_args()
    check_runtime()
    cases = run_suite(args)
    names = sorted(case.attrib["name"] for case in cases)
    if len(set(names)) != 152 or hashlib.sha256("\n".join(names).encode()).hexdigest() != INVENTORY:
        raise SystemExit("incomplete, duplicated or unexpected CPython inventory")
    skipped = [c.attrib["name"] for c in cases if c.find("skipped") is not None]
    for case in cases:
        if (case.get("status") != "run" or case.get("result") != "completed"
                or any(child.tag != "skipped" for child in case)):
            raise SystemExit(f"unsuccessful case: {case.attrib}")
    print(f"{len(cases) - len(skipped)}/{len(cases)} passed, {len(skipped)} skipped")
    if skipped:
        print(*skipped, sep="\n")
        raise SystemExit("incomplete suite")


if __name__ == "__main__":
    main()
