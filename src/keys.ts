import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, hexToBytes } from "@noble/hashes/utils.js";

export type Curve = "schnorr-secp256k1" | "ecdsa-secp256k1" | "ecdsa-p256";

export interface Signer {
    arkadeKey: Uint8Array;
    curve: Curve;
    signPreimage(preimage: Uint8Array): Promise<Uint8Array>;
}

const TAG_ECDSA_SECP256K1 = 0x10;
const TAG_ECDSA_P256 = 0x11;

/** The scheme checkSigFromStack reads from a key's bytes: 32 is Schnorr, a tag byte then 33 is ECDSA. */
export function curveOfKey(key: Uint8Array): Curve | undefined {
    if (key.length === 32) return "schnorr-secp256k1";
    if (key.length !== 34) return undefined;
    if (key[0] === TAG_ECDSA_SECP256K1) return "ecdsa-secp256k1";
    if (key[0] === TAG_ECDSA_P256) return "ecdsa-p256";
    return undefined;
}

// The VM refuses high-S ECDSA; (r, n - s) signs the same message.
export function lowS(sig: Uint8Array): Uint8Array {
    const s = p256.Signature.fromBytes(sig, "compact");
    if (!s.hasHighS()) return sig;
    return new p256.Signature(s.r, p256.Point.CURVE().n - s.s).toBytes("compact");
}

export const compressP256 = (raw65: Uint8Array) => p256.Point.fromBytes(raw65).toBytes(true);
export const p256ArkadeKey = (raw65: Uint8Array) => concatBytes(Uint8Array.of(TAG_ECDSA_P256), compressP256(raw65));

export function schnorrSigner(secret: Uint8Array): Signer {
    return {
        arkadeKey: schnorr.getPublicKey(secret),
        curve: "schnorr-secp256k1",
        signPreimage: async (preimage) => schnorr.sign(sha256(preimage), secret),
    };
}

export function ecdsaSigner(secret: Uint8Array): Signer {
    return {
        arkadeKey: concatBytes(Uint8Array.of(TAG_ECDSA_SECP256K1), secp256k1.getPublicKey(secret, true)),
        curve: "ecdsa-secp256k1",
        signPreimage: async (preimage) => secp256k1.sign(sha256(preimage), secret, { prehash: false, lowS: true }),
    };
}

// WebCrypto hashes what it signs, so it is handed the preimage itself.
export async function p256Signer(pair: CryptoKeyPair): Promise<Signer> {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return {
        arkadeKey: p256ArkadeKey(raw),
        curve: "ecdsa-p256",
        signPreimage: async (preimage) =>
            lowS(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new Uint8Array(preimage)))),
    };
}

/** What CrossCurveVault signs: txid (internal byte order) ‖ vout LE32 ‖ witness program ‖ version. */
export function spendPreimage(txidDisplay: string, vout: number, destination: Uint8Array): Uint8Array {
    if (destination.length !== 34 || destination[0] !== 0x51 || destination[1] !== 0x20) {
        throw new Error("destination must be P2TR");
    }
    const voutLe = new Uint8Array(4);
    new DataView(voutLe.buffer).setUint32(0, vout, true);
    return concatBytes(hexToBytes(txidDisplay).reverse(), voutLe, destination.slice(2), Uint8Array.of(1));
}
