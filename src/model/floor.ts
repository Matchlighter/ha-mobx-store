import { computed, observable } from "mobx";
import type { HAMobXStore } from "../";

export class HAFloor {
    constructor(private store: HAMobXStore) { }

    @observable accessor floor_id: string;
    @observable accessor name: string;
    @observable accessor level: number | null;
    @observable accessor icon: string | null;
    @observable accessor aliases: string[];
    @observable accessor created_at: number;
    @observable accessor modified_at: number;

    @computed get areas() {
        // TODO Index Areas by floor_id to avoid full scan here
        return Object.values(this.store.get("area")).filter(a => a.floor_id === this.floor_id);
    }
}
