import { EntityPattern, parsePatternString } from "./search";
import { HAEntityConfig } from "./model/entity";
import { HADevice } from "./model/device";

// Minimal mock entity that satisfies the fields EntityPattern accesses.
// Uses HAEntityConfig prototype so `instanceof` checks pass in matches().
function mockDevice(opts: { id: string, name: string }) {
    const dev = Object.create(HADevice.prototype);
    dev.id = opts.id;
    dev.name = opts.name;
    return dev as any;
}

function mockEntity(opts: {
    entity_id: string,
    name?: string,
    area?: { name: string, area_id: string },
    labels?: { name: string, label_id: string }[],
    device?: { id: string, name: string },
    state?: { state: any, attributes: Record<string, any> },
}) {
    const ent = Object.create(HAEntityConfig.prototype);
    ent.entity_id = opts.entity_id;
    ent.name = opts.name ?? null;
    // Override computed getters with plain values
    Object.defineProperty(ent, 'domain', {
        get() { return this.entity_id.split(".")[0]; },
        configurable: true,
    });
    Object.defineProperty(ent, 'area', {
        value: opts.area ?? null,
        writable: true,
        configurable: true,
    });
    Object.defineProperty(ent, 'labels', {
        value: opts.labels ?? [],
        writable: true,
        configurable: true,
    });
    Object.defineProperty(ent, 'state', {
        value: opts.state ?? null,
        writable: true,
        configurable: true,
    });
    Object.defineProperty(ent, 'device', {
        value: opts.device ? mockDevice(opts.device) : null,
        writable: true,
        configurable: true,
    });
    ent.device_id = opts.device?.id ?? null;
    return ent as any;
}

describe("parsePatternString", () => {
    it("parses domain.name", () => {
        const result = parsePatternString("light.kitchen");
        expect(result).toEqual({ domain: "light", name: "kitchen" });
    });

    it("parses name only (no dot)", () => {
        const result = parsePatternString("kitchen_light");
        expect(result).toEqual({ name: "kitchen_light" });
    });

    it("parses domain.* (wildcard name ignored)", () => {
        const result = parsePatternString("light.*");
        expect(result).toEqual({ domain: "light" });
    });

    it("parses *.name (wildcard domain ignored)", () => {
        const result = parsePatternString("*.kitchen");
        expect(result).toEqual({ name: "kitchen" });
    });

    it("parses glob in name to regex", () => {
        const result = parsePatternString("light.kitchen_*");
        expect(result.domain).toBe("light");
        expect(result.name).toBeInstanceOf(RegExp);
        expect((result.name as RegExp).test("kitchen_main")).toBe(true);
        expect((result.name as RegExp).test("bedroom")).toBe(false);
    });

    it("parses glob in domain to regex", () => {
        const result = parsePatternString("input_*.foo");
        expect(result.domain).toBeInstanceOf(RegExp);
        expect((result.domain as RegExp).test("input_boolean")).toBe(true);
        expect((result.domain as RegExp).test("light")).toBe(false);
    });

    it("parses single label bracket", () => {
        const result = parsePatternString("light.*[indoor]");
        expect(result.domain).toBe("light");
        expect(result.labels).toEqual(["indoor"]);
    });

    it("parses pipe-separated labels as OR (single group)", () => {
        const result = parsePatternString("light.*[indoor|outdoor]");
        expect(result.labels).toEqual([["indoor", "outdoor"]]);
    });

    it("parses multiple label brackets as AND", () => {
        const result = parsePatternString("light.*[indoor][ceiling]");
        expect(result.labels).toEqual(["indoor", "ceiling"]);
    });

    it("parses area bracket", () => {
        const result = parsePatternString("sensor.*[area=Kitchen]");
        expect(result).toEqual({ domain: "sensor", area: "Kitchen" });
    });

    it("parses device bracket", () => {
        const result = parsePatternString("sensor.*[device=Shelly 1]");
        expect(result).toEqual({ domain: "sensor", device: "Shelly 1" });
    });

    it("parses domain bracket override", () => {
        const result = parsePatternString("kitchen[domain=light]");
        expect(result).toEqual({ name: "kitchen", domain: "light" });
    });

    it("parses state bracket", () => {
        const result = parsePatternString("switch.*[state=on]");
        expect(result).toEqual({ domain: "switch", state: "on" });
    });

    it("parses attribute brackets", () => {
        const result = parsePatternString("light.*[brightness=255]");
        expect(result).toEqual({ domain: "light", attributes: { brightness: "255" } });
    });

    it("parses multiple attribute brackets", () => {
        const result = parsePatternString("light.*[brightness=255][color_mode=hs]");
        expect(result).toEqual({ domain: "light", attributes: { brightness: "255", color_mode: "hs" } });
    });

    it("parses area with spaces", () => {
        const result = parsePatternString("light.*[area=Living Room]");
        expect(result).toEqual({ domain: "light", area: "Living Room" });
    });

    it("parses complex mixed pattern", () => {
        const result = parsePatternString("light.kitchen_*[indoor][area=Kitchen][brightness=255]");
        expect(result.domain).toBe("light");
        expect(result.name).toBeInstanceOf(RegExp);
        expect(result.labels).toEqual(["indoor"]);
        expect(result.area).toBe("Kitchen");
        expect(result.attributes).toEqual({ brightness: "255" });
    });
});

describe("EntityPattern", () => {
    describe("wildcard *", () => {
        it("matches everything", () => {
            const pattern = new EntityPattern("*");
            const ent = mockEntity({ entity_id: "light.kitchen" });
            expect(pattern.matches(null as any, ent)).toBe(true);
        });
    });

    describe("domain matching", () => {
        it("matches exact domain", () => {
            const pattern = new EntityPattern({ domain: "light" });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "switch.kitchen" }))).toBe(false);
        });

        it("matches domain via string pattern", () => {
            const pattern = new EntityPattern("light.*");
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "sensor.temp" }))).toBe(false);
        });
    });

    describe("name matching", () => {
        it("matches entity_id suffix", () => {
            const pattern = new EntityPattern({ name: "kitchen" });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.bedroom" }))).toBe(false);
        });

        it("matches friendly name", () => {
            const pattern = new EntityPattern({ name: "Kitchen Light" });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.xyz123", name: "Kitchen Light" }))).toBe(true);
        });

        it("matches if either id suffix or name matches", () => {
            const pattern = new EntityPattern({ name: "kitchen" });
            // name doesn't match but id suffix does
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen", name: "My Light" }))).toBe(true);
            // id suffix doesn't match but name does
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.xyz", name: "kitchen" }))).toBe(true);
        });

        it("matches name glob via string pattern", () => {
            const pattern = new EntityPattern("light.kitchen_*");
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen_main" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.kitchen_accent" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.bedroom" }))).toBe(false);
        });
    });

    describe("device matching", () => {
        it("matches device name", () => {
            const pattern = new EntityPattern({ device: "Shelly 1" });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", device: { id: "shelly1", name: "Shelly 1" },
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", device: { id: "shelly2", name: "Shelly 2" },
            }))).toBe(false);
        });

        it("matches device by HADevice instance", () => {
            const dev = mockDevice({ id: "shelly1", name: "Shelly 1" });
            const pattern = new EntityPattern({ device: dev });
            const ent = mockEntity({ entity_id: "light.x", device: { id: "shelly1", name: "Shelly 1" } });
            // Override device to be exact same object
            Object.defineProperty(ent, 'device', { value: dev, writable: true, configurable: true });
            expect(pattern.matches(null as any, ent)).toBe(true);
        });

        it("rejects entity with no device", () => {
            const pattern = new EntityPattern({ device: "Shelly 1" });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(false);
        });

        it("matches device via string pattern", () => {
            const pattern = new EntityPattern("light.*[device=Shelly 1]");
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", device: { id: "shelly1", name: "Shelly 1" },
            }))).toBe(true);
        });

        it("matches device name with regex", () => {
            const pattern = new EntityPattern({ device: /^Shelly/ });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", device: { id: "shelly1", name: "Shelly 1" },
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", device: { id: "hue1", name: "Hue Bridge" },
            }))).toBe(false);
        });
    });

    describe("area matching", () => {
        it("matches area name", () => {
            const pattern = new EntityPattern({ area: "Kitchen" });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", area: { name: "Kitchen", area_id: "kitchen" },
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", area: { name: "Bedroom", area_id: "bedroom" },
            }))).toBe(false);
        });

        it("rejects entity with no area", () => {
            const pattern = new EntityPattern({ area: "Kitchen" });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(false);
        });

        it("matches area via string pattern", () => {
            const pattern = new EntityPattern("light.*[area=Kitchen]");
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", area: { name: "Kitchen", area_id: "kitchen" },
            }))).toBe(true);
        });
    });

    describe("label matching", () => {
        it("matches single label", () => {
            const pattern = new EntityPattern({ labels: ["indoor"] });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "indoor", label_id: "indoor" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "outdoor", label_id: "outdoor" }],
            }))).toBe(false);
        });

        it("OR within a group (array SearchValue)", () => {
            const pattern = new EntityPattern({ labels: [["indoor", "outdoor"]] });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "indoor", label_id: "indoor" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "outdoor", label_id: "outdoor" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "ceiling", label_id: "ceiling" }],
            }))).toBe(false);
        });

        it("AND across groups", () => {
            const pattern = new EntityPattern({ labels: ["indoor", "ceiling"] });
            // Has both
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x",
                labels: [{ name: "indoor", label_id: "indoor" }, { name: "ceiling", label_id: "ceiling" }],
            }))).toBe(true);
            // Missing one
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x",
                labels: [{ name: "indoor", label_id: "indoor" }],
            }))).toBe(false);
        });

        it("OR labels via pipe in string pattern", () => {
            const pattern = new EntityPattern("light.*[indoor|outdoor]");
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "indoor", label_id: "indoor" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "outdoor", label_id: "outdoor" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", labels: [{ name: "ceiling", label_id: "ceiling" }],
            }))).toBe(false);
        });

        it("AND labels via separate brackets in string pattern", () => {
            const pattern = new EntityPattern("light.*[indoor][ceiling]");
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x",
                labels: [{ name: "indoor", label_id: "indoor" }, { name: "ceiling", label_id: "ceiling" }],
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x",
                labels: [{ name: "indoor", label_id: "indoor" }],
            }))).toBe(false);
        });

        it("rejects entity with no labels", () => {
            const pattern = new EntityPattern({ labels: ["indoor"] });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(false);
        });
    });

    describe("state matching", () => {
        it("matches state value", () => {
            const pattern = new EntityPattern({ state: "on" });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "switch.x", state: { state: "on", attributes: {} },
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "switch.x", state: { state: "off", attributes: {} },
            }))).toBe(false);
        });
    });

    describe("attribute matching", () => {
        it("matches attribute value", () => {
            const pattern = new EntityPattern({ attributes: { brightness: "255" } });
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", state: { state: "on", attributes: { brightness: "255" } },
            }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({
                entity_id: "light.x", state: { state: "on", attributes: { brightness: "128" } },
            }))).toBe(false);
        });
    });

    describe("combined filters", () => {
        const kitchen_light = mockEntity({
            entity_id: "light.kitchen_main",
            name: "Kitchen Main",
            area: { name: "Kitchen", area_id: "kitchen" },
            labels: [{ name: "indoor", label_id: "indoor" }, { name: "ceiling", label_id: "ceiling" }],
            state: { state: "on", attributes: { brightness: "255" } },
        });

        it("matches domain + area + label via string", () => {
            const pattern = new EntityPattern("light.*[indoor][area=Kitchen]");
            expect(pattern.matches(null as any, kitchen_light)).toBe(true);
        });

        it("rejects when one filter fails", () => {
            const pattern = new EntityPattern("sensor.*[indoor][area=Kitchen]");
            expect(pattern.matches(null as any, kitchen_light)).toBe(false);
        });

        it("matches complex object pattern", () => {
            const pattern = new EntityPattern({
                domain: "light",
                name: /kitchen/i,
                area: "Kitchen",
                labels: ["indoor", "ceiling"],
                state: "on",
                attributes: { brightness: "255" },
            });
            expect(pattern.matches(null as any, kitchen_light)).toBe(true);
        });
    });

    describe("function pattern", () => {
        it("uses the function directly", () => {
            const pattern = new EntityPattern((ent) => ent.entity_id === "light.x");
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.y" }))).toBe(false);
        });
    });

    describe("regex and function SearchValues", () => {
        it("matches domain with regex", () => {
            const pattern = new EntityPattern({ domain: /^input_/ });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "input_boolean.x" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(false);
        });

        it("matches domain with function", () => {
            const pattern = new EntityPattern({ domain: ((d: string) => d.startsWith("input_")) as any });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "input_number.x" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(false);
        });

        it("matches domain with array", () => {
            const pattern = new EntityPattern({ domain: ["light", "switch"] });
            expect(pattern.matches(null as any, mockEntity({ entity_id: "light.x" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "switch.x" }))).toBe(true);
            expect(pattern.matches(null as any, mockEntity({ entity_id: "sensor.x" }))).toBe(false);
        });
    });
});

describe("EntityPattern#entitities", () => {
    const light1 = mockEntity({ entity_id: "light.a" });
    const light2 = mockEntity({ entity_id: "light.b" });
    const sensor1 = mockEntity({ entity_id: "sensor.a" });

    it("explicit subset overrides index and full scan", () => {
        // Index has all three entities, but only the explicit subset is iterated
        const index = buildMockIndex([light1, light2, sensor1]);
        const store = mockStore([light1, light2, sensor1], index);
        const pattern = new EntityPattern({ domain: "light" });
        const results = [...pattern.entitities(store, [sensor1, light1])];
        // subset wins over index; predicate still filters sensor1 out
        expect(results).toEqual([light1]);
    });

    it("explicit subset overrides full scan when no index", () => {
        const store = mockStore([light1, light2, sensor1], undefined);
        const pattern = new EntityPattern({ domain: "light" });
        const results = [...pattern.entitities(store, [sensor1])];
        expect(results).toEqual([]);
    });
});


// ---------------------------------------------------------------------------
// getIndexedSubset (tested via entitities())
// ---------------------------------------------------------------------------

// Builds a minimal mock index from a set of entities using the same key
// functions as INDICES in index.ts: domain=entity.domain, area=area.area_id,
// label=label.label_id.
function buildMockIndex(entities: any[]) {
    const maps: Record<string, Map<string, Set<any>>> = {
        domain: new Map(),
        area: new Map(),
        device: new Map(),
        label: new Map(),
    };

    for (const e of entities) {
        // domain
        addToMap(maps.domain, e.entity_id.split(".")[0], e);
        // area (keyed by area_id)
        if (e.area?.area_id) addToMap(maps.area, e.area.area_id, e);
        // device (keyed by device_id)
        if (e.device_id) addToMap(maps.device, e.device_id, e);
        // labels (keyed by label_id)
        for (const l of e.labels ?? []) addToMap(maps.label, l.label_id, e);
    }

    return { getIndex: (name: string) => maps[name] ?? null };
}

function addToMap<T>(map: Map<string, Set<T>>, key: string, value: T) {
    let set = map.get(key);
    if (!set) map.set(key, set = new Set());
    set.add(value);
}

function mockStore(entities: any[], index?: any) {
    const entityMap = Object.fromEntries(entities.map(e => [e.entity_id, e]));
    const areaMap: Record<string, any> = {};
    const deviceMap: Record<string, any> = {};
    const labelMap: Record<string, any> = {};
    for (const e of entities) {
        if (e.area) areaMap[e.area.area_id] = e.area;
        if (e.device) deviceMap[e.device_id] = e.device;
        for (const l of e.labels ?? []) labelMap[l.label_id] = l;
    }
    return {
        get(type: string, id?: string) {
            if (type === "entity") return id ? entityMap[id] : entityMap;
            if (type === "area")   return id ? areaMap[id]   : areaMap;
            if (type === "device") return id ? deviceMap[id] : deviceMap;
            if (type === "label")  return id ? labelMap[id]  : labelMap;
            return id ? undefined : {};
        },
        entityIndex: index,
    } as any;
}

describe("getIndexedSubset (via entitities())", () => {
    // Entities for index tests. area_id and label_id serve as index keys;
    // area.name and label.name are what search values are matched against.
    const lightKitchen = mockEntity({
        entity_id: "light.kitchen",
        area: { area_id: "kitchen", name: "kitchen" },
        labels: [{ label_id: "indoor", name: "indoor" }, { label_id: "ceiling", name: "ceiling" }],
        device: { id: "shelly1", name: "Shelly 1" },
    });
    const lightBedroom = mockEntity({
        entity_id: "light.bedroom",
        area: { area_id: "bedroom", name: "bedroom" },
        labels: [{ label_id: "indoor", name: "indoor" }],
        device: { id: "shelly2", name: "Shelly 2" },
    });
    const sensorKitchen = mockEntity({
        entity_id: "sensor.kitchen",
        area: { area_id: "kitchen", name: "kitchen" },
        labels: [{ label_id: "indoor", name: "indoor" }],
        device: { id: "shelly1", name: "Shelly 1" },
    });
    const switchOutdoor = mockEntity({
        entity_id: "switch.porch",
        area: { area_id: "porch", name: "porch" },
        labels: [{ label_id: "outdoor", name: "outdoor" }],
    });

    const allEntities = [lightKitchen, lightBedroom, sensorKitchen, switchOutdoor];

    function collect(pattern: EntityPattern, store: any): string[] {
        return [...pattern.entitities(store)].map((e: any) => e.entity_id).sort();
    }

    describe("fallback when no index", () => {
        it("scans all entities when entityIndex is absent", () => {
            const store = mockStore(allEntities, undefined);
            const pattern = new EntityPattern({ domain: "light" });
            expect(collect(pattern, store)).toEqual(["light.bedroom", "light.kitchen"]);
        });
    });

    describe("no indexed narrowing possible", () => {
        it("does not use index for wildcard patterns", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern("*");
            expect(collect(pattern, store)).toEqual([
                "light.bedroom", "light.kitchen", "sensor.kitchen", "switch.porch",
            ]);
        });

        it("does not use index for function patterns", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern((e: any) => e.domain === "switch");
            expect(collect(pattern, store)).toEqual(["switch.porch"]);
        });
    });

    describe("domain narrowing", () => {
        it("narrows to exact domain", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: "light" });
            expect(collect(pattern, store)).toEqual(["light.bedroom", "light.kitchen"]);
        });

        it("narrows by domain regex", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: /^(light|switch)$/ });
            expect(collect(pattern, store)).toEqual([
                "light.bedroom", "light.kitchen", "switch.porch",
            ]);
        });

        it("narrows by domain array", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: ["light", "sensor"] });
            expect(collect(pattern, store)).toEqual([
                "light.bedroom", "light.kitchen", "sensor.kitchen",
            ]);
        });

        it("returns nothing when domain not in index", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: "climate" });
            expect(collect(pattern, store)).toEqual([]);
        });
    });

    describe("area narrowing", () => {
        it("narrows to entities in the area (matched by area name)", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ area: "kitchen" });
            expect(collect(pattern, store)).toEqual(["light.kitchen", "sensor.kitchen"]);
        });

        it("resolves area_id to name — does not match on raw id", () => {
            // area_id is "kitchen" but area.name is "Kitchen" (capitalised)
            const entityWithDifferentIdAndName = mockEntity({
                entity_id: "light.hall",
                area: { area_id: "hall_area", name: "Hallway" },
            });
            const entities = [...allEntities, entityWithDifferentIdAndName];
            const index = buildMockIndex(entities);
            const store = mockStore(entities, index);
            // Match by name — succeeds
            expect(collect(new EntityPattern({ area: "Hallway" }), store)).toEqual(["light.hall"]);
            // Match by raw area_id — should NOT match
            expect(collect(new EntityPattern({ area: "hall_area" }), store)).toEqual([]);
        });
    });

    describe("label narrowing", () => {
        it("narrows to entities with a label", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ labels: ["ceiling"] });
            expect(collect(pattern, store)).toEqual(["light.kitchen"]);
        });

        it("AND logic: intersects across label groups", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ labels: ["indoor", "ceiling"] });
            // indoor matches all three; ceiling matches only light.kitchen → intersection = light.kitchen
            expect(collect(pattern, store)).toEqual(["light.kitchen"]);
        });

        it("OR logic within a label group (array SearchValue)", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ labels: [["ceiling", "outdoor"]] });
            // ceiling = light.kitchen, outdoor = switch.porch
            expect(collect(pattern, store)).toEqual(["light.kitchen", "switch.porch"]);
        });
    });

    describe("device narrowing", () => {
        it("narrows to entities with a device (matched by device name)", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ device: "Shelly 1" });
            expect(collect(pattern, store)).toEqual(["light.kitchen", "sensor.kitchen"]);
        });

        it("resolves device_id to name — does not match on raw id", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            expect(collect(new EntityPattern({ device: "shelly1" }), store)).toEqual([]);
        });

        it("narrows by device name regex", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ device: /^Shelly/ });
            expect(collect(pattern, store)).toEqual(["light.bedroom", "light.kitchen", "sensor.kitchen"]);
        });

        it("returns nothing when no entities have that device", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ device: "Nonexistent" });
            expect(collect(pattern, store)).toEqual([]);
        });
    });

    describe("multi-filter intersection", () => {
        it("intersects domain + area candidates", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: "light", area: "kitchen" });
            expect(collect(pattern, store)).toEqual(["light.kitchen"]);
        });

        it("intersects domain + label candidates", () => {
            const index = buildMockIndex(allEntities);
            const store = mockStore(allEntities, index);
            const pattern = new EntityPattern({ domain: "light", labels: ["ceiling"] });
            expect(collect(pattern, store)).toEqual(["light.kitchen"]);
        });

        it("predicate still filters index candidates that don't match", () => {
            // Manually build an index that returns an entity it shouldn't
            // (e.g. domain index "light" contains sensorKitchen as noise)
            const noisyIndex = buildMockIndex(allEntities);
            noisyIndex.getIndex("domain").get("light")!.add(sensorKitchen);

            const store = mockStore(allEntities, noisyIndex);
            const pattern = new EntityPattern({ domain: "light" });
            // sensorKitchen is in the candidate set but fails the domain predicate
            expect(collect(pattern, store)).toEqual(["light.bedroom", "light.kitchen"]);
        });
    });
});

