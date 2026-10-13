import { computed, observable } from "mobx";
import type { HAMobXStore } from "../";

export class HALabel {
    constructor(private store: HAMobXStore) { }

    @observable accessor color: string | null;
    @observable accessor created_at: number;
    @observable accessor description: string | null;
    @observable accessor icon: string | null;
    @observable accessor label_id: string;
    @observable accessor name: string;
    @observable accessor modified_at: number;

    @computed get entities() {
        const index = this.store.entityIndex;
        return index?.getItems("label", this.label_id) ?? Object.values(this.store.get("entity")).filter(e => e.labels.some(l => l.label_id === this.label_id));
    }

    @computed get devices() {
        // TODO Index Devices by label_id to avoid full scan here
        return Object.values(this.store.get("device")).filter(d => d.labels.some(l => l.label_id === this.label_id));
    }
}
