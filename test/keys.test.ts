import { describe, expect, it } from "vitest";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { ecdsaSigner, lowS, p256Signer, schnorrSigner, spendPreimage } from "../src/keys.ts";

const P2TR = concatBytes(Uint8Array.of(0x51, 0x20), new Uint8Array(32).fill(7));
const newP256 = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);

describe("spend message", () => {
    it("spend preimage reverses the txid and packs vout little-endian", () => {
        const pre = spendPreimage("aa".repeat(31) + "bb", 3, P2TR);
        expect(pre).toHaveLength(69);
        expect(pre[0]).toBe(0xbb);
        expect([...pre.slice(32, 36)]).toEqual([3, 0, 0, 0]);
        expect(pre.slice(36, 68)).toEqual(P2TR.slice(2));
        expect(pre[68]).toBe(1);
    });

    it("refuses a non-P2TR destination", () => {
        const p2wpkh = concatBytes(Uint8Array.of(0x00, 0x14), new Uint8Array(20));
        expect(() => spendPreimage("aa".repeat(32), 0, p2wpkh)).toThrow(/P2TR/);
    });
});

describe("signers", () => {
    const pre = spendPreimage("cd".repeat(32), 0, P2TR);
    const message = sha256(pre);

    it("each signer verifies over sha256(preimage)", async () => {
        const schnorrKey = schnorrSigner(secp256k1.utils.randomSecretKey());
        expect(schnorrKey.arkadeKey).toHaveLength(32);
        expect(schnorr.verify(await schnorrKey.signPreimage(pre), message, schnorrKey.arkadeKey)).toBe(true);

        const ecdsaKey = ecdsaSigner(secp256k1.utils.randomSecretKey());
        expect(ecdsaKey.arkadeKey).toHaveLength(34);
        expect(ecdsaKey.arkadeKey[0]).toBe(0x10);
        const k1Sig = await ecdsaKey.signPreimage(pre);
        expect(secp256k1.verify(k1Sig, message, ecdsaKey.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);

        const p256Key = await p256Signer(await newP256());
        expect(p256Key.arkadeKey).toHaveLength(34);
        expect(p256Key.arkadeKey[0]).toBe(0x11);
        const p256Sig = await p256Key.signPreimage(pre);
        expect(p256.verify(p256Sig, message, p256Key.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);

        expect([schnorrKey.curve, ecdsaKey.curve, p256Key.curve]).toEqual(["schnorr-secp256k1", "ecdsa-secp256k1", "ecdsa-p256"]);
    });

    it("P-256 signatures are low-S", async () => {
        const p256Key = await p256Signer(await newP256());
        for (let i = 0; i < 32; i++) {
            const sig = await p256Key.signPreimage(pre);
            expect(p256.verify(sig, message, p256Key.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);
        }
        const n = p256.Point.CURVE().n;
        const highS = new p256.Signature(1n, n - 1n).toBytes("compact");
        expect(lowS(highS)).toEqual(new p256.Signature(1n, 1n).toBytes("compact"));
    });
});
