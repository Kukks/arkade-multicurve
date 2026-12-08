import { Transaction } from "@arkade-os/sdk";
import { p256 } from "@noble/curves/nist.js";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { indexedScriptAndWitness, sigCurve, txScriptAndWitness, type PairFn } from "../src/arkade.ts";
import { CONTRACT_FILES } from "../src/contract-files.ts";
import { compileVaults } from "../src/contracts.ts";
import { spendPreimage, type Curve } from "../src/keys.ts";
import { scriptOps } from "../src/opcodes.ts";
import run from "../src/recorded-run.json";
import fixtures from "./fixtures/indexer-psbts.json";

const verify: Record<Curve, (sig: Uint8Array, digest: Uint8Array, key: Uint8Array) => boolean> = {
    "schnorr-secp256k1": (sig, digest, key) => schnorr.verify(sig, digest, key),
    "ecdsa-secp256k1": (sig, digest, key) => secp256k1.verify(sig, digest, key.slice(1), { prehash: false }),
    "ecdsa-p256": (sig, digest, key) => p256.verify(sig, digest, key.slice(1), { prehash: false }),
};
const spends = fixtures.spends.map((s) => ({
    ...s,
    fn: s.fn as PairFn,
    curves: run.steps.find((step) => step.txid === s.txid)!.curves as Curve[],
}));

describe("txScriptAndWitness", async () => {
    const { cross } = await compileVaults(CONTRACT_FILES);

    it("returns each recorded spend's Arkade Script and its two 64-byte signatures", () => {
        for (const s of spends) {
            const { script, witness } = txScriptAndWitness(s.psbt, s.txid);
            const ops = scriptOps(script);
            expect(witness.map((item) => item.length)).toEqual([64, 64]);
            expect(ops.filter((op) => op.text === "CHECKSIGFROMSTACK")).toHaveLength(2);
            expect(ops.flatMap((op) => (op.key ? [op.key] : [])).sort()).toEqual([...s.curves].sort());
        }
    });

    it("names the witness items in stack order, each verified by the key of its scheme", () => {
        for (const s of spends) {
            const { script, witness } = txScriptAndWitness(s.psbt, s.txid);
            const tx = Transaction.fromPSBT(Uint8Array.from(atob(s.psbt), (c) => c.charCodeAt(0)), { allowUnknown: true });
            const input = tx.getInput(0);
            const digest = sha256(spendPreimage(bytesToHex(input.txid!), input.index!, tx.getOutput(0).script!));
            const names = cross.program.functions[s.fn].arkadeScript!.witness!.map(String);
            expect(names).toHaveLength(witness.length);
            names.forEach((name, i) => {
                const curve = sigCurve(s.fn, name, s.curves)!;
                const key = scriptOps(script).find((op) => op.key === curve)!;
                expect(verify[curve](witness[i], digest, hexToBytes(key.text))).toBe(true);
            });
        }
    });

    it("refuses a transaction with no ARK output, or one returned for another txid", () => {
        const { checkpoint } = fixtures;
        expect(() => txScriptAndWitness(checkpoint.psbt, checkpoint.txid)).toThrow("no Arkade Script");
        expect(() => txScriptAndWitness(spends[0].psbt, spends[1].txid)).toThrow("a different transaction");
    });
});

describe("indexedScriptAndWitness", () => {
    const [s] = spends;
    const lagging = (empty: number) => {
        let calls = 0;
        return { getVirtualTxs: async () => ({ txs: calls++ < empty ? [] : [s.psbt] }) };
    };

    it("retries while the indexer has not returned the transaction yet", async () => {
        const { witness } = await indexedScriptAndWitness(s.txid, lagging(2), 1000, 1);
        expect(witness).toHaveLength(2);
    });

    it("fails closed once the wait runs out", async () => {
        await expect(indexedScriptAndWitness(s.txid, lagging(Infinity), 20, 1)).rejects.toThrow("has not returned");
    });
});
