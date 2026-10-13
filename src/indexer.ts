import { comparer, isObservableMap, isObservableSet, observe, reaction } from "mobx";

import type { IndexSource } from "./registry";

export type Index<T> = Map<any, Set<T>>;
export type IndexSpec<T> = Record<string, (thing: T) => any>;

function parrEach<T>(arr: T | T[], fn: (item: T) => void) {
    if (Array.isArray(arr)) {
        for (const item of arr) fn(item);
    } else {
        fn(arr);
    }
}

interface IndexedValue<T> {
    item: T | undefined;
    value: any;
}

interface TrackedItem<T> {
    disposers: (() => void)[];
    /** Last value written per index, so removal never needs to re-resolve the item */
    last: Map<string, IndexedValue<T>>;
}

export class ObservingIndexer<T> {
    /**
     * Ids are followed via `observe(source.keys)`, so each add/remove costs O(1) regardless of collection size.
     * Items are read through `source.resolve(id)` inside per-item reactions; that observation is what keeps
     * lazily-materialised registry models alive and updated for as long as they are indexed.
     */
    constructor(private _index_defs: IndexSpec<T>, private _source: IndexSource<T>) {
        for (let indexName of Object.keys(this._index_defs)) {
            this._indices[indexName] = new Map();
        }

        const keys: any = _source.keys;

        // Start listening for future add/remove before bootstrapping
        this._disposeObserver = observe(keys, (change: any) => {
            // Objects/maps report the key as `name`; sets report the id as the value itself
            const id: string = isObservableSet(keys) ? (change.newValue ?? change.oldValue) : change.name;
            switch (change.type) {
                case "add":
                    this.trackEntity(id);
                    break;
                case "remove": // observable object
                case "delete": // observable map / set
                    this.untrackEntity(id);
                    break;
                // "update" (object/map value replaced): the item reactions re-resolve it themselves
            }
        });

        // Bootstrap existing entities
        const existing: Iterable<string> = isObservableSet(keys) ? keys.values()
            : isObservableMap(keys) ? keys.keys()
            : Object.keys(keys);
        for (const id of existing) {
            this.trackEntity(id);
        }
    }

    private _disposeObserver: () => void;
    private _items = new Map<string, TrackedItem<T>>();

    private _indices: Record<string, Index<T>> = {};

    getIndex(indexName: string): Index<T> {
        return this._indices[indexName];
    }

    getItems(indexName: string, key: any): ReadonlySet<T> {
        const index = this._indices[indexName];
        if (!index) {
            throw new Error(`Index ${indexName} does not exist`);
        }
        return index.get(key) ?? EMPTY_SET;
    }

    private trackEntity(itemId: string) {
        if (this._items.has(itemId)) return;
        const tracked: TrackedItem<T> = { disposers: [], last: new Map() };
        this._items.set(itemId, tracked);

        for (let [indexName, indexFn] of Object.entries(this._index_defs)) {
            const index = this._indices[indexName];

            tracked.disposers.push(reaction(
                (): IndexedValue<T> => {
                    const item = this._source.resolve(itemId);
                    return { item, value: item ? indexFn(item) : undefined };
                },
                (next) => {
                    const prev = tracked.last.get(indexName);
                    if (prev?.item) parrEach(prev.value, (v) => removeFromIndex(index, v, prev.item));
                    if (next.item) parrEach(next.value, (v) => addToIndex(index, v, next.item));
                    tracked.last.set(indexName, next);
                },
                {
                    fireImmediately: true,
                    equals: (a, b) => a.item === b.item && comparer.structural(a.value, b.value),
                },
            ));
        }
    }

    private untrackEntity(itemId: string) {
        const tracked = this._items.get(itemId);
        if (!tracked) return;
        this._items.delete(itemId);

        // Dispose reactions first to prevent them from firing during cleanup
        for (const d of tracked.disposers) d();

        for (const [indexName, last] of tracked.last) {
            if (!last.item) continue;
            const index = this._indices[indexName];
            parrEach(last.value, (v) => removeFromIndex(index, v, last.item));
        }
    }

    dispose() {
        this._disposeObserver();
        for (const tracked of this._items.values()) {
            for (const d of tracked.disposers) d();
        }
        this._items.clear();
        for (let index of Object.values(this._indices)) {
            index.clear();
        }
        this._source.release();
    }
}

const EMPTY_SET: ReadonlySet<any> = new Set();

function addToIndex<T, K>(index: Map<K, Set<T>>, key: K, value: T) {
    let set = index.get(key);
    if (!set) {
        set = new Set();
        index.set(key, set);
    }
    set.add(value);
}

function removeFromIndex<T, K>(index: Map<K, Set<T>>, key: K, value: T) {
    const set = index.get(key);
    if (set) {
        set.delete(value);
        if (set.size === 0) {
            index.delete(key);
        }
    }
}
