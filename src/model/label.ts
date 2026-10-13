import { computed } from "mobx";
import type { HAMobXStore } from "../";

export class HALabel {
    constructor(private store: HAMobXStore) { }
    
    color;
    created_at;
    description;
    icon;
    label_id;
    name;
    modified_at;

    @computed get entities() {
        const index = this.store.entityIndex;
        return index?.getItems("label", this.label_id) ?? Object.values(this.store.get("entity")).filter(e => e.labels.some(l => l.label_id === this.label_id));
    }

    @computed get devices() {
        // TODO Index Devices by label_id to avoid full scan here
        return Object.values(this.store.get("device")).filter(d => d.labels.some(l => l.label_id === this.label_id));
    }
}
