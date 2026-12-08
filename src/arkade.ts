import { Arkade, ArkAddress, InMemoryContractRepository, type arkade, type IContractManager, type VirtualCoin } from "@arkade-os/sdk";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { CompileResult } from "./contracts.ts";
import { spendPreimage, type Signer } from "./keys.ts";

export const OPERATOR_URL = "https://mutinynet.arkade.sh";
export const explorerTx = (txid: string) => `https://explorer.mutinynet.arkade.sh/tx/${txid}`;

export const PAIRS = {
    bitcoinAndEthereum: ["bitcoin", "ethereum"],
    bitcoinAndDevice: ["bitcoin", "device"],
    ethereumAndDevice: ["ethereum", "device"],
} as const;
export type PairFn = keyof typeof PAIRS;

export type Vault = arkade.ArkadeContract;
export type Witness = (preimage: Uint8Array | null) => Promise<Uint8Array[]>;

export const pairWitness =
    (pair: Signer[]): Witness =>
    async (preimage) =>
        preimage ? Promise.all(pair.map((s) => s.signPreimage(preimage))) : pair.map(() => new Uint8Array(64));

// The passkey signs a random challenge, so the assertion does not depend on the built transaction.
export const unlockWitness =
    (assert: () => Promise<Uint8Array[]>): Witness =>
    async (preimage) =>
        preimage ? assert() : [new Uint8Array(37), new Uint8Array(100), new Uint8Array(64)];

export function connect(contractManager?: IContractManager): Promise<Arkade> {
    const service = { operatorUrl: OPERATOR_URL };
    return contractManager
        ? Arkade.connect({ service, contractManager })
        : Arkade.connect({ service, storage: { contractRepository: new InMemoryContractRepository() } });
}

export async function buildVaults(
    ark: Arkade,
    compiled: { cross: CompileResult; passkey: CompileResult },
    keys: { bitcoinKey: Uint8Array; ethereumKey: Uint8Array; deviceKey: Uint8Array; passkey?: Uint8Array },
): Promise<{ cross: Vault; passkey?: Vault }> {
    const { passkey: passkeyKey, ...keyArgs } = keys;
    const cross = ark.contract(compiled.cross.program, keyArgs);
    await cross.register({ label: "CrossCurveVault" });
    if (!passkeyKey) return { cross };
    const passkey = ark.contract(compiled.passkey.program, { passkey: passkeyKey, ...keyArgs });
    await passkey.register({ label: "PasskeyVault" });
    return { cross, passkey };
}

export function arkadeDestination(text: string): Uint8Array {
    let address: ArkAddress | undefined;
    try {
        address = ArkAddress.decode(text.trim());
    } catch {
        address = undefined;
    }
    if (address?.hrp !== "tark") throw new Error("Paste a mutinynet Arkade address. It starts with tark1.");
    return address.pkScript;
}

// Same rule the SDK applies in .from(): it refuses swept coins and coins at or past expiry.
export const movable = (coins: VirtualCoin[], now = Date.now()) =>
    coins.filter((c) => !c.isSwept && !(c.expiresAt && now >= new Date(c.expiresAt).getTime()));

// The signed message names the ark input, which exists only once the transaction is built.
export async function spendWhole(
    vault: Vault,
    fn: string,
    coin: VirtualCoin,
    destination: Uint8Array,
    witness: Witness,
): Promise<string> {
    const functions = vault.functions as unknown as arkade.CallableFunctions;
    const call = (args: Uint8Array[]) =>
        functions[fn]({ arkadeScript: args }).from(coin).to(destination, BigInt(coin.value));
    const { arkTx } = await call(await witness(null)).build();
    const input = arkTx.getInput(0);
    const preimage = spendPreimage(bytesToHex(input.txid!), input.index!, destination);
    return (await call(await witness(preimage)).send()).txid;
}
