// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! Runs a Python program that js2 compiled for host kernels: the program in Wasmtime's sandbox, the heavy calculations in
//! PyTorch, on the program's own memory. The program can call those five functions and nothing else.
//!
//!     python-wasmtime-host program.wasm [--threads <count>]
use std::time::Instant;

use wasmtime::{Config, Engine, Instance, Linker, Memory, Module, Result, Store, bail};

mod kernels;

#[derive(Default)]
pub struct Program {
    /// Known once the program is instantiated, which calls no kernel.
    memory: Option<Memory>,
}

fn main() -> Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let (file, threads) = match arguments.as_slice() {
        [file] => (file, 1),
        [file, option, count] if option == "--threads" => (file, count.parse()?),
        _ => bail!("usage: python-wasmtime-host program.wasm [--threads <count>]"),
    };
    kernels::use_threads(threads);

    let mut config = Config::new();
    config
        .wasm_gc(true)
        .wasm_function_references(true)
        .wasm_exceptions(true);
    let engine = Engine::new(&config)?;
    let started = Instant::now();
    let module = Module::from_file(&engine, file)?;
    let compiled = started.elapsed();
    let mut linker = Linker::new(&engine);
    kernels::add_to(&mut linker)?;

    let mut store = Store::new(&engine, Program::default());
    let instance = linker.instantiate(&mut store, &module)?;
    store.data_mut().memory = instance.get_memory(&mut store, "memory");
    let started = Instant::now();
    let result = instance
        .get_typed_func::<(), ()>(&mut store, "__module_init")?
        .call(&mut store, ());
    let ran = started.elapsed();
    print!("{}", printed(&mut store, &instance)?);
    eprintln!(
        "compiled in {} ms, ran in {} ms",
        compiled.as_millis(),
        ran.as_millis()
    );
    result
}

/// The program keeps what it prints and hands it out by code unit (`src/shared/contracts/native-output.ts`).
fn printed(store: &mut Store<Program>, instance: &Instance) -> Result<String> {
    let length = instance
        .get_typed_func::<(), i32>(&mut *store, "__stdout_prepare")?
        .call(&mut *store, ())?;
    let unit = instance.get_typed_func::<i32, i32>(&mut *store, "__stdout_char")?;
    let units = (0..length)
        .map(|at| Ok(unit.call(&mut *store, at)? as u16))
        .collect::<Result<Vec<u16>>>()?;
    Ok(String::from_utf16_lossy(&units))
}
