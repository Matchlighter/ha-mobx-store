import { sync_to_observable } from "@matchlighter/common_library/sync_observable";
import { Connection, getConfig, HassConfig } from "home-assistant-js-websocket";
import { action, observable, runInAction } from "mobx";
import { Replace } from "type-fest";

import { HAArea } from "./model/area";
import { HADevice } from "./model/device";
import { HAEntity, HAEntityConfig } from "./model/entity";
import { HAFloor } from "./model/floor";
import { HALabel } from "./model/label";

import { Registry } from "./registry";
import { DeepReadonly } from "./util";

type HAPrimitive = number | string | boolean;
type SearchValue<T = string> = T | T[] | RegExp | ((value: any) => boolean);
type SearchParameter = string | ((entity: HAEntity) => boolean) | {
    domain: SearchValue,
    name: SearchValue,
    label: SearchValue,
    attributes: { [key: string]: SearchValue<HAPrimitive> },
    state: SearchValue<HAPrimitive>,
};

type InferRegistryType<T> = T extends Registry<infer R> ? R : never;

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
        labelRegistry: new Registry<HALabel>('label', {}),
        floorRegistry: new Registry<HAFloor>('floor', {}),
        areaRegistry: new Registry<HAArea>('area', {
            factory: () => new HAArea(this),
        }),
    } as const;

    private _ha_api: Connection;

    get<T extends Replace<keyof typeof this.registries, "Registry", "">>(type: T): Record<string, InferRegistryType<typeof this.registries[`${T}Registry`]>>
    get<T extends Replace<keyof typeof this.registries, "Registry", "">>(type: T, id: string): InferRegistryType<typeof this.registries[`${T}Registry`]>
    get(type: string, id?: string) {
        if (id === undefined) {
            return this.registries[type + "Registry"].entries;
        } else {
            return this.registries[type + "Registry"].get(id);
        }
    }

    // "domain.name[label|other_label][attr=value][state=value]"
    //   name component supports spaces and will also search friendly_name
    // { domain: , name: , label: , attributes: { attr: }, state: }
    //   Each component may be a value, an array, a regex, or a function
    // (entity) => boolean
    searchEntities(search: SearchParameter): HAEntity[] {
        // TODO Implement
        // return Object.values(this.entityStore).filter((ent) => ent.entity_id.includes(search));
        return []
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
