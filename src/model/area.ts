import { computed, observable } from "mobx";
import { UpdateFromHAState } from ".";
import type { HAMobXStore } from "../";

export class HAArea {
    constructor(private store: HAMobXStore) { }

    // Area
    @observable accessor area_id: string;
    @computed get area() { return this.store.get("area", this.area_id); }

    // Floor
    @observable accessor floor_id: string;
    @computed get floor() { return this.store.get("floor", this.floor_id); }

    // Labels
    @observable accessor label_ids: string[];
    @computed.struct get labels() {
        return (this.label_ids || []).map((label_id) => this.store.get("label", label_id)).filter(Boolean);
    }

    @computed get devices() {
        // TODO Index Devices by area_id to avoid full scan here
        return Object.values(this.store.get("device")).filter(d => d.area?.area_id === this.area_id);
    }

    @computed get entities() {
        const index = this.store.entityIndex;
        return index?.getItems("area", this.area_id) ?? Object.values(this.store.get("entity")).filter(e => e.area?.area_id === this.area_id);
    }

    @observable accessor name: string;
    @observable accessor aliases: string[];
    @observable accessor icon: string;
    @observable accessor picture: string;
    @observable accessor created_at: string;
    @observable accessor modified_at: string;

    [UpdateFromHAState](new_state: any) {
        const { labels, ...rest } = new_state;

        this.label_ids = labels;
        Object.assign(this, rest);
    }

    get __pk() { return this.area_id; }
}
