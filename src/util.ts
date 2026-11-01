import { ERR_CONNECTION_LOST, type Connection } from "home-assistant-js-websocket";

/**
 * Run a fire-and-forget sync. Losing the connection mid-sync is expected (the next "ready" re-syncs),
 * so it is dropped silently; any other failure is warned. Never rejects.
 */
export async function backgroundSync(conn: Connection, what: string, fn: () => Promise<unknown>): Promise<void> {
    try {
        await fn();
    } catch (err: any) {
        if (!conn.connected || err === ERR_CONNECTION_LOST || err?.error?.code === ERR_CONNECTION_LOST) return;
        console.warn(`ha-mobx-store: ${what} failed`, err);
    }
}


export type DeepReadonly<T> =
    T extends (infer R)[] ? DeepReadonlyArray<R> :
    T extends Function ? T :
    T extends object ? DeepReadonlyObject<T> :
    T;

export interface DeepReadonlyArray<T> extends ReadonlyArray<DeepReadonly<T>> { }

export type DeepReadonlyObject<T> = {
    readonly [P in keyof T]: DeepReadonly<T[P]>;
};
