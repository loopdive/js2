# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Run the original test suite through unittest without modifying the module."""
import os
import unittest

os.chdir("/tmp")
import MODULE as subject


class Result(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.passed = []

    def addSuccess(self, test):
        super().addSuccess(test)
        # Some tests shadow id on the instance.
        identify = test.id
        self.passed.append(identify() if callable(identify) else type(test).id(test))


loader = unittest.TestLoader()
suite = loader.loadTestsFromModule(subject)
expected = suite.countTestCases()
result = Result()
result.startTestRun()
try:
    suite.run(result)
finally:
    result.stopTestRun()
print("\nJS2-UNITTEST")
for name in result.passed:
    print(name)
print("JS2-END", expected, result.testsRun, len(result.passed), len(result.skipped),
      len(result.errors), len(result.failures), len(result.expectedFailures),
      len(result.unexpectedSuccesses), len(loader.errors))
