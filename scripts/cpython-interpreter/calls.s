# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#
# PyObject *_PyEM_TrampolineCall(PyCFunctionWithKeywords function, PyObject *self, PyObject *arguments, PyObject *keywords)
#
# Calls a function of a package with as many arguments as it takes. Packages declare a function without arguments as
# `f(self)` and cast it, which works on processors; WebAssembly compares the types and stops. CPython has this function in C
# for Emscripten, with a builtin that clang 21 lacks; its assembler knows the instruction.

	.tabletype __indirect_function_table, funcref
	.section .text._PyEM_TrampolineCall,"",@
	.globl _PyEM_TrampolineCall
	.type _PyEM_TrampolineCall,@function
_PyEM_TrampolineCall:
	.functype _PyEM_TrampolineCall (i32, i32, i32, i32) -> (i32)
	block
	local.get 0
	table.get __indirect_function_table
	ref.test (i32, i32) -> (i32)
	i32.eqz
	br_if 0
	local.get 1
	local.get 2
	local.get 0
	call_indirect (i32, i32) -> (i32)
	return
	end_block
	block
	local.get 0
	table.get __indirect_function_table
	ref.test (i32) -> (i32)
	i32.eqz
	br_if 0
	local.get 1
	local.get 0
	call_indirect (i32) -> (i32)
	return
	end_block
	block
	local.get 0
	table.get __indirect_function_table
	ref.test () -> (i32)
	i32.eqz
	br_if 0
	local.get 0
	call_indirect () -> (i32)
	return
	end_block
	local.get 1
	local.get 2
	local.get 3
	local.get 0
	call_indirect (i32, i32, i32) -> (i32)
	end_function
