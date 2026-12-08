import { compile } from "@arkade-os/sdk/compiler";

export type CompileResult = Awaited<ReturnType<typeof compile>>;

export const VAULT_ENTRIES = {
    cross: "contracts/cross_curve_vault.ark",
    passkey: "contracts/passkey_vault.ark",
} as const;

export async function compileVaults(
    files: Record<string, string>,
): Promise<{ cross: CompileResult; passkey: CompileResult }> {
    const [cross, passkey] = await Promise.all([
        compile({ entry: VAULT_ENTRIES.cross, files }),
        compile({ entry: VAULT_ENTRIES.passkey, files }),
    ]);
    return { cross, passkey };
}
