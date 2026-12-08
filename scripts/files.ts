import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../contracts/", import.meta.url);

export const CONTRACT_FILES: Record<string, string> = Object.fromEntries(
    readdirSync(dir)
        .filter((f) => f.endsWith(".ark"))
        .map((f) => [`contracts/${f}`, readFileSync(new URL(f, dir), "utf8")]),
);
