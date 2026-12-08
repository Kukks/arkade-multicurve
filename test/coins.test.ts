import type { VirtualCoin } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { movable } from "../src/arkade.ts";

const now = Date.parse("2026-12-12T20:45:00Z");
const coin = (txid: string, extra: Partial<VirtualCoin> = {}) => ({ txid, vout: 0, value: 1000, ...extra }) as VirtualCoin;

describe("movable", () => {
    it("drops swept coins and coins at or past expiry, keeping the rest in order", () => {
        const coins = [
            coin("expired", { expiresAt: new Date(now - 1) }),
            coin("fresh", { expiresAt: new Date(now + 60_000) }),
            coin("at-expiry", { expiresAt: new Date(now) }),
            coin("swept", { isSwept: true }),
            coin("no-expiry"),
        ];
        expect(movable(coins, now).map((c) => c.txid)).toEqual(["fresh", "no-expiry"]);
    });
});
