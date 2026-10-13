import { observable as mobxObservable, runInAction as mobxRunInAction } from "mobx";
import { ObservingIndexer } from "./indexer";
import { autorun } from "mobx";

import { HAWebMobXStore } from "./index";

/** Fake home-assistant-js-websocket Connection: serves the label registry and lets tests fire events/reconnects. */
function fakeConnection(labels: any[]) {
    const listeners: Record<string, Set<() => void>> = {};
    const eventSubs = new Map<string, Set<(e: any) => void>>();
    const conn = {
        connected: true,
        labels,
        listCalls: 0,
        addEventListener(evt: string, cb: () => void) { (listeners[evt] ??= new Set()).add(cb); },
        removeEventListener(evt: string, cb: () => void) { listeners[evt]?.delete(cb); },
        async sendMessagePromise(msg: { type: string }) {
            if (msg.type !== "config/label_registry/list") throw new Error(`unexpected ${msg.type}`);
            conn.listCalls++;
            return conn.labels.map((l) => ({ ...l }));
        },
        async subscribeEvents(cb: (e: any) => void, type: string) {
            const subs = eventSubs.get(type) ?? new Set();
            eventSubs.set(type, subs);
            subs.add(cb);
            return async () => { subs.delete(cb); };
        },
        fireEvent(type: string, data: any = {}) { eventSubs.get(type)?.forEach((cb) => cb({ event_type: type, data })); },
        fire(evt: string) { listeners[evt]?.forEach((cb) => cb()); },
        subscriberCount(type: string) { return eventSubs.get(type)?.size ?? 0; },
    };
    return conn;
}

/** Frontend-shaped hass as real HA provides it: registries carry `labels` ids, but there is no `hass.labels`. */
function realHass(connection?: any) {
    return {
        config: {},
        connection,
        states: {},
        entities: { "light.kitchen": { entity_id: "light.kitchen", device_id: "dev1", labels: ["wall"] } },
        devices: { dev1: { id: "dev1", area_id: "kitchen", labels: ["dev_label"] } },
        areas: { kitchen: { area_id: "kitchen", name: "Kitchen", labels: ["wall"] } },
        floors: {},
    } as any;
}

const LABELS = [
    { label_id: "wall", name: "Wall", color: null, icon: null, description: null },
    { label_id: "dev_label", name: "Device Label", color: "red", icon: null, description: null },
];

const flush = () => new Promise((r) => setTimeout(r, 0));

let stores: HAWebMobXStore[] = [];
afterEach(() => { stores.forEach((s) => s.dispose()); stores = []; });
function makeStore(hass?: any) {
    const store = new HAWebMobXStore(hass);
    stores.push(store);
    return store;
}

describe("HAWebMobXStore label registry (websocket)", () => {
    it("loads labels via config/label_registry/list when hass has no `labels`", async () => {
        const conn = fakeConnection(LABELS);
        const store = makeStore(realHass(conn));
        const proxy = store.createProxyHass();
        await flush();

        expect(proxy.labels["wall"].name).toBe("Wall");
        expect(Object.keys(proxy.labels)).toEqual(["wall", "dev_label"]);
        expect(proxy.entities["light.kitchen"].labels.map((l) => l.name)).toEqual(["Wall", "Device Label"]);
        expect(proxy.devices["dev1"].labels.map((l) => l.color)).toEqual(["red"]);
        expect(proxy.areas["kitchen"].labels.map((l) => l.name)).toEqual(["Wall"]);
    });

    it("omits labels not (yet) in the registry from model .labels", () => {
        const store = makeStore(realHass(undefined));
        const proxy = store.createProxyHass();
        const seen: string[][] = [];
        const dispose = autorun(() => { seen.push(proxy.entities["light.kitchen"].labels.map((l) => l.name)); });
        dispose();
        expect(seen).toEqual([[]]);
        expect(proxy.areas["kitchen"].labels).toEqual([]);
        expect(proxy.devices["dev1"].labels).toEqual([]);
    });

    it("refetches on label_registry_updated", async () => {
        const conn = fakeConnection(LABELS);
        const store = makeStore(realHass(conn));
        const proxy = store.createProxyHass();
        const seen: string[] = [];
        const dispose = autorun(() => { seen.push(Object.values(proxy.labels).map((l) => l.name).join(",")); });
        await flush();

        conn.labels = [{ ...LABELS[0], name: "Tablet" }];
        conn.fireEvent("label_registry_updated", { action: "update", label_id: "wall" });
        await flush();
        dispose();

        expect(seen).toEqual(["", "Wall,Device Label", "Tablet"]);
    });

    it("refetches after reconnect", async () => {
        const conn = fakeConnection(LABELS);
        const store = makeStore(realHass(conn));
        const proxy = store.createProxyHass();
        await flush();

        conn.labels = [LABELS[1]];
        conn.fire("ready");
        await flush();

        expect(Object.keys(proxy.labels)).toEqual(["dev_label"]);
    });

    it("subscribes once a hass with a connection arrives", async () => {
        const store = makeStore(realHass(undefined));
        const proxy = store.createProxyHass();
        expect(Object.keys(proxy.labels)).toEqual([]);

        const conn = fakeConnection(LABELS);
        store.hass = realHass(conn);
        store.hass = realHass(conn);
        await flush();

        expect(Object.keys(proxy.labels)).toEqual(["wall", "dev_label"]);
        expect(conn.listCalls).toBe(1);
        expect(conn.subscriberCount("label_registry_updated")).toBe(1);
    });

    it("unsubscribes on dispose", async () => {
        const conn = fakeConnection(LABELS);
        const store = new HAWebMobXStore(realHass(conn));
        await flush();
        expect(conn.subscriberCount("label_registry_updated")).toBe(1);

        store.dispose();
        await flush();
        expect(conn.subscriberCount("label_registry_updated")).toBe(0);
    });

    it("tolerates a partial/stub connection (no addEventListener/sendMessagePromise): labels stay empty, no throw", async () => {
        // Minimal hass as mounted by downstream tests/cards: connection only stubs subscribeEvents.
        const hass = realHass({ subscribeEvents: async () => () => {} });
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const store = makeStore(hass);
            const proxy = store.createProxyHass();
            await flush();
            expect(proxy.labels).toEqual({});
            expect(proxy.entities["light.kitchen"].labels).toEqual([]);
            expect(() => { store.hass = { ...hass }; }).not.toThrow();
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it("prefers hass.labels when present (does not use the websocket)", async () => {
        const conn = fakeConnection(LABELS);
        const store = makeStore({ ...realHass(conn), labels: { mock: { label_id: "mock", name: "Mock" } } });
        const proxy = store.createProxyHass();
        await flush();

        expect(Object.keys(proxy.labels)).toEqual(["mock"]);
        expect(conn.listCalls).toBe(0);
    });
});

describe("HAWebMobXStore.enableEntityIndex", () => {
    it("indexes entities by label, domain, device and area, and follows registry changes", async () => {
        const conn = fakeConnection(LABELS);
        const hass = realHass(conn);
        const store = makeStore(hass);
        await flush();

        const index = store.enableEntityIndex();
        const ids = (name: string, key: string) => [...index.getItems(name, key)].map((e) => e.entity_id).sort();
        expect(ids("label", "wall")).toEqual(["light.kitchen"]);
        expect(ids("label", "dev_label")).toEqual(["light.kitchen"]);
        expect(ids("domain", "light")).toEqual(["light.kitchen"]);
        expect(ids("device", "dev1")).toEqual(["light.kitchen"]);
        expect(ids("area", "kitchen")).toEqual(["light.kitchen"]);

        store.hass = {
            ...hass,
            entities: {
                "light.kitchen": { ...hass.entities["light.kitchen"], labels: [] },
                "switch.fan": { entity_id: "switch.fan", labels: ["wall"] },
            },
        };
        expect(ids("label", "wall")).toEqual(["switch.fan"]);
        expect(ids("domain", "switch")).toEqual(["switch.fan"]);

        expect(store.get("label", "wall").entities).toBeDefined();
        expect([...store.get("label", "wall").entities].map((e) => e.entity_id)).toEqual(["switch.fan"]);
    });
    it("untracks removed entities and indexes late additions in O(1) (no collection rescan)", async () => {
        const conn = fakeConnection(LABELS);
        const hass = realHass(conn);
        const many: Record<string, any> = {};
        for (let i = 0; i < 500; i++) many[`sensor.s${i}`] = { entity_id: `sensor.s${i}`, labels: [] };
        const base = { ...hass, entities: { ...hass.entities, ...many } };
        const store = makeStore(base);
        await flush();

        const index = store.enableEntityIndex();
        const ids = (name: string, key: string) => [...index.getItems(name, key)].map((e) => e.entity_id).sort();
        expect(index.getItems("domain", "sensor").size).toBe(500);

        const track = jest.spyOn(index as any, "trackEntity");
        const untrack = jest.spyOn(index as any, "untrackEntity");

        store.hass = { ...base, entities: { ...base.entities, "switch.new": { entity_id: "switch.new", labels: ["wall"] } } };
        expect(track).toHaveBeenCalledTimes(1);
        expect(untrack).not.toHaveBeenCalled();
        expect(ids("domain", "switch")).toEqual(["switch.new"]);

        const { "light.kitchen": _removed, ...rest } = base.entities as any;
        track.mockClear();
        store.hass = { ...base, entities: { ...rest, "switch.new": { entity_id: "switch.new", labels: ["wall"] } } };
        expect(untrack).toHaveBeenCalledTimes(1);
        expect(track).not.toHaveBeenCalled();
        expect(ids("domain", "light")).toEqual([]);
        expect(ids("label", "wall")).toEqual(["switch.new"]);
    });
});

describe("ObservingIndexer on a plain observable object (WS registry shape)", () => {
    it("tracks adds/removes via observe()", () => {
        const coll: any = mobxObservable({ a: { id: "a", kind: "x" } }, {}, { deep: false });
        const index = new ObservingIndexer<any>({ kind: (t: any) => t.kind }, { keys: coll, resolve: (id) => coll[id], release: () => {} });
        const kinds = (k: string) => [...index.getItems("kind", k)].map((t: any) => t.id);
        expect(kinds("x")).toEqual(["a"]);
        mobxRunInAction(() => { coll.b = { id: "b", kind: "y" }; });
        expect(kinds("y")).toEqual(["b"]);
        mobxRunInAction(() => { delete coll.a; });
        expect(kinds("x")).toEqual([]);
        index.dispose();
    });
});

describe("HAWebMobXStore index lifecycle", () => {
    it("keeps no key set until the index is enabled, and releases it on dispose", async () => {
        const conn = fakeConnection(LABELS);
        const hass = realHass(conn);
        const store = makeStore(hass);
        await flush();
        const reg: any = (store as any).registries.entityRegistry;

        expect(reg.keySet).toBeUndefined();
        store.hass = { ...hass, entities: { ...hass.entities, "switch.x": { entity_id: "switch.x", labels: [] } } };
        expect(reg.keySet).toBeUndefined();

        const index = store.enableEntityIndex();
        expect([...reg.keySet].sort()).toEqual(["light.kitchen", "switch.x"]);
        expect(index.getItems("domain", "switch").size).toBe(1);

        store.dispose();
        expect(reg.keySet).toBeUndefined();
        // Models are no longer observed by the index, so the registry's lazy cache lets them go
        expect(reg.entryAtoms.size).toBe(0);
    });

    it("re-indexes field changes on the same live model (identity kept)", async () => {
        const conn = fakeConnection(LABELS);
        const hass = realHass(conn);
        const store = makeStore(hass);
        await flush();
        const index = store.enableEntityIndex();
        const [before] = [...index.getItems("domain", "light")];

        expect([...index.getItems("label", "wall")]).toEqual([before]);

        store.hass = { ...hass, entities: { ...hass.entities, "light.kitchen": { ...hass.entities["light.kitchen"], labels: [] } } };
        expect(index.getItems("label", "wall").size).toBe(0);
        const [after] = [...index.getItems("domain", "light")];
        expect(after).toBe(before);
    });
});
