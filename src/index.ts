import { sync_to_observable } from "@matchlighter/common_library/sync_observable";
import { Connection, getConfig, HassConfig, HassEntity } from "home-assistant-js-websocket";
import { action, observable, runInAction } from "mobx";
import { Replace } from "type-fest";

import { HAArea } from "./model/area";
import { HADevice } from "./model/device";
import { HAEntity, HAEntityConfig } from "./model/entity";
import { HAFloor } from "./model/floor";
import { HALabel } from "./model/label";

import { ObservingIndexer, IndexSpec } from "./indexer";
import { Registry } from "./registry";
import { DeepReadonly } from "./util";
import { EntityPattern, SearchParameter } from "./search";

type InferRegistryType<T> = T extends Registry<infer R> ? R : never;

const INDICES: IndexSpec<HAEntityConfig> = {
    domain: (e) => e.domain,
    area: (e) => e.area?.area_id,
    label: (e) => e.labels.map(l => l.label_id),
    device: (e) => e.device_id,
}

export class HAMobXStore {
    constructor(connection: Connection) {
        this._ha_api = connection;
        this.connect();
    }

    @observable
    private accessor haConfigStore: any;
    get ha_config(): DeepReadonly<HassConfig> { return this.haConfigStore }

    get isInitialized() { return this.haConfigStore && Object.values(this.registries).every(r => r.isInitialized); }

    readonly registries = {
        stateRegistry: new Registry<HAEntity>('entity', {
            list_method: "get_states",
            event: "state_changed",
            event_type: "state",
            factory: () => new HAEntity(this),
        }),
        entityRegistry: new Registry<HAEntityConfig>('entity', {
            event_type: "notification",
            factory: () => new HAEntityConfig(this),
            ignore: e => !!e.disabled_by,
        }),
        deviceRegistry: new Registry<HADevice>('device', {
            factory: () => new HADevice(this),
        }),
        labelRegistry: new Registry<HALabel>('label', {
            factory: () => new HALabel(this),
        }),
        floorRegistry: new Registry<HAFloor>('floor', {
            factory: () => new HAFloor(this),
        }),
        areaRegistry: new Registry<HAArea>('area', {
            factory: () => new HAArea(this),
        }),
    } as const;

    private _ha_api: Connection;

    entityIndex?: ObservingIndexer<HAEntityConfig>;

    enableEntityIndex() {
        if (!this.entityIndex) {
            this.entityIndex = new ObservingIndexer(INDICES, this.get("entity"));
        }
        return this.entityIndex;
    }

    searchEntities(criteria: SearchParameter) {
        const s = new EntityPattern(criteria);
        return s.entitities(this);
    }

    get<T extends Replace<keyof typeof this.registries, "Registry", "">>(type: T): Record<string, InferRegistryType<typeof this.registries[`${T}Registry`]>>
    get<T extends Replace<keyof typeof this.registries, "Registry", "">>(type: T, id: string): InferRegistryType<typeof this.registries[`${T}Registry`]>
    get(type: string, id?: string) {
        if (id === undefined) {
            // @ts-ignore
            return this.registries[type + "Registry"].entries;
        } else {
            // @ts-ignore
            return this.registries[type + "Registry"].get(id);
        }
    }

    private connect() {
        this._ha_api.addEventListener("ready", () => this.syncConfigNow());

        this._ha_api.subscribeEvents(this.syncConfigNow, "core_config_updated");

        for (let r of Object.values(this.registries)) {
            r.connect(this._ha_api);
        }

        if (this._ha_api.connected) {
            this.syncConfigNow();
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
