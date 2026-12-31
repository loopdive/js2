# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Measure the linked native CPython build with its unmodified regrtest workers."""
import argparse
from collections import Counter
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys
import tempfile
import xml.etree.ElementTree as ET

from test.libregrtest.cmdline import _parse_args
from test.libregrtest.findtests import findtests
from test.libregrtest.logger import Logger
from test.libregrtest.main import Regrtest
from test.libregrtest.result import State
from test.libregrtest.results import TestResults
from test.libregrtest.utils import abs_module_name

# The same ordered release inventory as report.mjs, including split packages.
INVENTORY = "612957eae9257544d846bdb2ec72232b4dd802c076ad16e0299c534cc270dc8b"
COUNTS = ("ran", "cases", "passed", "skipEvents", "expectedFailures")


def select(requested):
    modules = {abs_module_name(name, None): name for name in findtests()}
    if hashlib.sha256("\n".join(modules).encode()).hexdigest() != INVENTORY:
        raise ValueError("unexpected CPython 3.14.6 inventory")
    if len(set(requested)) != len(requested) or set(requested) - modules.keys():
        raise ValueError("unknown or repeated test module")
    return [modules[name] for name in requested] or list(modules.values())


def record(result):
    # CPython may report class-level skips or setup errors without a testcase.
    # Count successes from the cases themselves, never by subtraction.
    cases = [case for xml in result.xml_data or ()
             for case in ET.fromstring(xml).iter("testcase")]
    passed = sum(case.get("status") == "run" and case.get("result") == "completed"
                 and bool(case.get("name")) and not len(case) for case in cases)
    # CPython 3.14's RegressionTestResult.addExpectedFailure emits <output>.
    # Keep these visible without ever counting them as passing cases.
    expected = sum(case.find("output") is not None for case in cases)
    stats = result.stats
    ran = stats.tests_run if stats else 0
    skips = stats.skipped if stats else 0
    complete = (result.state == State.PASSED and ran > 0 and not skips
                and not stats.failures and not result.errors and not result.failures
                and passed == ran == len(cases))
    return dict(module=abs_module_name(result.test_name, None), state=result.state,
                ran=ran, passed=passed, cases=len(cases), skipEvents=skips,
                expectedFailures=expected, complete=complete)


class Journal(TestResults):
    """Preserve each original worker record before the aggregate loses its module name."""

    def __init__(self, stream):
        super().__init__()
        self.stream = stream
        self.rows = []

    def accumulate_result(self, result, runtests):
        result.write_json_into(self.stream)
        self.stream.write("\n")
        self.stream.flush()
        super().accumulate_result(result, runtests)
        self.rows.append(record(result))


def test_packages():
    versions = {}
    for package in ("tzdata", "hypothesis"):
        try:
            versions[package] = importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            pass
    return versions


def configuration(args):
    import _decimal

    aot = ["colorsys"]
    if "_statistics" in sys.builtin_module_names:
        aot.append("_statistics")
    return dict(engine="native-cpython", version=sys.version.split()[0],
                platform=sys.platform, machine=os.uname().machine, aot=aot,
                debug="d" in sys.abiflags, freeThreaded="t" in sys.abiflags,
                decimalExtra=hasattr(_decimal, "DecClamped"),
                warnDefaultEncoding=bool(sys.flags.warn_default_encoding),
                bytesWarning=sys.flags.bytes_warning,
                contextAwareWarnings=bool(sys.flags.context_aware_warnings),
                threadInheritContext=bool(sys.flags.thread_inherit_context),
                ignoreEnvironment=bool(sys.flags.ignore_environment),
                timezone=os.environ.get("TZ"),
                gilEnabled=sys._is_gil_enabled(),
                jitAvailable=sys._jit.is_available(), jitEnabled=sys._jit.is_enabled(),
                testPackages=test_packages(), resources=args.resources, memlimit=args.memlimit,
                jobs=args.jobs, timeout=args.timeout)


def run(args, output):
    selected = select(args.modules)
    flags = ["-j", str(args.jobs), "--timeout", str(args.timeout), "--tempdir", str(output),
             "--junit-xml", str(output / "results.xml"), "-u", args.resources]
    if args.memlimit:
        flags.extend(["-M", args.memlimit])
    runner = Regrtest(_parse_args(flags))
    with (output / "workers.jsonl").open("x", encoding="utf-8") as stream:
        journal = Journal(stream)
        runner.results = journal
        runner.logger = Logger(journal, runner.quiet, runner.pgo)
        try:
            runner.main(tests=selected)
        except SystemExit as end:
            code = end.code

    rows = sorted(journal.rows, key=lambda row: row["module"])
    inventory_ok = Counter(row["module"] for row in rows) == Counter(
        abs_module_name(name, None) for name in selected)
    complete = sum(row["complete"] for row in rows)
    passed = inventory_ok and code == 0 and complete == len(selected)
    totals = {key: sum(row[key] for row in rows) for key in COUNTS}
    summary = dict(**configuration(args), regrtestExit=code,
                   selected=len(selected), inventoryOK=inventory_ok,
                   modules=Counter(row["state"] for row in rows), complete=complete,
                   counts=totals, selectedPassed=passed,
                   fullSuitePassed=passed and len(selected) == 492)
    print(json.dumps(summary))
    report = json.dumps(dict(summary, rows=rows), indent=2)
    (output / "summary.json").write_text(report + "\n", encoding="utf-8")
    return code or int(not passed)


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--jobs", type=positive, default=2)
    parser.add_argument("--timeout", type=positive, default=360, help="seconds per module")
    parser.add_argument("--resources", default="xpickle")
    parser.add_argument("--memlimit")
    targets = parser.add_mutually_exclusive_group(required=True)
    targets.add_argument("--all", action="store_true")
    targets.add_argument("--modules", nargs="+", default=[])
    args = parser.parse_args()
    if (sys.version_info[:3] != (3, 14, 6) or sys.maxsize != 2**63 - 1
            or "colorsys" not in sys.builtin_module_names):
        parser.error("expected js2's 64-bit CPython 3.14.6 with built-in colorsys")
    output = args.out.resolve()
    output.mkdir()
    return run(args, output)


if __name__ == "__main__":
    # Interactive children can save history even when the parent runs with -I.
    with tempfile.TemporaryDirectory(prefix="cpython-home-") as home:
        os.environ["HOME"] = home
        os.environ.pop("PYTHON_HISTORY", None)
        sys.exit(main())
