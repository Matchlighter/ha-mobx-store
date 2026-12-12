import { sync_to_observable } from "@matchlighter/common_library/sync_observable";
import { Connection, getConfig, HassConfig } from "home-assistant-js-websocket";
import { HomeAssistant } from "home-assistant-types";
import { action, observable, runInAction } from "mobx";
import { Constructor } from "type-fest";

import { HAArea } from "./model/area";
import { HADevice } from "./model/device";
import { HAEntity, HAEntityConfig } from "./model/entity";
import { HAFloor } from "./model/floor";
import { HALabel } from "./model/label";

import { IndexSpec, ObservingIndexer } from "./indexer";
import { LabelRegistryEntry, subscribeLabelRegistry } from "./label_registry";
import { FrontendLinkedRegistry, IRegistry, Registry, RegistryConfig } from "./registry";
import { EntityPattern, SearchParameter } from "./search";
import { DeepReadonly, backgroundSync } from "./util";

const INDICES: IndexSpec<HAEntityConfig> = {
    domain: (e) => e.domain,
    area: (e) => e.area?.area_id,
    label: (e) => [...e.label_ids || [], ...e.device?.label_ids || []],
    device: (e) => e.device_id,
}

interface RegistryDef<T> {
    api_resource?: string,
    frontend_resource?: string,
    options: RegistryConfig<T>,
    model: Constructor<T>
}

const REGISTRY_DEFS = {
    state: {
        api_resource: 'entity',
        model: HAEntity,
        options: {
            list_method: "get_states",
            event: "state_changed",
            event_type: "state",
        }
    },
    entity: {
        frontend_resource: 'entities',
        model: HAEntityConfig,
        options: {
            event_type: "notification",
            ignore: e => !!e.disabled_by,
        }
    },
    device: {
        model: HADevice,
        options: {
        }
    },
    label: {
        model: HALabel,
        options: {
        }
    },
    floor: {
        model: HAFloor,
        options: {
        }
    },
    area: {
        model: HAArea,
        options: {
        }
    },
} as const satisfies Record<string, RegistryDef<any>>;

type RegistryTypes = keyof typeof REGISTRY_DEFS;
type InferRegistryType<T> = T extends RegistryTypes ? typeof REGISTRY_DEFS[T]['model'] extends Constructor<infer R> ? R : never : never;

const API_TO_WEB = {};
const WEB_TO_API = {};
for (let [k, v] of Object.entries(REGISTRY_DEFS) as [string, RegistryDef<any>][]) {
    API_TO_WEB[v.api_resource ?? k] = v.frontend_resource ?? k + "s";
    WEB_TO_API[v.frontend_resource ?? k + "s"] = v.api_resource ?? k;
}

export abstract class BaseHAMobXStore {
    entityIndex?: ObservingIndexer<HAEntityConfig>;

    abstract get ha_config(): DeepReadonly<HassConfig>;

    get isInitialized() { return Object.values(this.registries).every(r => r.isInitialized); }

    abstract get registries(): {
        [K in RegistryTypes as `${K}Registry`]: IRegistry<InferRegistryType<K>>
    }

    enableEntityIndex() {
        if (!this.entityIndex) {
            this.entityIndex = new ObservingIndexer(INDICES, this.registries.entityRegistry.indexSource());
        }
        return this.entityIndex;
    }

    /** Releases subscriptions and indices held by this store. */
    dispose() {
        this.entityIndex?.dispose();
        this.entityIndex = undefined;
    }

    searchEntities(criteria: SearchParameter) {
        const s = new EntityPattern(criteria);
        return s.entitities(this);
    }

    get<T extends RegistryTypes>(type: T): Record<string, InferRegistryType<T>>
    get<T extends RegistryTypes>(type: T, id: string): InferRegistryType<T>
    get(type: string, ...args: [id?: string]) {
        // Dispatch on arity: `get(type, undefined)` (e.g. a model with no area_id) is a missing lookup, not "all"
        if (args.length === 0) {
            // @ts-ignore
            return this.registries[type + "Registry"].entries;
        }
        const [id] = args;
        if (id == null) return undefined;
        // @ts-ignore
        return this.registries[type + "Registry"].get(id);
    }

    /**
     * The registry type and id of a model object from this store (eg an `HAEntity` from `get("state", ...)`), so it can be
     * looked up again with `get(type, id)`. `undefined` for anything else, including models of another store.
     */
    identify(obj: unknown): { type: RegistryTypes, id: string } | undefined {
        for (const type of Object.keys(REGISTRY_DEFS) as RegistryTypes[]) {
            const id = this.registries[`${type}Registry`].idOf(obj);
            if (id !== undefined) return { type, id };
        }
        return undefined;
    }

    protected buildRegistries<T>(f: (def: RegistryDef<any>, key: string, options: RegistryConfig<any>) => T) {
        return Object.fromEntries(Object.entries(REGISTRY_DEFS).map(([key, def]: [string, RegistryDef<any>]) => {
            // Per-store copy: REGISTRY_DEFS is module state shared by every store instance
            const options: RegistryConfig<any> = { ...def.options };
            options.factory ||= () => new def.model(this);
            const registry = f(def, key, options);
            return [key + "Registry", registry];
        })) as Record<string, T>;
    }
}

export type FrontendHassProxy = Omit<HomeAssistant, 'states' | 'entities' | 'devices' | 'labels' | 'floors' | 'areas'> & {
    states: Record<string, HAEntity>;
    entities: Record<string, HAEntityConfig>;
    devices: Record<string, HADevice>;
    labels: Record<string, HALabel>;
    floors: Record<string, HAFloor>;
    areas: Record<string, HAArea>;
};

export class HAWebMobXStore extends BaseHAMobXStore {
    constructor(hass?: HomeAssistant) {
        super();

        this._registries = this.buildRegistries((def, key, options) => new FrontendLinkedRegistry(def.frontend_resource ?? key + "s", options));

        if (hass) this.hass = hass;
    }

    private readonly _registries: Record<string, FrontendLinkedRegistry<any>>;
    get registries(): BaseHAMobXStore["registries"] { return this._registries as any; }

    @observable.ref
    private accessor haConfigStore: any;
    get ha_config(): DeepReadonly<HassConfig> { return this.haConfigStore }

    private _hass: HomeAssistant;
    set hass(hass: HomeAssistant) {
        if (hass === this._hass) return;
        this._hass = hass;
        runInAction(() => {
            this.haConfigStore = hass.config;
            for (let [key, r] of Object.entries(this._registries)) {
                if (key === "labelRegistry") continue;
                r.updateHassObject(hass);
            }
        });
        this.syncLabelSource(hass);
    }

    // HA frontend `hass` has no `labels`; the label registry then comes over the websocket.
    // A `hass.labels` (e.g. test mocks) takes precedence.
    private _labelConnection?: Connection;
    private _unsubLabels?: () => void;
    private _wsLabels?: Record<string, LabelRegistryEntry>;

    private syncLabelSource(hass: any) {
        const labelRegistry = this._registries.labelRegistry;
        if ("labels" in hass) {
            this.setLabelConnection(undefined);
            labelRegistry.updateHassObject(hass);
            return;
        }

        this.setLabelConnection(hass.connection);
        // Mark initialized (possibly empty) until labels arrive
        if (!labelRegistry.isInitialized) labelRegistry.updateData(this._wsLabels);
    }

    private setLabelConnection(conn: Connection | undefined) {
        if (conn === this._labelConnection) return;
        this._unsubLabels?.();
        this._unsubLabels = undefined;
        this._wsLabels = undefined;
        this._labelConnection = conn;
        if (!conn) return;

        // Labels are optional: a partial/stub connection (tests, minimal card mounts) must not break `set hass`
        try {
            this._unsubLabels = subscribeLabelRegistry(conn, (labels) => {
                this._wsLabels = Object.fromEntries(labels.map((l) => [l.label_id, l]));
                this._registries.labelRegistry.updateData(this._wsLabels);
            });
        } catch (err) {
            console.warn("ha-mobx-store: cannot subscribe to label registry; labels unavailable", err);
        }
    }

    dispose() {
        this.setLabelConnection(undefined);
        super.dispose();
    }

    createProxyHass(): FrontendHassProxy {
        const proxy = new Proxy({}, {
            get: (_target, prop) => {
                if (prop === "config") return this.ha_config;

                let rkey;
                if (prop == "states") rkey = "state";
                rkey ??= WEB_TO_API[prop as string];

                if (rkey && this.registries[rkey + "Registry"]?.isInitialized) {
                    return this.registries[rkey + "Registry"].entries;
                }

                return this._hass?.[prop];
            },
            has: (_target, prop) => {
                return Reflect.has(this._hass, prop);
            },
        }) as any;
        return proxy;
    }
}

export class HAMobXStore extends BaseHAMobXStore {
    constructor(connection: Connection) {
        super();

        this._ha_api = connection;

        this._registries = this.buildRegistries((def, key, options) => new Registry(def.api_resource ?? key, options));

        this.connect();
    }

    @observable
    private accessor haConfigStore: any;
    get ha_config(): DeepReadonly<HassConfig> { return this.haConfigStore }

    get isInitialized() { return this.haConfigStore && super.isInitialized; }

    private readonly _registries: Record<string, Registry<any>>;
    get registries(): BaseHAMobXStore["registries"] { return this._registries as any; }

    private _ha_api: Connection;

    private connect() {
        const syncConfig = () => backgroundSync(this._ha_api, "config sync", () => this.syncConfigNow());

        this._ha_api.addEventListener("ready", syncConfig);

        backgroundSync(this._ha_api, "core_config_updated subscription", () => this._ha_api.subscribeEvents(syncConfig, "core_config_updated"));

        for (let r of Object.values(this._registries)) {
            r.connect(this._ha_api);
        }

        if (this._ha_api.connected) {
            syncConfig();
        }
    }

    @action.bound
    private async syncConfigNow() {
        const cfg = await getConfig(this._ha_api);
        runInAction(() => {
            this.haConfigStore ??= {};
            sync_to_observable(this.haConfigStore, cfg, {});
        });
    }
}
