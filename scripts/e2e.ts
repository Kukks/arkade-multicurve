// Live mutinynet run: passkey unlock, every 2-of-3 pair, one refused spend. Writes src/recorded-run.json.
// Usage: SPIKE_ENV=<path to a .env holding SPIKE_SECRET=<hex>> npm run e2e
import "fake-indexeddb/auto";
import { EventSource } from "eventsource";
import { readFileSync, writeFileSync } from "node:fs";
import { ArkAddress, SingleKey, Wallet } from "@arkade-os/sdk";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { connect, buildVaults, OPERATOR_URL, PAIRS, pairWitness, spendWhole, unlockWitness, type PairFn, type Vault } from "../src/arkade.ts";
import { compileVaults } from "../src/contracts.ts";
import { bitcoinSigner, deviceSigner, ethereumSigner, type Signer } from "../src/keys.ts";
import { CONTRACT_FILES } from "./files.ts";

globalThis.EventSource ??= EventSource as never;

const secret = readFileSync(process.env.SPIKE_ENV!, "utf8").match(/SPIKE_SECRET=([0-9a-f]{64})/)![1];
const wallet = await Wallet.create({ identity: SingleKey.fromHex(secret), service: { operatorUrl: OPERATOR_URL } });
const manager = await wallet.getContractManager();
const ark = await connect(manager);
const walletScript = ArkAddress.decode(await wallet.getAddress()).pkScript;

const p256 = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
const signers: Record<"bitcoin" | "ethereum" | "device", Signer> = {
    bitcoin: bitcoinSigner(secp256k1.utils.randomSecretKey()),
    ethereum: ethereumSigner(secp256k1.utils.randomSecretKey()),
    device: await deviceSigner(await p256()),
};
const passkey = await deviceSigner(await p256());

// Same bytes a platform authenticator returns for an ES256 assertion, signature already r‖s low-S.
async function assertion(): Promise<Uint8Array[]> {
    const challenge = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const clientDataJSON = utf8ToBytes(
        JSON.stringify({ type: "webauthn.get", challenge, origin: "https://kukks.github.io", crossOrigin: false }),
    );
    const authenticatorData = concatBytes(sha256(utf8ToBytes("kukks.github.io")), Uint8Array.of(0x05, 0, 0, 0, 1));
    const signature = await passkey.signPreimage(concatBytes(authenticatorData, sha256(clientDataJSON)));
    return [authenticatorData, clientDataJSON, signature];
}

async function waitForCoin(vault: Vault, txid: string) {
    for (let i = 0; i < 60; i++) {
        const coin = (await vault.getUtxos()).find((c) => c.txid === txid);
        if (coin) return coin;
        if (i % 5 === 4) await manager.refreshVtxos({ scripts: [Buffer.from(vault.pkScript).toString("hex")], after: 0 });
        await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`no coin from ${txid}`);
}

const compiled = await compileVaults(CONTRACT_FILES);
const vaults = await buildVaults(ark, compiled, {
    bitcoinKey: signers.bitcoin.arkadeKey,
    ethereumKey: signers.ethereum.arkadeKey,
    deviceKey: signers.device.arkadeKey,
    passkey: passkey.arkadeKey,
});
const passkeyVault = vaults.passkey!;
const steps: { fn: string; curves: string[]; to: string; txid: string }[] = [];
let rejected: { fn: string; reason: string } | undefined;

const fundTxid = await wallet.send({ address: passkeyVault.address, amount: 3000 });
console.log("funded PasskeyVault", fundTxid);
let last = await spendWhole(passkeyVault, "unlock", await waitForCoin(passkeyVault, fundTxid), vaults.cross.pkScript,
    unlockWitness(assertion));
steps.push({ fn: "unlock", curves: [passkey.curve], to: "CrossCurveVault", txid: last });
console.log("unlock", last);

const destinations: Record<PairFn, Uint8Array> = {
    bitcoinAndEthereum: vaults.cross.pkScript,
    bitcoinAndDevice: vaults.cross.pkScript,
    ethereumAndDevice: walletScript,
};
for (const fn of Object.keys(PAIRS) as PairFn[]) {
    const coin = await waitForCoin(vaults.cross, last);
    const pair = PAIRS[fn].map((name) => signers[name]);
    if (fn === "bitcoinAndDevice") {
        const signed = pairWitness(pair);
        const elsewhere = async (pre: Uint8Array | null) =>
            signed(pre && concatBytes(pre.slice(0, 36), walletScript.slice(2), pre.slice(68)));
        try {
            await spendWhole(vaults.cross, fn, coin, destinations[fn], elsewhere);
            throw new Error("a spend signed for another destination was accepted");
        } catch (e) {
            if (String(e).includes("was accepted")) throw e;
            rejected = { fn, reason: String((e as Error).message ?? e).slice(0, 240) };
            console.log("refused as expected:", rejected.reason);
        }
    }
    last = await spendWhole(vaults.cross, fn, coin, destinations[fn], pairWitness(pair));
    const to = destinations[fn] === walletScript ? "a wallet" : "CrossCurveVault";
    steps.push({ fn, curves: pair.map((s) => s.curve), to, txid: last });
    console.log(fn, last);
}

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
writeFileSync(
    new URL("../src/recorded-run.json", import.meta.url),
    JSON.stringify(
        {
            network: "mutinynet",
            date: new Date().toISOString(),
            sdk: pkg.dependencies["@arkade-os/sdk"],
            compiler: pkg.dependencies["@arkade-os/compiler"],
            addresses: { passkeyVault: passkeyVault.address, crossCurveVault: vaults.cross.address },
            steps,
            rejected,
        },
        null,
        2,
    ) + "\n",
);
console.log("wrote src/recorded-run.json");
process.exit(0);
