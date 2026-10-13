
import type { Context, HassEntity, HassEntityAttributeBase } from "home-assistant-js-websocket";
import { computed, observable } from "mobx";

import { sync_to_observable } from "@matchlighter/common_library/sync_observable";

import { UpdateFromHAState } from ".";
import type { HAMobXStore } from "../";

export class HAEntity implements HassEntity {
    constructor(private store: HAMobXStore) { }

    entity_id: string;

    @observable accessor state: any;

    @observable accessor last_changed: string;
    @observable accessor last_updated: string;

    @observable.shallow
    accessor attributes: HassEntityAttributeBase & { [key: string]: any; } = {};

    context: Context;

    get domain() {
        return this.entity_id.split(".")[0];
    }

    @computed get config() {
        return this.store.get("entity", this.entity_id);
    }

    [UpdateFromHAState](new_state: any) {
        const { attributes, ...rest } = new_state;
        sync_to_observable(this.attributes, attributes);
        Object.assign(this, rest);
    }
}

export class HAEntityConfig {
    constructor(private store: HAMobXStore) { }

    id: string;
    entity_id: string;
    device_id: string;
    unique_id: string;
    config_entry_id: string;

    platform: string;
    original_name: string;
    @observable accessor name: string;

    created_at: number;
    @observable accessor modified_at: number;

    @observable accessor area_id: string;
    @observable accessor label_ids: string[];

    get domain() {
        return this.entity_id.split(".")[0];
    }

    @computed get state() {
        return this.store.get("state", this.entity_id);
    }

    @computed get device() {
        return this.store.get("device", this.device_id);
    }

    @computed get area() {
        return this.store.get("area", this.area_id) ?? this.device?.area;
    }

    @computed.struct get labels() {
        const label_ids = [...this.label_ids || [], ...this.device?.label_ids || []];
        return label_ids.map((label_id) => this.store.get("label", label_id)).filter(Boolean);
    }

    [UpdateFromHAState](new_state: any) {
        const { labels, ...rest } = new_state;

        this.label_ids = labels;
        Object.assign(this, rest);
    }
}
