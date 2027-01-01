# Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
# Opt in to *more* tests. Retain the js2 implementation name and every
# other skip condition. The regular result still needs all reference IDs.
from test import support

_original = support.cpython_only
def include_detail(test):
    return test

support.cpython_only = include_detail
try:
    import MODULE as subject
finally:
    support.cpython_only = _original
