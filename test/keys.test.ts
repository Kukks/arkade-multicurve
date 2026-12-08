import { describe, expect, it } from "vitest";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
    bitcoinSigner,
    derToCompact,
    deviceSigner,
    ethereumSigner,
    lowS,
    spendPreimage,
    webauthnMessage,
} from "../src/keys.ts";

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
        const bitcoin = bitcoinSigner(secp256k1.utils.randomSecretKey());
        expect(bitcoin.arkadeKey).toHaveLength(32);
        expect(schnorr.verify(await bitcoin.signPreimage(pre), message, bitcoin.arkadeKey)).toBe(true);

        const ethereum = ethereumSigner(secp256k1.utils.randomSecretKey());
        expect(ethereum.arkadeKey).toHaveLength(34);
        expect(ethereum.arkadeKey[0]).toBe(0x10);
        const k1Sig = await ethereum.signPreimage(pre);
        expect(secp256k1.verify(k1Sig, message, ethereum.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);

        const device = await deviceSigner(await newP256());
        expect(device.arkadeKey).toHaveLength(34);
        expect(device.arkadeKey[0]).toBe(0x11);
        const p256Sig = await device.signPreimage(pre);
        expect(p256.verify(p256Sig, message, device.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);

        expect([bitcoin.curve, ethereum.curve, device.curve]).toEqual(["schnorr-secp256k1", "ecdsa-secp256k1", "ecdsa-p256"]);
    });

    it("P-256 signatures are low-S", async () => {
        const device = await deviceSigner(await newP256());
        for (let i = 0; i < 32; i++) {
            const sig = await device.signPreimage(pre);
            expect(p256.verify(sig, message, device.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);
        }
        const n = p256.Point.CURVE().n;
        const highS = new p256.Signature(1n, n - 1n).toBytes("compact");
        expect(lowS(highS)).toEqual(new p256.Signature(1n, 1n).toBytes("compact"));
    });
});

describe("WebAuthn", () => {
    it("derToCompact handles 70–72 byte DER", () => {
        const seen = new Set<number>();
        for (let i = 0; i < 400; i++) {
            const der = p256.sign(sha256(Uint8Array.of(i)), p256.utils.randomSecretKey(), { prehash: false, lowS: false, format: "der" });
            seen.add(der.length);
            expect(derToCompact(der)).toEqual(p256.Signature.fromBytes(der, "der").toBytes("compact"));
        }
        expect([70, 71, 72].every((length) => seen.has(length))).toBe(true);
    });

    it("webauthnMessage matches a WebCrypto ES256 signature over authData ‖ sha256(clientData)", async () => {
        const pair = await newP256();
        const device = await deviceSigner(pair);
        const authenticatorData = concatBytes(sha256(utf8ToBytes("kukks.github.io")), Uint8Array.of(0x05, 0, 0, 0, 1));
        const clientDataJSON = utf8ToBytes(JSON.stringify({ type: "webauthn.get", challenge: "AA", origin: "https://kukks.github.io" }));
        const sig = await device.signPreimage(concatBytes(authenticatorData, sha256(clientDataJSON)));
        const message = webauthnMessage(authenticatorData, clientDataJSON);
        expect(p256.verify(sig, message, device.arkadeKey.slice(1), { prehash: false, lowS: true })).toBe(true);
    });
});
