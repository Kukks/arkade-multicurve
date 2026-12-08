import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { ecdsaSigner, p256Signer, schnorrSigner, type Signer } from "./keys.ts";

export type KeyName = "schnorr" | "ecdsa" | "p256";

function secret(name: string): Uint8Array {
    const slot = `multicurve:${name}`;
    const saved = localStorage.getItem(slot);
    if (saved) return hexToBytes(saved);
    const fresh = secp256k1.utils.randomSecretKey();
    localStorage.setItem(slot, bytesToHex(fresh));
    return fresh;
}

const done = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

// IndexedDB stores the CryptoKeyPair itself, so the private key is never exported.
async function p256KeyPair(): Promise<CryptoKeyPair> {
    const open = indexedDB.open("multicurve", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    const db = await done(open);
    const saved = await done(db.transaction("keys").objectStore("keys").get("device"));
    if (saved) return saved as CryptoKeyPair;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await done(db.transaction("keys", "readwrite").objectStore("keys").put(pair, "device"));
    return pair;
}

// The storage slots keep their first-release names; renaming them would give returning browsers new keys.
export async function loadSigners(): Promise<Record<KeyName, Signer>> {
    return {
        schnorr: schnorrSigner(secret("bitcoin")),
        ecdsa: ecdsaSigner(secret("ethereum")),
        p256: await p256Signer(await p256KeyPair()),
    };
}
