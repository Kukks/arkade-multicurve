import { arkade } from "@arkade-os/sdk";
import { bytesToHex } from "@noble/hashes/utils.js";
import { curveOfKey, type Curve } from "./keys.ts";

type Token = string | number | bigint | Uint8Array;
export interface SourceMapEntry {
    asm: [number, number];
    start: [number, number];
    message?: string;
}
export interface AsmOp {
    text: string;
    key?: Curve;
}
export interface AsmLine {
    line: number;
    text: string;
    message?: string;
    ops: AsmOp[];
}
export type AsmValues = Record<string, { hex: string; curve?: Curve }>;

const op = (token: Token, values: AsmValues): AsmOp => {
    if (token instanceof Uint8Array) return { text: bytesToHex(token) };
    if (typeof token !== "string") return { text: String(token) };
    const value = token.startsWith("$") ? values[token.slice(1)] : undefined;
    return value ? { text: value.hex, key: value.curve } : { text: token };
};

/** One entry per source statement, its opcodes in order; opcodes the map skips get a line of their own. */
export function asmLines(
    script: { asm: readonly Token[]; sourceMap?: readonly SourceMapEntry[] },
    source: string,
    values: AsmValues,
): AsmLine[] {
    const sourceLines = source.split("\n");
    const lines: AsmLine[] = [];
    let at = 0;
    const gap = (to: number) => {
        if (to > at) lines.push({ line: 0, text: "", ops: script.asm.slice(at, to).map((t) => op(t, values)) });
    };
    for (const entry of script.sourceMap ?? []) {
        gap(entry.asm[0]);
        lines.push({
            line: entry.start[0],
            text: sourceLines[entry.start[0] - 1]?.trim() ?? "",
            message: entry.message,
            ops: script.asm.slice(entry.asm[0], entry.asm[1]).map((t) => op(t, values)),
        });
        at = entry.asm[1];
    }
    gap(script.asm.length);
    return lines;
}

/** A script's opcodes as the indexer returned them, each pushed key marked with its scheme. */
export const scriptOps = (script: Uint8Array): AsmOp[] =>
    arkade.ArkadeScript.decode(script).map((token) =>
        token instanceof Uint8Array ? { text: bytesToHex(token), key: curveOfKey(token) } : { text: String(token) },
    );
