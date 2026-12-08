import {
    Arkade,
    ArkAddress,
    Extension,
    ExtensionNotFoundError,
    InMemoryContractRepository,
    RestIndexerProvider,
    Transaction,
    type arkade,
    type EmulatorPacket,
    type IContractManager,
    type IndexerProvider,
    type VirtualCoin,
} from "@arkade-os/sdk";
import { bytesToHex } from "@noble/hashes/utils.js";
import { RawWitness } from "@scure/btc-signer";
import type { CompileResult } from "./contracts.ts";
import { spendPreimage, type Curve, type Signer } from "./keys.ts";

export const OPERATOR_URL = "https://mutinynet.arkade.sh";
export const explorerTx = (txid: string) => `https://explorer.mutinynet.arkade.sh/tx/${txid}`;

export const PAIRS = {
    schnorrAndEcdsa: ["schnorr", "ecdsa"],
    schnorrAndP256: ["schnorr", "p256"],
    ecdsaAndP256: ["ecdsa", "p256"],
} as const;
export type PairFn = keyof typeof PAIRS;

// Each pair function names a signature after the key that checks it: schnorrSig against schnorrKey.
export const sigCurve = (fn: PairFn, name: string, curves: readonly Curve[]): Curve | undefined =>
    curves[PAIRS[fn].findIndex((key) => name === `${key}Sig`)];

export type Vault = arkade.ArkadeContract;
export type Witness = (preimage: Uint8Array | null) => Promise<Uint8Array[]>;

export const pairWitness =
    (pair: Signer[]): Witness =>
    async (preimage) =>
        preimage ? Promise.all(pair.map((s) => s.signPreimage(preimage))) : pair.map(() => new Uint8Array(64));

export function connect(contractManager?: IContractManager): Promise<Arkade> {
    const service = { operatorUrl: OPERATOR_URL };
    return contractManager
        ? Arkade.connect({ service, contractManager })
        : Arkade.connect({ service, storage: { contractRepository: new InMemoryContractRepository() } });
}

export async function buildVaults(
    ark: Arkade,
    compiled: { cross: CompileResult },
    keys: { schnorrKey: Uint8Array; ecdsaKey: Uint8Array; p256Key: Uint8Array },
): Promise<{ cross: Vault }> {
    const cross = ark.contract(compiled.cross.program, keys);
    await cross.register({ label: "CrossCurveVault" });
    return { cross };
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

export interface ScriptAndWitness {
    script: Uint8Array;
    witness: Uint8Array[];
}

/** The Arkade Script and witness that input 0 carries in the transaction's ARK OP_RETURN output. */
export function txScriptAndWitness(psbtBase64: string, txid: string): ScriptAndWitness {
    const tx = Transaction.fromPSBT(Uint8Array.from(atob(psbtBase64), (c) => c.charCodeAt(0)), { allowUnknown: true });
    if (tx.id !== txid) throw new Error(`The indexer returned a different transaction, ${tx.id}, for ${txid}.`);
    let packet: EmulatorPacket | null = null;
    try {
        packet = Extension.fromTx(tx).getEmulatorPacket();
    } catch (e) {
        if (!(e instanceof ExtensionNotFoundError)) throw e;
    }
    const entry = packet?.entries.find((e) => e.vin === 0);
    if (!entry) throw new Error("This transaction carries no Arkade Script.");
    return { script: entry.script, witness: entry.witness?.length ? RawWitness.decode(entry.witness) : [] };
}

// A fresh spend can reach the page before the indexer serves it, which answers with no transactions.
export async function indexedScriptAndWitness(
    txid: string,
    indexer: Pick<IndexerProvider, "getVirtualTxs"> = new RestIndexerProvider(OPERATOR_URL),
    timeoutMs = 15_000,
    intervalMs = 1_500,
): Promise<ScriptAndWitness> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const [psbt] = (await indexer.getVirtualTxs([txid])).txs;
        if (psbt) return txScriptAndWitness(psbt, txid);
        if (Date.now() + intervalMs > deadline) {
            throw new Error(
                `The operator's indexer has not returned this transaction after ${timeoutMs / 1000} seconds. Close and reopen to try again.`,
            );
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
}
