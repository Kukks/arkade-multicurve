import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTRACT_FILES } from "../src/contract-files.ts";
import { compileVaults } from "../src/contracts.ts";

const committed = (name: string) =>
    JSON.parse(readFileSync(new URL(`../contracts/${name}.json`, import.meta.url), "utf8"));

describe("vault contracts", async () => {
    const { cross, passkey } = await compileVaults(CONTRACT_FILES);

    it("compiles both vaults with no errors", () => {
        expect(Object.keys(cross.program.functions)).toEqual([
            "bitcoinAndEthereum",
            "bitcoinAndDevice",
            "ethereumAndDevice",
            "recover",
        ]);
        expect(Object.keys(passkey.program.functions)).toEqual(["unlock", "recover"]);
        const all = [...cross.diagnostics, ...passkey.diagnostics];
        expect(all.filter((d) => d.severity === "error")).toEqual([]);
    });

    it("committed artifacts match the compiler", () => {
        expect(cross.artifact.codeHash).toBe(committed("cross_curve_vault").codeHash);
        expect(passkey.artifact.codeHash).toBe(committed("passkey_vault").codeHash);
    });

    it("each pair checks two curves", () => {
        for (const fn of ["bitcoinAndEthereum", "bitcoinAndDevice", "ethereumAndDevice"]) {
            const asm = cross.program.functions[fn].arkadeScript!.asm;
            expect(asm.filter((t) => t === "CHECKSIGFROMSTACK")).toHaveLength(2);
        }
    });
});
