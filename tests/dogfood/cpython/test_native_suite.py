# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Check native-suite.py against CPython's real worker records and runner."""
import argparse
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

from test.libregrtest.result import State, TestResult, TestStats

DRIVER = Path(__file__).with_name("native-suite.py")
suite = runpy.run_path(str(DRIVER))
OK = '<testcase name="case" status="run" result="completed"/>'


class NativeSuiteTests(unittest.TestCase):
    def row(self, cases, *, ran=1, skipped=0, state=State.PASSED):
        result = TestResult("test_example", state=state,
                            stats=TestStats(tests_run=ran, skipped=skipped),
                            xml_data=[f"<testsuite>{cases}</testsuite>"])
        stream = io.StringIO()
        result.write_json_into(stream)
        return suite["record"](TestResult.from_json(stream.getvalue()))

    def test_limits(self):
        positive = suite["positive"]
        self.assertEqual(positive("900"), 900)
        for value in ("0", "-1"):
            with self.assertRaises(argparse.ArgumentTypeError):
                positive(value)

    def test_inventory(self):
        select = suite["select"]
        self.assertEqual(len(select([])), 492)
        self.assertEqual(select(["test.test_tcl"]), ["test_tcl"])
        name = "test.test_asyncio.test_context"
        self.assertEqual(select([name]), [name])
        for bad in ([name, name], ["test.invalid"]):
            with self.assertRaises(ValueError):
                select(bad)

    def test_skip_before_first_case(self):
        row = self.row(OK, skipped=1)
        self.assertEqual(row["passed"], 1)
        self.assertFalse(row["complete"])

    def test_no_credit_for_missing_or_unsuccessful_results(self):
        self.assertTrue(self.row(OK)["complete"])
        for event in ("skipped", "output", "error", "failure", "outcome"):
            case = OK.replace("/>", f"><{event}/></testcase>")
            self.assertEqual(self.row(case)["passed"], 0)
        for cases in ("", "<testcase/>", OK.replace(' name="case"', '')):
            self.assertFalse(self.row(cases)["complete"])
        self.assertFalse(self.row(OK, ran=2)["complete"])
        self.assertFalse(self.row(OK, state=State.FAILED)["complete"])
        self.assertFalse(self.row("", ran=0)["complete"])

    def test_expected_failure_is_separate_from_success(self):
        xfail = OK.replace('name="case"', 'name="expected"').replace(
            '/>', '><system-out/><system-err/><output type="TypeError"/></testcase>')
        row = self.row(OK + xfail, ran=2)
        self.assertEqual((row["passed"], row["expectedFailures"]), (1, 1))
        self.assertFalse(row["complete"])

    def test_original_modules(self):
        import _decimal

        with tempfile.TemporaryDirectory() as work:
            output = Path(work) / "results"
            subprocess.run([sys.executable, "-I", str(DRIVER), "--jobs", "1", "--timeout", "60",
                            "--out", str(output), "--modules",
                            "test.test_colorsys", "test.test_dbm_gnu"], check=True)
            data = json.loads((output / "summary.json").read_bytes())
            self.assertEqual(data["platform"], sys.platform)
            self.assertEqual(data["machine"], os.uname().machine)
            self.assertEqual(data["decimalExtra"], hasattr(_decimal, "DecClamped"))
            self.assertIn("colorsys", data["aot"])
            self.assertEqual("_statistics" in data["aot"], "_statistics" in sys.builtin_module_names)
            self.assertEqual(data["resources"], "xpickle")
            self.assertIsNone(data["memlimit"])
            self.assertEqual((data["jobs"], data["timeout"], data["regrtestExit"]), (1, 60, 0))
            self.assertEqual(data["debug"], "d" in sys.abiflags)
            self.assertEqual(data["warnDefaultEncoding"], bool(sys.flags.warn_default_encoding))
            self.assertTrue(data["ignoreEnvironment"])
            self.assertEqual(data["bytesWarning"], 0)
            self.assertEqual(data["timezone"], os.environ.get("TZ"))
            self.assertEqual(data["counts"]["expectedFailures"], 0)
            self.assertEqual(data["testPackages"], suite["test_packages"]())
            self.assertEqual(data["freeThreaded"], "t" in sys.abiflags)
            self.assertEqual(data["gilEnabled"], sys._is_gil_enabled())
            self.assertEqual(data["jitAvailable"], sys._jit.is_available())
            self.assertEqual(data["jitEnabled"], sys._jit.is_enabled())
            self.assertTrue(data["inventoryOK"])
            self.assertTrue(data["selectedPassed"])
            self.assertFalse(data["fullSuitePassed"])
            self.assertEqual(data["counts"]["passed"], 26)
            self.assertEqual(len((output / "workers.jsonl").read_bytes().splitlines()), 2)


if __name__ == "__main__":
    unittest.main()
