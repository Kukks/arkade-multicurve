import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTRACT_FILES } from "../src/contract-files.ts";
import { compileVaults } from "../src/contracts.ts";

const committed = (name: string) =>
    JSON.parse(readFileSync(new URL(`../contracts/${name}.json`, import.meta.url), "utf8"));

describe("vault contracts", async () => {
    const { cross } = await compileVaults(CONTRACT_FILES);

    it("compiles the vault with no errors", () => {
        expect(Object.keys(cross.program.functions)).toEqual([
            "bitcoinAndEthereum",
            "bitcoinAndDevice",
            "ethereumAndDevice",
            "recover",
        ]);
        expect(cross.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    });

    it("committed artifact matches the compiler", () => {
        expect(cross.artifact.codeHash).toBe(committed("cross_curve_vault").codeHash);
    });

    it("each pair checks two curves", () => {
        for (const fn of ["bitcoinAndEthereum", "bitcoinAndDevice", "ethereumAndDevice"]) {
            const asm = cross.program.functions[fn].arkadeScript!.asm;
            expect(asm.filter((t) => t === "CHECKSIGFROMSTACK")).toHaveLength(2);
        }
    });
});
