
import type { Context, HassEntity, HassEntityAttributeBase } from "home-assistant-js-websocket";
import { computed, observable, toJS } from "mobx";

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

    /**
     * Inspect (eg. `console.log`) as the HassEntity this mirrors. By default the output is the back-reference to the whole store, and
     * omits `state`/`attributes` (they live in private accessor storage).
     */
    [Symbol.for("nodejs.util.inspect.custom")](depth: number, options: any, inspect: (v: any, o: any) => string) {
        const name = options.stylize(this.constructor.name, 'special');
        if (depth < 0) return `[${name} ${this.entity_id}]`;

        const { entity_id, state, last_changed, last_updated, context } = this;
        const plain = { entity_id, state, attributes: toJS(this.attributes), last_changed, last_updated, context };
        return `${name} ${inspect(plain, { ...options, depth })}`;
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
    @observable accessor device_id: string;
    unique_id: string;
    config_entry_id: string;

    platform: string;
    @observable accessor original_name: string;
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
