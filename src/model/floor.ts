import { computed } from "mobx";
import type { HAMobXStore } from "../";

export class HAFloor {
    constructor(private store: HAMobXStore) { }

    floor_id;
    // TODO

    @computed get areas() {
        // TODO Index Areas by floor_id to avoid full scan here
        return Object.values(this.store.get("area")).filter(a => a.floor_id === this.floor_id);
    }
}
