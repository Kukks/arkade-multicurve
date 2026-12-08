import { derToCompact, lowS, p256ArkadeKey } from "./keys.ts";
import type { SavedPasskey } from "./keystore.ts";

const toBase64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (text: string) =>
    Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

type WebAuthnScope = {
    PublicKeyCredential?: unknown;
    AuthenticatorAttestationResponse?: { prototype?: { getPublicKey?: unknown } };
};

// createPasskey reads the key through getPublicKey(), which some WebAuthn browsers lack.
export const canCreatePasskey = (scope: WebAuthnScope = globalThis) =>
    typeof scope.PublicKeyCredential === "function" &&
    typeof scope.AuthenticatorAttestationResponse?.prototype?.getPublicKey === "function";

export async function createPasskey(): Promise<SavedPasskey> {
    const credential = (await navigator.credentials.create({
        publicKey: {
            rp: { name: "Arkade multi-curve demo" },
            user: {
                id: crypto.getRandomValues(new Uint8Array(16)),
                name: "Arkade multi-curve demo",
                displayName: "Arkade multi-curve demo",
            },
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
        },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error("No passkey was created.");
    const spki = (credential.response as AuthenticatorAttestationResponse).getPublicKey();
    if (!spki) throw new Error("This authenticator did not share its public key.");
    const key = await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    return { credentialId: toBase64url(new Uint8Array(credential.rawId)), arkadeKey: p256ArkadeKey(raw) };
}

export async function assertPasskey(credentialId: string): Promise<[Uint8Array, Uint8Array, Uint8Array]> {
    const credential = (await navigator.credentials.get({
        publicKey: {
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            allowCredentials: [{ type: "public-key", id: fromBase64url(credentialId) }],
            userVerification: "required",
        },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error("The passkey did not sign.");
    const response = credential.response as AuthenticatorAssertionResponse;
    return [
        new Uint8Array(response.authenticatorData),
        new Uint8Array(response.clientDataJSON),
        lowS(derToCompact(new Uint8Array(response.signature))),
    ];
}
