// Vite-only: Node scripts read the same files with `scripts/files.ts`.
const raw = import.meta.glob<string>("../contracts/*.ark", { query: "?raw", import: "default", eager: true });

export const CONTRACT_FILES: Record<string, string> = Object.fromEntries(
    Object.entries(raw).map(([path, source]) => [path.replace(/^\.\.\//, ""), source]),
);
