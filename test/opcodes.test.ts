import { describe, expect, it } from "vitest";
import { CONTRACT_FILES } from "../src/contract-files.ts";
import { compileVaults } from "../src/contracts.ts";
import { asmLines } from "../src/opcodes.ts";

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
const values = {
    bitcoinKey: { hex: hex(Array(32).fill(0xaa)), curve: "schnorr-secp256k1" as const },
    ethereumKey: { hex: hex([0x10, 0x02, ...Array(32).fill(0xbb)]), curve: "ecdsa-secp256k1" as const },
    deviceKey: { hex: hex([0x11, 0x03, ...Array(32).fill(0xcc)]), curve: "ecdsa-p256" as const },
};

describe("asmLines", async () => {
    const { cross } = await compileVaults(CONTRACT_FILES);
    const source = CONTRACT_FILES["contracts/cross_curve_vault.ark"];
    const script = cross.program.functions.bitcoinAndDevice.arkadeScript!;

    it("marks the P-256 key in bitcoinAndDevice", () => {
        const line = asmLines(script, source, values).find((l) => l.text.includes("deviceKey"))!;
        const key = line.ops.find((op) => op.key === "ecdsa-p256")!;
        expect(key.text.startsWith("11")).toBe(true);
        expect(line.ops.map((op) => op.text)).toContain("CHECKSIGFROMSTACK");
    });

    it("groups every opcode under a source line", () => {
        const lines = asmLines(script, source, values);
        expect(lines.reduce((n, l) => n + l.ops.length, 0)).toBe(script.asm.length);
    });
});
