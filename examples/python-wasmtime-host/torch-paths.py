# Where PyTorch of the interpreter that runs this has its headers and its libraries.
import sys

from torch.utils import cpp_extension

libraries = [*cpp_extension.library_paths(), sys.prefix + "/lib"]
for kind, paths in ("include", cpp_extension.include_paths()), ("lib", libraries):
    for path in paths:
        print(kind, path)
