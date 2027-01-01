// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's module `dataclasses`. The compiler itself knows what most names mean that a program can import
 * (`dataclasses.ts`, `data-instances.ts`), so they have no code here. `_fields` and `_copy` are from there too.
 */
export const DATACLASSES = `
def dataclass():
    pass

def field():
    pass

def replace(obj):
    pass

def asdict(obj) -> dict[str, Any]:
    return _fields(obj)

def _copy_list(items) -> Any:
    copies: list[Any] = []
    for each in items:
        copies.append(_copy(each))
    return copies

def _copy_dict(entries) -> Any:
    copies: dict[str, Any] = {}
    for key in entries:
        copies[key] = _copy(entries[key])
    return copies

def _refuse_change(name: str) -> None:
    raise FrozenInstanceError(f"cannot assign to field '{name}'")
`;
