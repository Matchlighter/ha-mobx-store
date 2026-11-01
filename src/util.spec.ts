import { ERR_CONNECTION_LOST } from "home-assistant-js-websocket";
import { backgroundSync } from "./util";

describe("backgroundSync", () => {
    const lost = { type: "result", success: false, error: { code: ERR_CONNECTION_LOST, message: "Connection lost" } };

    it("drops connection loss silently", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        await expect(backgroundSync({ connected: true } as any, "x", () => Promise.reject(lost))).resolves.toBeUndefined();
        await expect(backgroundSync({ connected: false } as any, "x", () => Promise.reject(new Error("boom")))).resolves.toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("warns on other failures while connected, never rejects", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        await expect(backgroundSync({ connected: true } as any, "x", () => Promise.reject(new Error("boom")))).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});
