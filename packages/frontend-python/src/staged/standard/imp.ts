// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Public signatures and Python exceptions of the import machinery. */
export const IMP = `
pyc_magic_number_token = 168627755
check_hash_based_pycs = "default"
def extension_suffixes(): return [".cpython-314-wasm32-wasi.so",".abi3.so",".so"]
_lock_count = 0
def lock_held(): return _lock_count > 0
def acquire_lock():
    global _lock_count
    _lock_count += 1
def release_lock():
    global _lock_count
    if not _lock_count: raise RuntimeError("not holding the import lock")
    _lock_count -= 1

def _override_frozen_modules_for_tests(override,/):
    _set_override(override)

def _frozen_module_names():
    return _names()

def _lookup(name,what,withdata=False):
    if not isinstance(name,str):
        kind="None" if name is None else type(name).__name__
        raise TypeError(what+" must be str, not "+kind)
    return _info(name,withdata)

def find_frozen(name,/,*,withdata=False):
    return _lookup(name,"find_frozen() argument 1",withdata)

def is_frozen(name,/):
    return _lookup(name,"is_frozen() argument") is not None

def is_frozen_package(name,/):
    info=_lookup(name,"is_frozen_package() argument")
    if info is None: raise ImportError(f"No such frozen object named {name!r}")
    return info[1]

def _module_spec(name,filename,package,original,frozen):
    from importlib.machinery import ModuleSpec,FrozenImporter,SourceFileLoader
    loader=FrozenImporter if frozen else SourceFileLoader(name,filename)
    spec=ModuleSpec(name,loader,origin="frozen" if frozen else filename,is_package=package)
    if frozen:
        import sys
        spec.loader_state=type(sys.implementation)(filename=filename,origname=original)
    else:
        spec.has_location=True
    if package and name==original:
        spec.submodule_search_locations.append(filename.rpartition("/")[0])
    return spec
`;
