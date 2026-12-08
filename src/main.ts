import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./style.css";
import type { Arkade, VirtualCoin } from "@arkade-os/sdk";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
    arkadeDestination,
    buildVaults,
    connect,
    explorerTx,
    movable,
    PAIRS,
    pairWitness,
    spendWhole,
    unlockWitness,
    type PairFn,
    type Vault,
} from "./arkade.ts";
import { CONTRACT_FILES } from "./contract-files.ts";
import { compileVaults, VAULT_ENTRIES, type CompileResult } from "./contracts.ts";
import type { Curve } from "./keys.ts";
import { loadPasskey, loadSigners, savePasskey } from "./keystore.ts";
import { asmLines, type AsmOp, type AsmValues } from "./opcodes.ts";
import { assertPasskey, canCreatePasskey, createPasskey } from "./passkey.ts";

interface RecordedRun {
    date: string;
    sdk: string;
    compiler: string;
    steps: { fn: string; curves: Curve[]; to: string; txid: string }[];
    rejected?: { fn: string; reason: string };
}
const [recorded] = Object.values(
    import.meta.glob<RecordedRun>("./recorded-run.json", { eager: true, import: "default" }),
);

const FUNCTIONS = { ethereumAndDevice: "cross", bitcoinAndDevice: "cross", bitcoinAndEthereum: "cross", unlock: "passkey" } as const;
type Fn = keyof typeof FUNCTIONS;
const SCHEMES: Record<Curve, string> = {
    "schnorr-secp256k1": "Schnorr on secp256k1",
    "ecdsa-secp256k1": "ECDSA on secp256k1",
    "ecdsa-p256": "ECDSA on P-256",
};
const CHILD_PROGRAM = "contract_CrossCurveVault_bitcoinKey_ethereumKey_deviceKey";
const passkeySupported = canCreatePasskey();

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<HTMLElementTagNameMap[K]> = {},
    ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}
const short = (hex: string) => (hex.length > 20 ? `${hex.slice(0, 8)}…${hex.slice(-6)}` : hex);
const sats = (coins: VirtualCoin[]) => coins.reduce((sum, coin) => sum + coin.value, 0).toLocaleString("en");
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const txLink = (txid: string) => el("a", { href: explorerTx(txid), target: "_blank", rel: "noopener" }, short(txid));

function say(target: HTMLElement, text: string, txid?: string, failed = false) {
    target.classList.toggle("error", failed);
    target.replaceChildren(text, ...(txid ? [" ", txLink(txid)] : []));
}

function keyChip(curve: Curve, hex: string) {
    const tagged = curve !== "schnorr-secp256k1";
    const body = tagged ? [el("b", { className: "tag" }, hex.slice(0, 2)), short(hex.slice(2))] : [short(hex)];
    return el("span", { className: `key ${curve}`, title: hex }, ...body);
}

function opNode({ text, key }: AsmOp) {
    if (key) return keyChip(key, text);
    if (text.startsWith("$")) return el("span", { className: "op hole" }, text.slice(1));
    if (/^[0-9a-f]{40,}$/.test(text)) return el("span", { className: "op", title: text }, short(text));
    return el("span", { className: text === "CHECKSIGFROMSTACK" ? "op csfs" : "op" }, text);
}

let storageError = "";
const signers = await loadSigners().catch((e: unknown) => {
    storageError = reason(e);
    return undefined;
});
let passkey = signers ? loadPasskey() : undefined;
let compiled: { cross: CompileResult; passkey: CompileResult } | undefined;
let ark: Arkade | undefined;
let vaults: { cross: Vault; passkey?: Vault } | undefined;
let coins: { cross: VirtualCoin[]; passkey: VirtualCoin[] } = { cross: [], passkey: [] };
let expired: VirtualCoin[] = [];
let subscriptions: { off(): void }[] = [];
let selected: Fn = "ethereumAndDevice";

function values(): AsmValues {
    const known: AsmValues = !signers ? {} : {
        bitcoinKey: { hex: bytesToHex(signers.bitcoin.arkadeKey), curve: signers.bitcoin.curve },
        ethereumKey: { hex: bytesToHex(signers.ethereum.arkadeKey), curve: signers.ethereum.curve },
        deviceKey: { hex: bytesToHex(signers.device.arkadeKey), curve: signers.device.curve },
    };
    if (passkey) known.passkey = { hex: bytesToHex(passkey.arkadeKey), curve: "ecdsa-p256" };
    if (vaults) known[CHILD_PROGRAM] = { hex: bytesToHex(vaults.cross.pkScript.slice(2)) };
    return known;
}

function renderExplorer() {
    if (!compiled) return;
    const file = VAULT_ENTRIES[FUNCTIONS[selected]];
    const source = CONTRACT_FILES[file];
    const script = compiled[FUNCTIONS[selected]].program.functions[selected].arkadeScript!;
    const lines = source.split("\n");
    const head = lines.find((line) => line.includes(`function ${selected}(`)) ?? "";
    const owner = (n: number) =>
        lines.slice(0, n).reverse().map((l) => /function (\w+)\(/.exec(l)?.[1]).find(Boolean) ?? selected;
    byId("explorer-file").textContent = file.replace("contracts/", "");
    byId("explorer-head").textContent = head.trim().replace(/\s*\{$/, "");
    let lastOwner: string = selected;
    byId("rows").replaceChildren(
        ...asmLines(script, source, values()).flatMap((line) => {
            const from = line.line ? owner(line.line) : lastOwner;
            const label = from !== lastOwner && from !== selected ? [el("p", { className: "inlined" }, `inlined from ${from}()`)] : [];
            lastOwner = from;
            const checks = line.ops.some((op) => op.text === "CHECKSIGFROMSTACK") ? " checks" : "";
            return [
                ...label,
                el(
                    "div",
                    { className: `row${checks}` },
                    el("span", { className: "ln" }, line.line ? String(line.line) : ""),
                    el("code", { className: "src" }, line.text),
                    el("code", { className: "ops" }, ...line.ops.map(opNode)),
                ),
            ];
        }),
    );
    for (const tab of byId("tabs").children) tab.setAttribute("aria-pressed", String(tab.id === `tab-${selected}`));
}

function renderKeys() {
    if (!signers) {
        byId("keys").replaceChildren(
            el("li", { className: "error" }, `This browser won't let the page keep keys: ${storageError}`),
        );
        byId("passkey").hidden = true;
        return;
    }
    const rows: [string, Curve, Uint8Array, string][] = [
        ["bitcoinKey", signers.bitcoin.curve, signers.bitcoin.arkadeKey, "secret in localStorage"],
        ["ethereumKey", signers.ethereum.curve, signers.ethereum.arkadeKey, "secret in localStorage"],
        ["deviceKey", signers.device.curve, signers.device.arkadeKey, "P-256 WebCrypto key in IndexedDB"],
    ];
    if (passkey) rows.push(["passkey", "ecdsa-p256", passkey.arkadeKey, "your passkey's public key"]);
    byId("keys").replaceChildren(
        ...rows.map(([name, curve, key, where]) =>
            el(
                "li",
                {},
                el("code", { className: "name" }, el("span", { className: `swatch ${curve}` }), name),
                keyChip(curve, bytesToHex(key)),
                el("span", { className: "where" }, `${SCHEMES[curve]}, ${where}`),
            ),
        ),
    );
    byId("passkey").hidden = !passkeySupported;
    byId("passkey-missing").hidden = passkeySupported;
    byId("passkey-create").hidden = !!passkey;
}

function renderRun() {
    if (!recorded) {
        byId("run").hidden = true;
        return;
    }
    const day = new Date(recorded.date).toLocaleDateString("en", { dateStyle: "long" });
    byId("run-meta").textContent = `Recorded ${day} with @arkade-os/sdk ${recorded.sdk} and the Arkade compiler ${recorded.compiler}.`;
    byId("run-steps").replaceChildren(
        ...recorded.steps.map((step) => {
            const schemes = step.curves.flatMap((curve, i) => [i ? " and " : "", el("span", { className: `scheme ${curve}` }, SCHEMES[curve])]);
            const how = step.fn === "unlock" ? " (a software key standing in for a phone's passkey)" : "";
            return el("li", {}, el("p", {}, el("code", {}, `${step.fn}()`), ` into ${step.to}, signed with `, ...schemes, `${how}. `, txLink(step.txid)));
        }),
    );
    const refused = recorded.rejected;
    byId("run-refusal").hidden = !refused;
    if (refused) {
        byId("run-refusal").replaceChildren(
            el("h3", {}, "Signatures can't be redirected"),
            el("p", {}, "The run also sent a ", el("code", {}, `${refused.fn}()`),
                " spend whose two signatures named a different destination. The operator refused it at the first checkSigFromStack:"),
            el("p", { className: "raw" }, refused.reason),
        );
    }
}

function renderFund() {
    if (!vaults) return;
    const list: [string, Vault, VirtualCoin[]][] = [["CrossCurveVault", vaults.cross, coins.cross]];
    if (vaults.passkey) list.push(["PasskeyVault", vaults.passkey, coins.passkey]);
    const recheckButton = el("button", { type: "button", className: "btn quiet" }, "Check the balance again");
    recheckButton.addEventListener("click", () => void recheck());
    byId("fund").replaceChildren(
        ...list.map(([name, vault, held]) => {
            const copy = el("button", { type: "button", className: "btn" }, "Copy address");
            copy.addEventListener("click", async () => {
                await navigator.clipboard.writeText(vault.address);
                copy.textContent = "Copied";
                setTimeout(() => (copy.textContent = "Copy address"), 1500);
            });
            return el(
                "div",
                { className: "vault" },
                el("h4", {}, name),
                el("code", { className: "address" }, vault.address),
                el("div", { className: "vault-row" }, el("span", { className: "balance" }, `${sats(held)} sats`), copy),
            );
        }),
        ...(expired.length
            ? [el("p", { className: "note" }, `${sats(expired)} sats expired. This page can't move or renew expired coins.`)]
            : []),
        recheckButton,
    );
}

function renderMove() {
    const [coin] = coins.cross;
    const locked = coins.passkey.length > 0;
    byId("move-empty").hidden = !!coin || locked;
    byId("pair-form").hidden = !coin;
    byId("unlock-form").hidden = !locked || !passkey || !passkeySupported;
    byId("to-passkey").hidden = !vaults?.passkey;
    if (coin) byId("pair-send").textContent = `Move ${coin.value.toLocaleString("en")} sats`;
}

async function refresh() {
    if (!vaults) return;
    const held = { cross: await vaults.cross.getUtxos(), passkey: (await vaults.passkey?.getUtxos()) ?? [] };
    coins = { cross: movable(held.cross), passkey: movable(held.passkey) };
    expired = [...held.cross, ...held.passkey].filter((c) => !coins.cross.includes(c) && !coins.passkey.includes(c));
    renderFund();
    renderMove();
}

async function recheck() {
    if (!ark || !vaults) return;
    const scripts = [vaults.cross, vaults.passkey].flatMap((v) => (v ? [bytesToHex(v.pkScript)] : []));
    await ark.contractManager?.refreshVtxos({ scripts, after: 0 });
    await refresh();
}

async function openVaults() {
    if (!ark || !compiled || !signers) return;
    vaults = await buildVaults(ark, compiled, {
        bitcoinKey: signers.bitcoin.arkadeKey,
        ethereumKey: signers.ethereum.arkadeKey,
        deviceKey: signers.device.arkadeKey,
        passkey: passkey?.arkadeKey,
    });
    for (const subscription of subscriptions) subscription.off();
    const watched = [vaults.cross, vaults.passkey].filter((v): v is Vault => !!v);
    const events = ["vtxo_received", "vtxo_spent", "connection_reset"] as const;
    subscriptions = await Promise.all(watched.flatMap((v) => events.map((type) => v.on(type, refresh))));
    await recheck();
    renderExplorer();
}

function destinationOf(form: FormData): Uint8Array {
    const to = form.get("to");
    if (to === "self") return vaults!.cross.pkScript;
    if (to === "passkey" && vaults?.passkey) return vaults.passkey.pkScript;
    return arkadeDestination(String(form.get("address") ?? ""));
}

async function act(button: HTMLButtonElement, run: () => Promise<[string, string]>) {
    const out = byId("move-status");
    button.disabled = true;
    try {
        const [text, txid] = await run();
        say(out, text, txid);
        await recheck();
    } catch (e) {
        say(out, reason(e), undefined, true);
    } finally {
        button.disabled = false;
    }
}

byId("tabs").append(
    ...(Object.keys(FUNCTIONS) as Fn[]).map((fn) => {
        const tab = el("button", { type: "button", id: `tab-${fn}` }, `${fn}()`);
        tab.addEventListener("click", () => {
            selected = fn;
            renderExplorer();
        });
        return tab;
    }),
);

byId<HTMLFormElement>("pair-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const fn = form.get("pair") as PairFn;
    void act(byId("pair-send"), async () => {
        const [coin] = coins.cross;
        if (!vaults || !coin || !signers) throw new Error("CrossCurveVault has no coin to move.");
        const destination = destinationOf(form);
        say(byId("move-status"), `Signing with ${PAIRS[fn].map((k) => `${k}Key`).join(" and ")}…`);
        const pair = PAIRS[fn].map((name) => signers[name]);
        return ["Moved.", await spendWhole(vaults.cross, fn, coin, destination, pairWitness(pair))];
    });
});

byId<HTMLFormElement>("unlock-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void act(byId("unlock-send"), async () => {
        const [coin] = coins.passkey;
        if (!vaults?.passkey || !passkey || !coin) throw new Error("PasskeyVault has no coin to unlock.");
        say(byId("move-status"), "Waiting for your passkey…");
        // Ask before any network call: Safari only shows the prompt inside the click's user activation.
        const assertion = await assertPasskey(passkey.credentialId);
        say(byId("move-status"), "Sending…");
        const txid = await spendWhole(vaults.passkey, "unlock", coin, vaults.cross.pkScript, unlockWitness(async () => assertion));
        return ["Unlocked into CrossCurveVault.", txid];
    });
});

byId("passkey-create").addEventListener("click", async () => {
    const out = byId("passkey-status");
    try {
        say(out, "Waiting for your passkey…");
        passkey = await createPasskey();
        savePasskey(passkey);
        say(out, "Passkey saved. PasskeyVault now appears under Fund the vault.");
        renderKeys();
        renderExplorer();
        await openVaults();
    } catch (e) {
        say(out, reason(e), undefined, true);
    }
});

renderKeys();
renderRun();
try {
    compiled = await compileVaults(CONTRACT_FILES);
    renderExplorer();
} catch (e) {
    byId("rows").replaceChildren(el("p", { className: "pending error" }, `The compiler did not load: ${reason(e)}`));
}
if (!signers) {
    byId("fund").replaceChildren(el("p", { className: "error" }, "The vaults need keys, and this browser won't store them."));
} else {
    try {
        ark = await connect();
        await openVaults();
    } catch (e) {
        byId("fund").replaceChildren(
            el("p", { className: "error" }, `Could not reach the mutinynet operator: ${reason(e)}. Reload to try again.`),
        );
    }
}
