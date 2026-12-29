# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Run inside the embedded CPython instance. Each instance sees a fresh /tmp."""
import importlib
import json
import os
import sys
import traceback
import unittest

os.chdir("/tmp")
from test.libregrtest.findtests import findtests
from test.libregrtest.testresult import RegressionTestResult
from test.libregrtest.utils import abs_module_name


class Result(RegressionTestResult):
    def __init__(self):
        super().__init__(sys.stdout, None, 0)
        self.passed = []

    def addSuccess(self, test):
        super().addSuccess(test)
        # A test can store data in self.id, shadowing its class's unittest method.
        identify = test.id
        self.passed.append(identify() if callable(identify) else type(test).id(test))


def details(events):
    # A single case can have several failing subtests or cleanup errors.
    # setUpClass errors can also happen without a single startTest.
    return [[str(test), str(reason)[-2000:]] for test, reason in events]


def run(name):
    if not name:
        return {"modules": [abs_module_name(t, None) for t in findtests()]}
    module = importlib.import_module(name)
    if hasattr(module, "test_main"):
        raise ValueError("test_main is unsupported by regrtest")
    loader = unittest.TestLoader()
    tests = loader.loadTestsFromModule(module)
    if loader.errors:
        raise RuntimeError("\n".join(loader.errors))
    count = tests.countTestCases()
    result = Result()
    tests(result)
    return dict(discovered=count, ran=result.testsRun, passed=result.passed,
                failures=details(result.failures), errors=details(result.errors),
                skipped=details(result.skipped), expectedFailures=details(result.expectedFailures),
                unexpectedSuccesses=[str(test) for test in result.unexpectedSuccesses])


with open("/program/request", "rb") as request:
    name = request.read().rstrip(b"\0").decode("ascii")

out = sys.stdout
try:
    row = run(name)
except unittest.SkipTest as exc:
    row = {"skip": str(exc)}
except BaseException:
    row = {"error": traceback.format_exc()[-4000:]}
row.update(module=name, version=sys.version.split()[0])
print("\nJS2-CPYTHON " + json.dumps(row, ensure_ascii=True), file=out, flush=True)
