/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const evaluate: (a: number, b: number) => [number, number];
export const export_variable: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
export const format: (a: number, b: number, c: number) => [number, number];
export const import_source: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
export const init: () => void;
export const inspect_variable: (a: number, b: number, c: number, d: number) => [number, number];
export const list_builtins: () => [number, number];
export const list_variables: () => [number, number];
export const qc_metrics: (a: number, b: number, c: number, d: number) => [number, number];
export const register_module: (a: number, b: number, c: number, d: number) => void;
export const reset: () => void;
export const tokenize: (a: number, b: number) => [number, number];
export const validate_import: (a: number, b: number, c: number) => [number, number];
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __wbindgen_externrefs: WebAssembly.Table;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
