import { autorun } from "mobx";

import { HAMobXStore, HAWebMobXStore } from "./index";

// Frontend-shaped `hass` (HA frontend registries: entities/devices/areas/floors keyed by id; labels as provided by mocks).
function frontendHass(overrides: Record<string, any> = {}) {
    return {
        config: {},
        states: {
            "light.kitchen": { entity_id: "light.kitchen", state: "off", attributes: {}, last_changed: "", last_updated: "" },
        },
        entities: {
            "light.kitchen": { entity_id: "light.kitchen", device_id: "dev1", labels: ["wall"] },
            "light.loose": { entity_id: "light.loose", labels: [] },
        },
        devices: {
            dev1: { id: "dev1", name: "Kitchen Bulb", area_id: "kitchen", labels: ["dev_label"] },
        },
        areas: {
            kitchen: { area_id: "kitchen", name: "Kitchen", floor_id: "ground", labels: ["wall"] },
            den: { area_id: "den", name: "Den", labels: [] },
        },
        floors: {
            ground: { floor_id: "ground", name: "Ground", level: 0 },
        },
        labels: {
            wall: { label_id: "wall", name: "Wall" },
            dev_label: { label_id: "dev_label", name: "Device Label" },
        },
        ...overrides,
    } as any;
}

/** Returns a new hass whose `registry[id]` is replaced by a new object (HA replaces changed entries). */
function updated(hass: any, registry: string, id: string, patch: Record<string, any> | null) {
    const entries = { ...hass[registry] };
    if (patch === null) delete entries[id];
    else entries[id] = { ...entries[id], ...patch };
    return { ...hass, [registry]: entries };
}

function setup(hass = frontendHass()) {
    const store = new HAWebMobXStore(hass);
    const proxy = store.createProxyHass();
    const disposers: (() => void)[] = [];
    const watch = <T>(fn: () => T) => {
        const seen: T[] = [];
        disposers.push(autorun(() => { seen.push(fn()); }));
        return seen;
    };
    return { store, proxy, watch, disposers, hass };
}

let cleanup: (() => void)[] = [];
afterEach(() => { cleanup.forEach((d) => d()); cleanup = []; });
function tracked(hass?: any) {
    const ctx = setup(hass);
    cleanup.push(() => ctx.disposers.forEach((d) => d()));
    return ctx;
}

describe("FrontendLinkedRegistry", () => {
    describe("updating an observed entry", () => {
        it("keeps computed registry links (does not delete model internals)", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => proxy.devices["dev1"]?.area?.name);
            store.hass = updated(hass, "devices", "dev1", { area_id: "den" });
            expect(seen).toEqual(["Kitchen", "Den"]);
        });

        it("clears fields removed from the raw record", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => proxy.devices["dev1"]?.area_id);
            const { area_id, ...rest } = hass.devices.dev1;
            store.hass = { ...hass, devices: { dev1: rest } };
            expect(seen).toEqual(["kitchen", undefined]);
        });
    });

    describe("labels", () => {
        it("maps frontend `labels` to label_ids for entities, devices and areas", () => {
            const { proxy } = tracked();
            expect(proxy.entities["light.kitchen"].label_ids).toEqual(["wall"]);
            expect(proxy.devices["dev1"].label_ids).toEqual(["dev_label"]);
            expect(proxy.areas["kitchen"].label_ids).toEqual(["wall"]);
            expect(proxy.entities["light.kitchen"].labels.map((l) => l.name)).toEqual(["Wall", "Device Label"]);
        });

        it("re-syncs an observed entity registry entry without throwing", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => `${proxy.entities["light.kitchen"]?.area_id}|${proxy.entities["light.kitchen"]?.labels.map((l) => l.label_id).join(",")}`);
            store.hass = updated(hass, "entities", "light.kitchen", { area_id: "den", labels: [] });
            expect(seen).toEqual(["undefined|wall,dev_label", "den|dev_label"]);
        });

        it("tolerates entries without `labels`", () => {
            const hass = frontendHass({ entities: { "light.kitchen": { entity_id: "light.kitchen" } } });
            const { proxy } = tracked(hass);
            expect(proxy.entities["light.kitchen"].labels).toEqual([]);
        });
    });

    it("notifies observers of floor and label field updates", () => {
        const { store, proxy, watch, hass } = tracked();
        const seen = watch(() => `${proxy.floors["ground"]?.name}|${proxy.labels["wall"]?.name}`);
        const h2 = updated(hass, "floors", "ground", { name: "Main" });
        store.hass = h2;
        store.hass = updated(h2, "labels", "wall", { name: "Tablet" });
        expect(seen).toEqual(["Ground|Wall", "Main|Wall", "Main|Tablet"]);
    });

    describe("entries appearing/disappearing after first observation", () => {
        it("tracks an entry that did not exist when first observed", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => proxy.states["light.new"]?.state);
            store.hass = { ...hass, states: { ...hass.states, "light.new": { entity_id: "light.new", state: "on", attributes: {} } } };
            expect(seen).toEqual([undefined, "on"]);
        });

        it("reports removal of an observed entry", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => proxy.areas["den"]?.name);
            store.hass = updated(hass, "areas", "den", null);
            expect(seen).toEqual(["Den", undefined]);
        });

        it("notifies key enumeration of additions", () => {
            const { store, proxy, watch, hass } = tracked();
            const seen = watch(() => Object.keys(proxy.areas).join(","));
            store.hass = { ...hass, areas: { ...hass.areas, office: { area_id: "office", name: "Office" } } };
            expect(seen).toEqual(["kitchen,den", "kitchen,den,office"]);
        });
    });
});

describe("HAEntityConfig.area", () => {
    it("falls back to the device area when the entity has no area_id", () => {
        const { proxy } = tracked();
        expect(proxy.entities["light.kitchen"].area?.area_id).toBe("kitchen");
    });

    it("is undefined with neither entity nor device area", () => {
        const { proxy } = tracked();
        expect(proxy.entities["light.loose"].area).toBeUndefined();
        expect(proxy.entities["light.loose"].device).toBeUndefined();
    });

    it("resolves inside a derivation too", () => {
        const { proxy, watch } = tracked();
        const seen = watch(() => proxy.entities["light.kitchen"]?.area?.name);
        expect(seen).toEqual(["Kitchen"]);
    });
});

describe("child devices", () => {
    // HA child devices (`parent_device_id`) without an area of their own inherit their parent's; labels are not inherited.
    function childHass(child: Record<string, any> = {}) {
        const hass = frontendHass();
        return {
            ...hass,
            entities: { ...hass.entities, "fan.kitchen": { entity_id: "fan.kitchen", device_id: "child1", labels: [] } },
            devices: { ...hass.devices, child1: { id: "child1", name: "Fan", area_id: null, parent_device_id: "dev1", labels: [], ...child } },
        };
    }

    it("inherit the parent's area when they have none", () => {
        const { proxy, store } = tracked(childHass());
        expect(proxy.devices["child1"].area?.area_id).toBe("kitchen");
        expect(proxy.entities["fan.kitchen"].area?.area_id).toBe("kitchen");
        expect(proxy.areas["kitchen"].devices.map((d) => d.id).sort()).toEqual(["child1", "dev1"]);
        expect([...store.enableEntityIndex().getItems("area", "kitchen")].map((e) => e.entity_id).sort()).toEqual(["fan.kitchen", "light.kitchen"]);
    });

    it("keep an area of their own", () => {
        const { proxy } = tracked(childHass({ area_id: "den" }));
        expect(proxy.entities["fan.kitchen"].area?.area_id).toBe("den");
        expect(proxy.areas["kitchen"].devices.map((d) => d.id)).toEqual(["dev1"]);
    });

    it("follow the parent's area changes", () => {
        const { store, proxy, watch, hass } = tracked(childHass());
        const seen = watch(() => proxy.entities["fan.kitchen"]?.area?.area_id);
        store.hass = updated(hass, "devices", "dev1", { area_id: "den" });
        expect(seen).toEqual(["kitchen", "den"]);
    });

    it("do not inherit the parent's labels", () => {
        const { proxy } = tracked(childHass());
        expect(proxy.entities["fan.kitchen"].labels).toEqual([]);
    });
});

describe("multiple store instances", () => {
    it("link models to their own store", () => {
        tracked(frontendHass());
        const other = frontendHass({
            areas: { kitchen: { area_id: "kitchen", name: "Other Kitchen", labels: [] } },
        });
        const { proxy, watch } = tracked(other);
        expect(proxy.devices["dev1"].area?.name).toBe("Other Kitchen");
        const seen = watch(() => proxy.entities["light.kitchen"]?.area?.name);
        expect(seen).toEqual(["Other Kitchen"]);
    });
});

describe("Registry (websocket)", () => {
    function mockConnection(data: Record<string, any[]>) {
        return {
            connected: true,
            addEventListener() { },
            subscribeEvents: async () => () => { },
            sendMessagePromise: async ({ type }: { type: string }) => {
                if (type === "get_config") return {};
                const m = /^config\/(\w+)_registry\/list$/.exec(type);
                if (m) return data[m[1]] ?? [];
                if (type === "get_states") return [];
                throw new Error(`unexpected ${type}`);
            },
        } as any;
    }

    it("keeps model links after re-syncing a floor", async () => {
        const data = {
            floor: [{ floor_id: "ground", name: "Ground" }],
            area: [{ area_id: "kitchen", name: "Kitchen", floor_id: "ground", labels: [] }],
        };
        const store = new HAMobXStore(mockConnection(data));
        await new Promise((r) => setTimeout(r, 0));
        data.floor = [{ floor_id: "ground", name: "Main" }];
        await (store.registries.floorRegistry as any).fullSync();

        const floor = store.get("floor", "ground");
        expect(floor.name).toBe("Main");
        expect(floor.areas.map((a) => a.name)).toEqual(["Kitchen"]);
    });
});

describe("Registry (websocket) update events", () => {
    async function connect(getEntity: (id: string) => Promise<any>) {
        const handlers: Record<string, (evt: any) => Promise<void>> = {};
        const store = new HAMobXStore({
            connected: true,
            addEventListener() { },
            subscribeEvents: async (cb: any, event: string) => { handlers[event] = cb; return () => { }; },
            sendMessagePromise: async ({ type, entity_id }: { type: string, entity_id?: string }) => {
                if (type === "get_config") return {};
                if (type === "get_states") return [{ entity_id: "light.kitchen", state: "on", attributes: {} }];
                if (type === "config/entity_registry/list") return [{ entity_id: "light.kitchen", labels: [] }];
                if (type === "config/entity_registry/get") return getEntity(entity_id!);
                if (type === "config/device_registry/list") return [{ id: "dev1", labels: [] }];
                return [];
            },
        } as any);
        await new Promise((r) => setTimeout(r, 0));
        const emit = (event: string, data: any) => handlers[event]({ data });
        return { store, emit };
    }

    let warn: jest.SpyInstance;
    beforeEach(() => { warn = jest.spyOn(console, "warn").mockImplementation(() => { }); });
    afterEach(() => { warn.mockRestore(); });

    it("drops the state of an entity HA removed (`new_state: null`)", async () => {
        const { store, emit } = await connect(async () => ({}));
        expect(store.get("state", "light.kitchen").state).toBe("on");
        await emit("state_changed", { entity_id: "light.kitchen", old_state: {}, new_state: null });
        expect(store.get("state", "light.kitchen")).toBeUndefined();
        await emit("state_changed", { entity_id: "light.unknown", old_state: {}, new_state: null });
        expect(Object.keys(store.get("state"))).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
    });

    it("drops an entity removed before its update could be fetched", async () => {
        const { store, emit } = await connect(() => Promise.reject({ code: "not_found", message: "Entity not found" }));
        await emit("entity_registry_updated", { action: "update", entity_id: "light.kitchen" });
        expect(store.get("entity", "light.kitchen")).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it("drops a removed entity without fetching it", async () => {
        const get = jest.fn();
        const { store, emit } = await connect(get);
        await emit("entity_registry_updated", { action: "remove", entity_id: "light.kitchen" });
        expect(store.get("entity", "light.kitchen")).toBeUndefined();
        expect(get).not.toHaveBeenCalled();
    });

    it("moves a renamed entity to its new id, in one step", async () => {
        const { store, emit } = await connect(async (entity_id) => ({ entity_id, labels: [] }));
        const seen: string[] = [];
        const dispose = autorun(() => { seen.push(Object.keys(store.get("entity")).join()); });
        await emit("entity_registry_updated", { action: "update", entity_id: "light.new", old_entity_id: "light.kitchen", changes: {} });
        dispose();
        expect(seen).toEqual(["light.kitchen", "light.new"]);
        expect(store.get("entity", "light.new").entity_id).toBe("light.new");
    });

    it("updates an observed `device.entities` when an entity is renamed, gets a new original name or changes device", async () => {
        let record: any = {};
        const { store, emit } = await connect(async (entity_id) => ({ entity_id, labels: [], ...record }));
        const update = async (patch: any, data: any = {}) => {
            record = { ...record, ...patch };
            await emit("entity_registry_updated", { action: "update", entity_id: "light.new", changes: {}, ...data });
        };
        const seen: string[] = [];
        const dispose = autorun(() => {
            seen.push([...store.get("device", "dev1").entities].map((e) => `${e.entity_id}:${e.original_name}`).join());
        });
        record = { device_id: "dev1", original_name: "Old" };
        await emit("entity_registry_updated", { action: "update", entity_id: "light.kitchen", changes: {} });
        await update({}, { old_entity_id: "light.kitchen" });
        await update({ original_name: "New" });
        await update({ device_id: "dev2" });
        dispose();
        expect(seen).toEqual(["", "light.kitchen:Old", "light.new:Old", "light.new:New", ""]);
    });

    it("still warns about any other fetch failure, keeping the entity", async () => {
        const err = { code: "unknown_error", message: "boom" };
        const { store, emit } = await connect(() => Promise.reject(err));
        await emit("entity_registry_updated", { action: "update", entity_id: "light.kitchen" });
        expect(store.get("entity", "light.kitchen")).toBeDefined();
        expect(warn).toHaveBeenCalledWith("ha-mobx-store: entity update failed", err);
    });
});

describe("identify", () => {
    it("gives the type and id of models from a websocket store, which get() resolves back", async () => {
        const data = { floor: [{ floor_id: "ground", name: "Ground" }], device: [{ id: "dev1", name: "Bulb" }] };
        const store = new HAMobXStore({
            connected: true,
            addEventListener() { },
            subscribeEvents: async () => () => { },
            sendMessagePromise: async ({ type }: { type: string }) => {
                if (type === "get_config") return {};
                if (type === "get_states") return [{ entity_id: "light.kitchen", state: "on", attributes: {} }];
                return (data as any)[/^config\/(\w+)_registry\/list$/.exec(type)![1]] ?? [];
            },
        } as any);
        await new Promise((r) => setTimeout(r, 0));

        for (const [type, id] of [["floor", "ground"], ["device", "dev1"], ["state", "light.kitchen"]] as const) {
            const model = store.get(type, id);
            expect(store.identify(model)).toEqual({ type, id });
            expect(store.get(type, store.identify(model)!.id)).toBe(model);
        }
    });

    it("works for frontend-store models, observed or not", () => {
        const { store, watch } = tracked();
        expect(store.identify(store.get("entity", "light.kitchen"))).toEqual({ type: "entity", id: "light.kitchen" });
        const seen = watch(() => store.get("area", "kitchen"));
        expect(store.identify(seen[0])).toEqual({ type: "area", id: "kitchen" });
    });

    it("is undefined for other values and for another store's models", () => {
        const a = tracked();
        const b = tracked();
        expect(a.store.identify({ entity_id: "light.kitchen" })).toBeUndefined();
        expect(a.store.identify("light.kitchen")).toBeUndefined();
        expect(a.store.identify(b.store.get("device", "dev1"))).toBeUndefined();
    });
});
