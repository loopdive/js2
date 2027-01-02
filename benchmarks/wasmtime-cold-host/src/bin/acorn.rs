// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Wasmtime host of the Acorn benchmark (scripts/generate-acorn-benchmark.mjs).
//   acorn compile <module.wasm> <module.cwasm>   machine code, ahead of time
//   acorn run <module.cwasm> <source.js> <warmup> <measured>
// `run` prints the time from opening the .cwasm file to the first finished
// parse in this fresh process, in steps, then the time of each later parse.

use std::env;
use std::error::Error;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use wasmtime::{Config, Engine, Instance, Module, Store, TypedFunc, Val};

const BLOCK: usize = 32;

/// The exports of `runtimeInputDriver` (tests/dogfood/acorn-runtime-input.mjs) and the parse itself.
struct Parser {
    store: Store<()>,
    instance: Instance,
    parse: TypedFunc<(), f64>,
}

impl Parser {
    fn new(engine: &Engine, module: &Module) -> Result<Self, Box<dyn Error>> {
        let mut store = Store::new(engine, ());
        let instance = Instance::new(&mut store, module, &[])?;
        let parse = instance.get_typed_func(&mut store, "parseSource")?;
        Ok(Self {
            store,
            instance,
            parse,
        })
    }

    fn call(&mut self, name: &str, units: &[u16]) -> Result<(), Box<dyn Error>> {
        let function = self
            .instance
            .get_func(&mut self.store, name)
            .ok_or_else(|| format!("missing export {name}"))?;
        let arguments: Vec<Val> = units
            .iter()
            .map(|&unit| Val::F64(f64::from(unit).to_bits()))
            .collect();
        function.call(&mut self.store, &arguments, &mut [Val::F64(0)])?;
        Ok(())
    }

    /// Hands the text over and parses it, returning the number of top-level statements.
    fn parse(&mut self, source: &[u16]) -> Result<f64, Box<dyn Error>> {
        self.call("resetSource", &[])?;
        let blocks = source.chunks_exact(BLOCK);
        let rest = blocks.remainder();
        for block in blocks {
            self.call("appendSourceBlock", block)?;
        }
        for unit in rest {
            self.call("appendSourceUnit", std::slice::from_ref(unit))?;
        }
        self.call("finishSource", &[])?;
        Ok(self.parse.call(&mut self.store, ())?)
    }
}

fn milliseconds(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut config = Config::new();
    config.wasm_exceptions(true);
    config.wasm_function_references(true);
    config.wasm_gc(true);
    let engine = Engine::new(&config)?;

    let args: Vec<String> = env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["--version"] => println!("wasmtime {}", wasmtime_environ::VERSION),
        ["compile", module, output] => {
            fs::write(output, engine.precompile_module(&fs::read(module)?)?)?;
        }
        ["run", module, source, warmup, measured] => {
            let source: Vec<u16> = fs::read_to_string(source)?.encode_utf16().collect();
            let start = Instant::now();
            // SAFETY: the file was written by `compile` above, with the same engine settings.
            let module = unsafe { Module::deserialize_file(&engine, Path::new(module))? };
            let loaded = start.elapsed();
            let mut parser = Parser::new(&engine, &module)?;
            let started = start.elapsed();
            let statements = parser.parse(&source)?;
            let finished = start.elapsed();
            let us = |time: Duration| time.as_secs_f64() * 1e6;
            let (startup, init, cold) = (us(loaded), us(started - loaded), us(finished - started));
            let check = |count| {
                if count == statements {
                    Ok(())
                } else {
                    Err("statement count changed between parses")
                }
            };
            for _ in 0..warmup.parse()? {
                check(parser.parse(&source)?)?;
            }
            let mut samples = Vec::new();
            for _ in 0..measured.parse()? {
                let start = Instant::now();
                let count = parser.parse(&source)?;
                samples.push(milliseconds(start));
                check(count)?;
            }
            println!(
                "{{\"steps\":{{\"startup\":{startup},\"init\":{init},\"cold\":{cold}}},\"warmMs\":{samples:?},\"statements\":{statements}}}"
            );
        }
        _ => return Err(
            "usage: acorn compile <wasm> <cwasm> | acorn run <cwasm> <source> <warmup> <measured>"
                .into(),
        ),
    }
    Ok(())
}
