# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Run inside the embedded CPython instance. Each instance sees a fresh /tmp."""
# python -m test loads importlib.util via runpy before importing the suite.
import importlib.util
import json
import os
import sys
import traceback
import unittest

os.chdir("/tmp")
from test.libregrtest.findtests import findtests
from test.libregrtest.testresult import QuietRegressionTestRunner, RegressionTestResult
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


class Runner(QuietRegressionTestRunner):
    def __init__(self):
        self.loader = unittest.TestLoader()
        self.result = Result()

    def run(self, tests):
        if self.loader.errors:
            raise RuntimeError("\n".join(self.loader.errors))
        self.discovered = tests.countTestCases()
        return super().run(tests)


def details(events):
    # A single case can have several failing subtests or cleanup errors.
    # setUpClass errors can also happen without a single startTest.
    return [[str(test), str(reason)[-2000:]] for test, reason in events]


def run(name):
    if not name:
        return {"modules": [abs_module_name(t, None) for t in findtests()],
                "writeBytecode": not sys.dont_write_bytecode}
    module = importlib.import_module(name)
    if hasattr(module, "test_main"):
        raise ValueError("test_main is unsupported by regrtest")
    runner = Runner()
    result = unittest.main(module, argv=[name], testLoader=runner.loader,
                           testRunner=runner, exit=False).result
    return dict(discovered=runner.discovered, ran=result.testsRun, passed=result.passed,
                failures=details(result.failures), errors=details(result.errors),
                skipped=details(result.skipped), expectedFailures=details(result.expectedFailures),
                unexpectedSuccesses=[str(test) for test in result.unexpectedSuccesses])


with open("/program/request", "rb") as request:
    name, _, memlimit = request.read().rstrip(b"\0").decode("ascii").partition(":")

if memlimit:
    from test import support
    support.set_memlimit(memlimit)
    memory_bytes = support.real_max_memuse

out = sys.stdout
try:
    row = run(name)
except unittest.SkipTest as exc:
    row = {"skip": str(exc)}
except BaseException:
    row = {"error": traceback.format_exc()[-4000:]}
row.update(module=name, version=sys.version.split()[0])
if memlimit:
    row.update(memlimit=memlimit, memoryBytes=memory_bytes)
print("\nJS2-CPYTHON " + json.dumps(row, ensure_ascii=True), file=out, flush=True)
