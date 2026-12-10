/* tslint:disable */
/* eslint-disable */

/**
 * Evaluate BioLang source code. Returns JSON: `{ok, value, type, output, error}`
 */
export function evaluate(source: string): string;

/**
 * Serialize one variable exactly, stopping before the response can exceed the
 * caller's byte cap. Large native exports use the streaming path in
 * `bl_runtime::value_export` instead of crossing this in-memory boundary.
 */
export function export_variable(name: string, format: string, maximum_bytes: number): Uint8Array;

/**
 * Format BioLang source into the canonical layout.
 *
 * The browser build has no language server, so without this the web workbench
 * would be the one place `bl fmt` cannot reach — and a formatter people cannot
 * rely on everywhere is one they stop running.
 */
export function format(source: string, indent: number): string;

/**
 * Convert Python, R, Jupyter, or R Markdown and return a structured validation result.
 */
export function import_source(source: string, format: string, filename: string): string;

/**
 * Initialize the WASM module (set panic hook for better error messages).
 */
export function init(): void;

/**
 * Return one bounded page of a variable. Container values are never formatted
 * wholesale: at most 100 rows and 50 columns cross the WASM boundary per call.
 */
export function inspect_variable(name: string, offset: number, limit: number): string;

/**
 * List all builtin functions. Returns JSON array of {name, signature, category}.
 */
export function list_builtins(): string;

/**
 * List all variables in the current environment. Returns JSON array.
 */
export function list_variables(): string;

/**
 * Quality metrics for a sequencing file preview, as JSON.
 *
 * Returns `null` when the format has no metrics or the sample is unusable.
 * Shared with the Desktop build through `bl-qc` so both report the same
 * numbers rather than two implementations quietly disagreeing.
 */
export function qc_metrics(kind: string, text: string): string;

/**
 * Register an optional in-memory package supplied by the embedding page.
 *
 * Modules supplied through this function remain outside the BioLang WASM
 * artifact. The default browser interpreter separately embeds the small core
 * statistics modules that are available without registration.
 */
export function register_module(path: string, source: string): void;

/**
 * Reset the interpreter state.
 */
export function reset(): void;

/**
 * Tokenize source code for syntax highlighting. Returns JSON array of token spans.
 */
export function tokenize(source: string): string;

/**
 * Validate a BioLang script or BioLang notebook without executing it.
 */
export function validate_import(source: string, notebook: boolean): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly evaluate: (a: number, b: number) => [number, number];
    readonly export_variable: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly format: (a: number, b: number, c: number) => [number, number];
    readonly import_source: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly init: () => void;
    readonly inspect_variable: (a: number, b: number, c: number, d: number) => [number, number];
    readonly list_builtins: () => [number, number];
    readonly list_variables: () => [number, number];
    readonly qc_metrics: (a: number, b: number, c: number, d: number) => [number, number];
    readonly register_module: (a: number, b: number, c: number, d: number) => void;
    readonly reset: () => void;
    readonly tokenize: (a: number, b: number) => [number, number];
    readonly validate_import: (a: number, b: number, c: number) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
