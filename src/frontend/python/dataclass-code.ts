// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's module `dataclasses`. The compiler itself knows what the names mean that a program can import
 * (`dataclasses.ts`, `data-instances.ts`), so they have no code here.
 */
export const DATACLASSES = `
def dataclass():
    pass

def field():
    pass

def replace(obj):
    pass

def _refuse_change(name: str) -> None:
    raise FrozenInstanceError(f"cannot assign to field '{name}'")
`;
