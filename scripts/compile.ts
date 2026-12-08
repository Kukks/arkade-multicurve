import { writeFileSync } from "node:fs";
import { compileVaults, VAULT_ENTRIES } from "../src/contracts.ts";
import { CONTRACT_FILES } from "./files.ts";

const results = await compileVaults(CONTRACT_FILES);
for (const [key, result] of Object.entries(results)) {
    const out = new URL(`../${VAULT_ENTRIES[key as keyof typeof VAULT_ENTRIES].replace(/\.ark$/, ".json")}`, import.meta.url);
    writeFileSync(out, JSON.stringify(result.artifact, null, 2) + "\n");
    console.log(`wrote ${out.pathname} ${result.artifact.codeHash}`);
}
