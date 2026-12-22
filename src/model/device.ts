import type { HAMobXStore } from "../";
import type { HAArea } from "./area";
import { UpdateFromHAState } from ".";
import { computed, observable } from "mobx";

export class HADevice {
    constructor(private store: HAMobXStore) { }

    id: string;

    // Area: HA child devices (`parent_device_id`) without an area of their own inherit their parent's (labels don't).
    @observable accessor area_id: string;
    // Annotated: inferring through the parent's `area` is circular and gives `any`
    @computed get area(): HAArea { return this.store.get("area", this.area_id) ?? this.parent_device?.area; }

    @observable accessor parent_device_id: string | null;
    @computed get parent_device() { return this.store.get("device", this.parent_device_id); }

    // Labels
    @observable accessor label_ids: string[];
    @computed.struct get labels() {
        return (this.label_ids || []).map((label_id) => this.store.get("label", label_id)).filter(Boolean);
    }

    @computed get entities() {
        const index = this.store.entityIndex;
        return index?.getItems("device", this.id) ?? Object.values(this.store.get("entity")).filter(e => e.device_id === this.id);
    }

    @observable accessor configuration_url: string;
    @observable accessor config_entries: any;
    @observable accessor connections: any;
    @observable accessor created_at: string;
    @observable accessor disabled_by: string;
    @observable accessor entry_type: string;
    @observable accessor hw_version: string;
    @observable accessor identifiers: string[];
    @observable accessor manufacturer: string;
    @observable accessor model: string;
    @observable accessor model_id: string;
    @observable accessor modified_at: string;
    @observable accessor name_by_user: string;
    @observable accessor name: string;
    @observable.struct accessor primary_config_entry: any;
    @observable accessor serial_number: string;
    @observable accessor sw_version: string;
    @observable accessor via_device_id: string;

    @computed get via_device() {
        return this.store.get("device", this.via_device_id);
    }

    [UpdateFromHAState](new_state: any) {
        const { labels, ...rest } = new_state;

        this.label_ids = labels;
        Object.assign(this, rest);
    }
}
