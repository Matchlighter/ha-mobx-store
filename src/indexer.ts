import { isObservableMap, observe, reaction, type ObservableMap } from "mobx";

export type Index<T> = Map<any, Set<T>>;
export type IndexSpec<T> = Record<string, (thing: T) => any>;

function parrEach<T>(arr: T | T[], fn: (item: T) => void) {
    if (Array.isArray(arr)) {
        for (const item of arr) fn(item);
    } else {
        fn(arr);
    }
}

export class ObservingIndexer<T> {
    /**
     * `coll` must be a MobX-observable object or map (e.g. a registry's `observableEntries`).
     * Adds/removes are applied via `observe()`, so each change costs O(1) regardless of collection size.
     */
    constructor(private _index_defs: IndexSpec<T>, coll: Record<string, T> | ObservableMap<string, T>) {
        for (let indexName of Object.keys(this._index_defs)) {
            this._indices[indexName] = new Map();
        }

        // Start listening for future add/remove before bootstrapping
        this._disposeObserver = observe(coll as any, (change: any) => {
            switch (change.type) {
                case "add":
                    this.trackEntity(change.name as string, change.newValue as T);
                    break;
                case "update":
                    this.untrackEntity(change.name as string, change.oldValue as T);
                    this.trackEntity(change.name as string, change.newValue as T);
                    break;
                case "remove": // observable object
                case "delete": // observable map
                    this.untrackEntity(change.name as string, change.oldValue as T);
                    break;
            }
        });

        // Bootstrap existing entities
        const existing = isObservableMap(coll) ? coll.entries() : Object.entries(coll);
        for (const [id, item] of existing) {
            this.trackEntity(id, item);
        }
    }

    private _disposeObserver: () => void;
    private _itemDisposers = new Map<string, (() => void)[]>();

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

    private trackEntity(itemId: string, item: T) {
        if (!item) return;
        const disposers: (() => void)[] = [];

        for (let [indexName, indexFn] of Object.entries(this._index_defs)) {
            const index = this._indices[indexName];

            disposers.push(reaction(
                () => indexFn(item),
                (newValue, oldValue) => {
                    parrEach(oldValue, (v) => removeFromIndex(index, v, item));
                    parrEach(newValue, (v) => addToIndex(index, v, item));
                },
                { fireImmediately: true },
            ));
        }

        this._itemDisposers.set(itemId, disposers);
    }

    private untrackEntity(itemId: string, item: T) {
        if (!item) return;
        // Dispose reactions first to prevent them from firing during cleanup
        const disposers = this._itemDisposers.get(itemId);
        if (disposers) {
            for (const d of disposers) d();
            this._itemDisposers.delete(itemId);
        }

        for (let [indexName, indexFn] of Object.entries(this._index_defs)) {
            const index = this._indices[indexName];
            const value = indexFn(item);
            parrEach(value, (v) => removeFromIndex(index, v, item));
        }
    }

    dispose() {
        this._disposeObserver();
        for (const disposers of this._itemDisposers.values()) {
            for (const d of disposers) d();
        }
        this._itemDisposers.clear();
        for (let index of Object.values(this._indices)) {
            index.clear();
        }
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
