import { Connection, HassEvent } from "home-assistant-js-websocket";
import { action, observable, runInAction, createAtom, _isComputingDerivation, type ObservableSet } from "mobx";
import type { IAtom } from "mobx/dist/internal";

import { throttle } from "@matchlighter/common_library/limit";
import { sync_to_observable } from "@matchlighter/common_library/sync_observable";

import { UpdateFromHAState } from "./model";
import { DeepReadonly, backgroundSync } from "./util";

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
    /** The id of an entry object this registry made (see `RegistryConfig.factory`), or `undefined` if it didn't make it */
    idOf(entry: unknown): string | undefined;
    /**
     * Opens an `IndexSource` for `ObservingIndexer`. Call `release()` on the returned source when done
     * so the registry can drop any bookkeeping it keeps only for indexing.
     */
    indexSource(): IndexSource<T>;
}

/**
 * What `ObservingIndexer` needs from a collection:
 * - `keys`: an `observe()`-able MobX collection whose keys (object/map) or values (set) are the item ids,
 *   so adds/removes are delivered in O(1);
 * - `resolve(id)`: returns the live item; it is read inside the indexer's per-item reactions, so it must be
 *   MobX-tracked (that observation is what keeps lazily-materialised models alive and updated);
 * - `release()`: called when the indexer is disposed.
 */
export interface IndexSource<T> {
    keys: object;
    resolve(id: string): T;
    release(): void;
}

/** Error code of HA's websocket API for a record that doesn't exist */
const ERR_NOT_FOUND = "not_found";

const eqSet = (xs, ys) =>
    xs.size === ys.size &&
    [...xs].every((x) => ys.has(x));

export class FrontendLinkedRegistry<T> implements IRegistry<T> {
    private collectionAtom: IAtom = createAtom(`RegistryCollection<${this._hass_key}>`);
    private entryObjects = new Map<string, T>();
    /** Id of each entry object made by `factory` */
    private entryIds = new WeakMap<object, string>();
    private entryAtoms = new Map<string, IAtom>();
    /** Ids currently in the registry; only maintained while an index holds a source (see `indexSource`). */
    private keySet?: ObservableSet<string>;
    private keySetUsers = 0;

    constructor(readonly _hass_key: string, readonly options: {
        factory?: RegistryConfig<T>['factory'],
    }) {

    }

    @observable private accessor _initialized = false;
    get isInitialized() { return this._initialized; }

    private _lastkeys: Set<string>;
    private _lastdata: any;

    updateHassObject(hass: any) {
        this.updateData(hass[this._hass_key]);
    }

    /** Replaces the registry contents with `data` (records keyed by id). Changed records must be new objects. */
    @action
    updateData(data: Record<string, any> | undefined) {
        data ||= {};
        const keyset = new Set(Object.keys(data));
        const lastdata = this._lastdata;

        this._initialized = true;
        this._lastdata = data;
        this._lastkeys = keyset;

        if (lastdata) {
            const lastkeys = new Set(Object.keys(lastdata));
            if (!eqSet(keyset, lastkeys)) this.collectionAtom.reportChanged();

            for (const key of new Set([...keyset, ...lastkeys])) {
                if (data[key] === lastdata[key]) continue;

                const atom = this.entryAtoms.get(key);
                if (!atom) continue;

                const current = this.entryObjects.get(key);
                if (current && data[key]) {
                    // Keep model identity; observable fields notify their own observers
                    applyRecord(current, data[key], lastdata[key]);
                } else {
                    // Entry appeared or disappeared
                    this.entryObjects.set(key, this.makeEntry(key, data[key]));
                    atom.reportChanged();
                }
            }
        }

        this.syncKeySet(keyset, lastdata);
    }

    /** Applies key adds/removes to `keySet` (no-op unless an index is open). */
    private syncKeySet(keyset: Set<string>, lastdata: Record<string, any> | undefined) {
        const keys = this.keySet;
        if (!keys) return;

        for (const key of keyset) {
            if (!lastdata || !(key in lastdata)) keys.add(key);
        }
        for (const key of Object.keys(lastdata || {})) {
            if (!keyset.has(key)) keys.delete(key);
        }
    }

    indexSource(): IndexSource<T> {
        if (!this.keySet) {
            const keys = observable.set<string>([], { name: `RegistryKeys<${this._hass_key}>` });
            runInAction(() => {
                for (const id of Object.keys(this._lastdata || {})) keys.add(id);
            });
            this.keySet = keys;
        }
        this.keySetUsers++;

        let released = false;
        return {
            keys: this.keySet,
            // Read inside the indexer's reactions: observing the entry atom keeps the model cached and updated
            resolve: (id) => this.get(id) as T,
            release: () => {
                if (released) return;
                released = true;
                if (--this.keySetUsers === 0) this.keySet = undefined;
            },
        };
    }

    idOf(entry: unknown): string | undefined {
        return typeof entry == "object" && entry ? this.entryIds.get(entry) : undefined;
    }

    private makeEntry(id: string, value: any): T {
        if (!value) return null;

        if (this.options.factory) {
            const constructed = this.options.factory();
            this.entryIds.set(constructed as object, id);
            applyRecord(constructed, value);
            return constructed;
        } else {
            return value;
        }
    }

    get(id: string): DeepReadonly<T> {
        const entry = this._lastdata?.[id];

        if (_isComputingDerivation()) {
            let atom = this.entryAtoms.get(id);

            if (!atom) {
                atom = createAtom(`RegistryEntry<${id}>`, undefined, () => {
                    this.entryAtoms.delete(id);
                    this.entryObjects.delete(id);
                });

                this.entryAtoms.set(id, atom);
                this.entryObjects.set(id, this.makeEntry(id, entry));
            }

            atom.reportObserved();
            return this.entryObjects.get(id) as any;
        } else {
            return this.makeEntry(id, entry) as any;
        }
    }

    get entries() {
        return new Proxy(this._lastdata || {}, {
            get: (target, prop) => {
                if (typeof prop !== "string") return Reflect.get(target, prop);
                return this.get(prop);
            },
            ownKeys: (target) => {
                this.collectionAtom.reportObserved();
                return Object.keys(this._lastdata || {});
            },
            has: (target, prop) => {
                if (typeof prop !== "string") return Reflect.has(target, prop);
                return !!this.get(prop);
            },
            // Reflect current data, not the (possibly stale) proxy target, so a long-lived `entries`
            // proxy enumerates entries added later (Object.entries/values consult descriptors)
            getOwnPropertyDescriptor: (target, prop) => {
                if (typeof prop !== "string") return Reflect.getOwnPropertyDescriptor(target, prop);
                if (!this._lastdata || !Object.prototype.hasOwnProperty.call(this._lastdata, prop)) return undefined;
                return { value: this.get(prop), enumerable: true, configurable: true, writable: false };
            },
        });
    }
}

/** Assigns `record` onto a model instance, skipping getter-only (computed) properties. */
function assignFields(model: any, record: any) {
    for (const [k, v] of Object.entries(record)) {
        let descriptor: PropertyDescriptor | undefined;
        let proto: any = model;
        while (proto) {
            descriptor = Object.getOwnPropertyDescriptor(proto, k);
            if (descriptor) break;
            proto = Object.getPrototypeOf(proto);
        }
        if (descriptor && descriptor.get && !descriptor.set) continue;
        model[k] = v;
    }
}

/**
 * Applies a raw HA record onto a model (via its `[UpdateFromHAState]` mapping when present).
 * Keys present in `previous` but missing from `record` are cleared.
 */
function applyRecord(model: any, record: any, previous?: any) {
    const full = { ...record };
    for (const k of Object.keys(previous || {})) {
        if (!(k in full)) full[k] = undefined;
    }

    if (model[UpdateFromHAState]) {
        model[UpdateFromHAState](full);
    } else {
        assignFields(model, full);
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
    indexSource(): IndexSource<T> {
        // Models here are eager and kept up to date; the observable object itself is the key collection
        return {
            keys: this._registry,
            resolve: (id) => this._registry[id],
            release: () => {},
        };
    }

    get(id: string) {
        return this.entries[id];
    }

    private connection: Connection;

    async connect(ha: Connection) {
        this.connection = ha;

        const sync = () => backgroundSync(ha, `${this.registry_key} sync`, () => this.fullSync());

        ha.addEventListener("ready", sync);
        backgroundSync(ha, `${this.registry_key} subscription`, () => ha.subscribeEvents(
            (x) => backgroundSync(ha, `${this.registry_key} update`, () => this.handleUpddateEvent(x as any)),
            this.options.event,
        ));

        if (ha.connected) {
            await sync();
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
                        this._registry[k] = this.makeEntry(k);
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
            // HA sends `new_state: null` when the entity is removed
            if (!new_state) {
                this.deleteEntry(entity_id);
            } else if (this.checkIgnored(entity_id, evt)) {
                this.updateEntry(entity_id, new_state);
            }
        } else {
            const id = this.getId(evt.data);

            if (evt.data.action == 'remove') {
                this.deleteEntry(id);
            } else if (this.options.event_type == 'refresh') {
                await this.throttled_full_sync();
            } else {
                const record = await this.fetchRecord(id);
                runInAction(() => {
                    // Renamed: the record now lives under its new id only
                    const old_id = evt.data[`old_${this.registry_key}_id`];
                    if (old_id && old_id !== id) this.deleteEntry(old_id);

                    if (!record) {
                        this.deleteEntry(id);
                    } else if (this.checkIgnored(id, record)) {
                        this.updateEntry(id, record);
                    }
                });
            }
        }
    }

    /** The current record from HA; `undefined` if it doesn't exist (anymore) */
    private async fetchRecord(id: string): Promise<any> {
        try {
            return await this.connection.sendMessagePromise({
                type: this.options.get_method,
                [this.options.id_key || `${this.registry_key}_id`]: id,
            });
        } catch (err: any) {
            if (err?.code === ERR_NOT_FOUND) return undefined;
            throw err;
        }
    }

    @action
    private updateEntry(id: string, record: any) {
        let entry = this._registry[id];

        if (!entry) {
            this._registry[id] = entry = this.options.factory ? this.makeEntry(id) : observable({}, {}, { deep: false }) as any;
        }

        if (this.options.factory) {
            // Model instance: never deep-sync (would delete model internals like `store`)
            applyRecord(entry, record);
        } else {
            sync_to_observable(entry, record, {});
        }
    }

    /** Id of each entry object made by `factory` */
    private entryIds = new WeakMap<object, string>();

    private makeEntry(id: string): T {
        const entry = this.options.factory();
        this.entryIds.set(entry as object, id);
        return entry;
    }

    idOf(entry: unknown): string | undefined {
        return typeof entry == "object" && entry ? this.entryIds.get(entry) : undefined;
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
