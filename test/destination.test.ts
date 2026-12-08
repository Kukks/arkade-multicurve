import { ArkAddress } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { arkadeDestination } from "../src/arkade.ts";

const server = new Uint8Array(32).fill(2);
const key = new Uint8Array(32).fill(3);

describe("arkadeDestination", () => {
    it("refuses an on-chain tb1 address", () => {
        const onchain = "tb1pqqqqp399et2xygdj5xreqhjjvcmzhxw4aywxecjdzew6hylgvsesf3hn0c";
        expect(() => arkadeDestination(onchain)).toThrow("starts with tark1");
    });

    it("refuses a mainnet Arkade address", () => {
        expect(() => arkadeDestination(new ArkAddress(server, key, "ark").encode())).toThrow("starts with tark1");
    });

    it("returns the P2TR script of a mutinynet Arkade address", () => {
        const script = arkadeDestination(` ${new ArkAddress(server, key, "tark").encode()} `);
        expect(Array.from(script)).toEqual([0x51, 0x20, ...key]);
    });
});
