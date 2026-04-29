import { Connection, HassEvent } from "home-assistant-js-websocket";
import { action, observable, runInAction, createAtom, onBecomeUnobserved, _isComputingDerivation } from "mobx";
import type { IAtom } from "mobx/dist/internal";

import { throttle } from "@matchlighter/common_library/limit";
import { sync_to_observable } from "@matchlighter/common_library/sync_observable";

import { UpdateFromHAState } from "./model";
import { DeepReadonly } from "./util";

export interface RegistryConfig<T> {
    id_key?: string;

    list_method?: string;
    get_method?: string;

    event?: string;
    /**
     * "state": Event contains new state
     * "notification": Event is a notification; fetch new data via WS
     * "refresh": Event is a notification; refresh entire registry
     */
    event_type?: "notification" | "state" | "refresh";
    factory?: () => T;

    ignore?: (record: any) => boolean;
}

export interface IRegistry<T> {
    isInitialized: boolean;
    entries: DeepReadonly<{ [key: string]: T }>;
    get(id: string): DeepReadonly<T>;
}

const eqSet = (xs, ys) =>
    xs.size === ys.size &&
    [...xs].every((x) => ys.has(x));

export class FrontendLinkedRegistry<T> implements IRegistry<T> {
    private collectionAtom: IAtom;
    private entryObjects = new Map<string, T>();
    private entryAtoms = new Map<string, IAtom>();

    constructor(readonly _hass_key: string, readonly options: {
        factory?: RegistryConfig<T>['factory'],
    }) {

    }

    @observable private accessor _initialized = false;
    get isInitialized() { return this._initialized; }

    private _lastkeys: Set<string>;
    private _lastdata: any;

    @action
    updateHassObject(hass: any) {
        const data = hass[this._hass_key] || {};
        const keyset = new Set(Object.keys(data));

        this._initialized = true;

        if (this._lastdata) {
            if (!eqSet(keyset, this._lastkeys)) this.collectionAtom.reportChanged();

            for (const key of keyset) {
                if (!this._lastkeys.has(key)) {
                    this.entryAtoms.get(key)?.reportChanged();
                } else if (data[key] !== this._lastdata[key]) {
                    if (this.entryObjects.has(key)) {
                        sync_to_observable(this.entryObjects.get(key), data[key], {});
                    } else {
                        this.entryAtoms.get(key)?.reportChanged();
                    }
                }
            }
        }

        this._lastdata = data;
        this._lastkeys = keyset;
    }

    private makeEntry(value: any): T {
        if (!value) return null;

        if (this.options.factory) {
            const constructed = this.options.factory();
            for (const [k, v] of Object.entries(value)) {
                let descriptor: PropertyDescriptor | undefined;
                let proto: any = constructed;
                while (proto) {
                    descriptor = Object.getOwnPropertyDescriptor(proto, k);
                    if (descriptor) break;
                    proto = Object.getPrototypeOf(proto);
                }
                if (descriptor && descriptor.get && !descriptor.set) continue;
                (constructed as any)[k] = v;
            }
            return constructed;
        } else {
            return value;
        }
    }

    get(id: string): DeepReadonly<T> {
        const entry = this._lastdata?.[id];

        if (_isComputingDerivation()) {
            let atom = this.entryAtoms.get(id);
            let obsobj = this.entryObjects.get(id);

            if (!atom) {
                atom = createAtom(`RegistryEntry<${id}>`);
                obsobj = this.makeEntry(entry);

                onBecomeUnobserved(atom, () => {
                    this.entryAtoms.delete(id);
                    this.entryObjects.delete(id);
                });

                this.entryAtoms.set(id, atom);
                this.entryObjects.set(id, obsobj);
            }

            return obsobj as any;
        } else {
            return this.makeEntry(entry) as any;
        }
    }

    get entries() {
        return new Proxy(this._lastdata || {}, {
            get: (target, prop: string) => {
                return this.get(prop);
            },
            ownKeys: (target) => {
                this.collectionAtom.reportObserved();
                return Object.keys(this._lastdata || {});
            },
            has: (target, prop: string) => {
                return !!this.get(prop);
            },
        });
    }
}

export class Registry<T> implements IRegistry<T> {
    constructor(
        private readonly registry_key: string,
        private readonly options: RegistryConfig<T>,
    ) {
        options.list_method ||= `config/${registry_key}_registry/list`;
        options.get_method ||= `config/${registry_key}_registry/get`;

        options.event ||= `${registry_key}_registry_updated`;
        options.event_type ||= "refresh";
    }

    @observable private accessor _initialized = false;
    get isInitialized() { return this._initialized; }

    @observable.shallow private accessor _registry: { [key: string]: T } = {};
    get entries(): DeepReadonly<typeof this._registry> { return this._registry as any; }

    get(id: string) {
        return this.entries[id];
    }

    private connection: Connection;

    async connect(ha: Connection) {
        this.connection = ha;

        ha.addEventListener("ready", () => this.fullSync());
        ha.subscribeEvents((x) => this.handleUpddateEvent(x as any), this.options.event);

        if (ha.connected) {
            await this.fullSync();
        }
    }

    async fullSync() {
        const full_registry: any[] = await this.connection.sendMessagePromise({
            type: this.options.list_method,
        });

        const data = {};
        for (let item of full_registry) {
            if (this.options.ignore?.(item)) continue;
            data[this.getId(item)] = item;
        }

        runInAction(() => {
            if (this.options.factory) {
                for (let k of Object.keys(this._registry)) {
                    if (!data[k]) {
                        delete this._registry[k];
                    }
                }

                for (let [k, v] of Object.entries(data)) {
                    if (!this._registry[k]) {
                        this._registry[k] = this.options.factory();
                    }
                    this.updateEntry(k, v);
                }
            } else {
                sync_to_observable(this._registry, data, {});
            }

            this._initialized = true;
        });
    }

    @throttle({ interval: 100 })
    private async throttled_full_sync() {
        await this.fullSync();
    }

    protected async handleUpddateEvent(evt: HassEvent) {
        if (this.options.event_type == 'state') {
            const { entity_id, new_state } = evt.data;
            if (this.checkIgnored(entity_id, evt)) {
                this.updateEntry(entity_id, new_state);
            }
        } else {
            const id = this.getId(evt.data);

            if (evt.data.action == 'delete') {
                runInAction(() => {
                    delete this._registry[id];
                });
            } else {
                if (this.options.event_type == 'refresh') {
                    await this.throttled_full_sync();
                } else {
                    const record = await this.connection.sendMessagePromise({
                        type: this.options.get_method,
                        [this.options.id_key || `${this.registry_key}_id`]: id,
                    });
                    if (this.checkIgnored(id, record)) {
                        this.updateEntry(id, record);
                    }
                }
            }
        }
    }

    @action
    private updateEntry(id: string, record: any) {
        let entry = this._registry[id];

        if (!entry) {
            this._registry[id] = entry = this.options.factory?.() ?? observable({}, {}, { deep: false }) as any;
        }

        if (entry[UpdateFromHAState]) {
            entry[UpdateFromHAState](record);
        } else {
            sync_to_observable(entry, record, {});
        }
    }

    protected getId(record: any) {
        return this.options.id_key ? record[this.options.id_key] : (record.__pk ?? record[`${this.registry_key}_id`] ?? record.id);
    }

    protected checkIgnored(id: string, record: any) {
        if (this.options.ignore?.(record)) {
            this.deleteEntry(id);
            return false;
        } else {
            return true;
        }
    }

    @action
    deleteEntry(id: string) {
        delete this._registry[id];
    }
}
