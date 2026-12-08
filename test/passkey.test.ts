import { describe, expect, it } from "vitest";
import { canCreatePasskey } from "../src/passkey.ts";

class WithPublicKey {
    getPublicKey() {
        return null;
    }
}

describe("canCreatePasskey", () => {
    it("needs PublicKeyCredential and an attestation response with getPublicKey()", () => {
        expect(canCreatePasskey({})).toBe(false);
        expect(canCreatePasskey({ PublicKeyCredential: class {} })).toBe(false);
        expect(canCreatePasskey({ PublicKeyCredential: class {}, AuthenticatorAttestationResponse: class {} })).toBe(false);
        expect(canCreatePasskey({ PublicKeyCredential: class {}, AuthenticatorAttestationResponse: WithPublicKey })).toBe(true);
    });
});
