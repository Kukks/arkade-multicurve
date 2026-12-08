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
    indexedScriptAndWitness,
    movable,
    PAIRS,
    pairWitness,
    sigCurve,
    spendWhole,
    type PairFn,
    type Vault,
} from "./arkade.ts";
import { CONTRACT_FILES } from "./contract-files.ts";
import { compileVaults, VAULT_ENTRIES, type CompileResult } from "./contracts.ts";
import type { Curve } from "./keys.ts";
import { loadSigners } from "./keystore.ts";
import { asmLines, scriptOps, type AsmOp, type AsmValues } from "./opcodes.ts";

interface RecordedRun {
    date: string;
    sdk: string;
    compiler: string;
    steps: { fn: PairFn; curves: Curve[]; to: string; txid: string }[];
    rejected?: { fn: string; reason: string };
}
const [recorded] = Object.values(
    import.meta.glob<RecordedRun>("./recorded-run.json", { eager: true, import: "default" }),
);

const FUNCTIONS: PairFn[] = ["ecdsaAndP256", "schnorrAndP256", "schnorrAndEcdsa"];
const SCHEMES: Record<Curve, string> = {
    "schnorr-secp256k1": "Schnorr on secp256k1",
    "ecdsa-secp256k1": "ECDSA on secp256k1",
    "ecdsa-p256": "ECDSA on P-256",
};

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

function scriptDetails(txid: string, fn: PairFn, curves: readonly Curve[]) {
    const body = el("div");
    const details = el("details", { className: "decoded" }, el("summary", {}, "Arkade Script and witness"), body);
    let state: "idle" | "loading" | "shown" = "idle";
    details.addEventListener("toggle", async () => {
        if (!details.open || state !== "idle") return;
        state = "loading";
        body.replaceChildren(el("p", { className: "note" }, "Asking the operator's indexer…"));
        try {
            const [{ script, witness }, { cross }] = await Promise.all([indexedScriptAndWitness(txid), compiling]);
            const names = (cross.program.functions[fn].arkadeScript?.witness ?? []).map(String);
            if (names.length !== witness.length) {
                throw new Error(`${fn}() takes ${names.length} witness items, and this transaction carries ${witness.length}.`);
            }
            body.replaceChildren(
                el("h4", {}, "Witness"),
                el(
                    "dl",
                    { className: "witness" },
                    ...witness.map((item, i) =>
                        el(
                            "div",
                            {},
                            el(
                                "dt",
                                {},
                                el("span", { className: `swatch ${sigCurve(fn, names[i], curves) ?? ""}` }),
                                names[i],
                                el("span", { className: "where" }, `${item.length} bytes`),
                            ),
                            el("dd", {}, bytesToHex(item)),
                        ),
                    ),
                ),
                el("h4", {}, "Arkade Script ", el("span", { className: "where" }, `${script.length} bytes`)),
                el("div", { className: "script" }, el("code", { className: "ops" }, ...scriptOps(script).map(opNode))),
                el("p", { className: "note" }, "Decoded from this transaction's ARK OP_RETURN output, as the operator's indexer returns it."),
            );
            state = "shown";
        } catch (e) {
            body.replaceChildren(el("p", { className: "error" }, reason(e)));
            state = "idle";
        }
    });
    return details;
}

let storageError = "";
const signers = await loadSigners().catch((e: unknown) => {
    storageError = reason(e);
    return undefined;
});
let compiled: { cross: CompileResult } | undefined;
let ark: Arkade | undefined;
let vaults: { cross: Vault } | undefined;
let coins: { cross: VirtualCoin[] } = { cross: [] };
let expired: VirtualCoin[] = [];
let subscriptions: { off(): void }[] = [];
let selected: PairFn = "ecdsaAndP256";

function values(): AsmValues {
    if (!signers) return {};
    return {
        schnorrKey: { hex: bytesToHex(signers.schnorr.arkadeKey), curve: signers.schnorr.curve },
        ecdsaKey: { hex: bytesToHex(signers.ecdsa.arkadeKey), curve: signers.ecdsa.curve },
        p256Key: { hex: bytesToHex(signers.p256.arkadeKey), curve: signers.p256.curve },
    };
}

function renderExplorer() {
    if (!compiled) return;
    const file = VAULT_ENTRIES.cross;
    const source = CONTRACT_FILES[file];
    const script = compiled.cross.program.functions[selected].arkadeScript!;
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
        return;
    }
    const rows: [string, Curve, Uint8Array, string][] = [
        ["schnorrKey", signers.schnorr.curve, signers.schnorr.arkadeKey, "secret in localStorage"],
        ["ecdsaKey", signers.ecdsa.curve, signers.ecdsa.arkadeKey, "secret in localStorage"],
        ["p256Key", signers.p256.curve, signers.p256.arkadeKey, "WebCrypto key in IndexedDB"],
    ];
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
            return el(
                "li",
                {},
                el("p", {}, el("code", {}, `${step.fn}()`), ` into ${step.to}, signed with `, ...schemes, ". ", txLink(step.txid)),
                scriptDetails(step.txid, step.fn, step.curves),
            );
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
    const { address } = vaults.cross;
    const recheckButton = el("button", { type: "button", className: "btn quiet" }, "Check the balance again");
    recheckButton.addEventListener("click", () => void recheck());
    const copy = el("button", { type: "button", className: "btn" }, "Copy address");
    copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(address);
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy address"), 1500);
    });
    byId("fund").replaceChildren(
        el(
            "div",
            { className: "vault" },
            el("h4", {}, "CrossCurveVault"),
            el("code", { className: "address" }, address),
            el("div", { className: "vault-row" }, el("span", { className: "balance" }, `${sats(coins.cross)} sats`), copy),
        ),
        ...(expired.length
            ? [el("p", { className: "note" }, `${sats(expired)} sats expired. This page can't move or renew expired coins.`)]
            : []),
        recheckButton,
    );
}

function renderMove() {
    const [coin] = coins.cross;
    byId("move-empty").hidden = !!coin;
    byId("pair-form").hidden = !coin;
    if (coin) byId("pair-send").textContent = `Move ${coin.value.toLocaleString("en")} sats`;
}

async function refresh() {
    if (!vaults) return;
    const held = await vaults.cross.getUtxos();
    coins = { cross: movable(held) };
    expired = held.filter((c) => !coins.cross.includes(c));
    renderFund();
    renderMove();
}

async function recheck() {
    if (!ark || !vaults) return;
    await ark.contractManager?.refreshVtxos({ scripts: [bytesToHex(vaults.cross.pkScript)], after: 0 });
    await refresh();
}

async function openVaults() {
    if (!ark || !compiled || !signers) return;
    vaults = await buildVaults(ark, compiled, {
        schnorrKey: signers.schnorr.arkadeKey,
        ecdsaKey: signers.ecdsa.arkadeKey,
        p256Key: signers.p256.arkadeKey,
    });
    for (const subscription of subscriptions) subscription.off();
    const { cross } = vaults;
    const events = ["vtxo_received", "vtxo_spent", "connection_reset"] as const;
    subscriptions = await Promise.all(events.map((type) => cross.on(type, refresh)));
    await recheck();
    renderExplorer();
}

function destinationOf(form: FormData): Uint8Array {
    const to = form.get("to");
    if (to === "self") return vaults!.cross.pkScript;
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
    ...FUNCTIONS.map((fn) => {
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
    byId("move-detail").replaceChildren();
    void act(byId("pair-send"), async () => {
        const [coin] = coins.cross;
        if (!vaults || !coin || !signers) throw new Error("CrossCurveVault has no coin to move.");
        const destination = destinationOf(form);
        say(byId("move-status"), `Signing with ${PAIRS[fn].map((k) => `${k}Key`).join(" and ")}…`);
        const pair = PAIRS[fn].map((name) => signers[name]);
        const txid = await spendWhole(vaults.cross, fn, coin, destination, pairWitness(pair));
        byId("move-detail").replaceChildren(scriptDetails(txid, fn, pair.map((signer) => signer.curve)));
        return ["Moved.", txid];
    });
});

const compiling = compileVaults(CONTRACT_FILES);
renderKeys();
renderRun();
try {
    compiled = await compiling;
    renderExplorer();
} catch (e) {
    byId("rows").replaceChildren(el("p", { className: "pending error" }, `The compiler did not load: ${reason(e)}`));
}
if (!signers) {
    byId("fund").replaceChildren(el("p", { className: "error" }, "The vault needs keys, and this browser won't store them."));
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
