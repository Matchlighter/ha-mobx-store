import { Connection, getCollection } from "home-assistant-js-websocket";

export interface LabelRegistryEntry {
    label_id: string;
    name: string;
    icon: string | null;
    color: string | null;
    description: string | null;
    created_at: number;
    modified_at: number;
}

// Same collection key as the HA frontend's subscribeLabelRegistry, so the subscription is shared with it when both run.
const COLLECTION_KEY = "_labelRegistry";

const fetchLabelRegistry = (conn: Connection) =>
    conn.sendMessagePromise<LabelRegistryEntry[]>({ type: "config/label_registry/list" }).catch((err) => {
        // getCollection swallows errors while disconnected (it refetches on "ready"); otherwise keep the last known labels
        if (!conn.connected) throw err;
        console.warn("ha-mobx-store: failed to load label registry", err);
        return (conn as any)[COLLECTION_KEY]?.state ?? [];
    });

/**
 * Subscribes to the label registry (mirrors HA frontend `subscribeLabelRegistry`):
 * fetches `config/label_registry/list`, refetches on `label_registry_updated` and on reconnect.
 * Returns an unsubscribe function.
 */
export function subscribeLabelRegistry(conn: Connection, onChange: (labels: LabelRegistryEntry[]) => void): () => void {
    return getCollection<LabelRegistryEntry[]>(
        conn,
        COLLECTION_KEY,
        fetchLabelRegistry,
        (conn, store) => conn.subscribeEvents(
            () => fetchLabelRegistry(conn).then((labels) => store.setState(labels, true)),
            "label_registry_updated",
        ),
        { unsubGrace: false },
    ).subscribe(onChange);
}
