/**
 * Storage layer for the ISO 23247 Digital Thread Ledger (ADR-0012).
 *
 * Uses dedicated collections (`digital_thread_links` and `digital_thread_events`)
 * inside a separate database (`openegiz_ledger`) on the existing MongoDB container,
 * avoiding any new infrastructure container and never touching Eclipse Ditto's
 * internal `ditto` database.
 */
import { Collection, Db, MongoClient } from 'mongodb';

export const DIGITAL_THREAD_STAGES = [
    'design',
    'engineering',
    'operations',
    'validation',
    'maintenance',
] as const;

export type DigitalThreadStage = (typeof DIGITAL_THREAD_STAGES)[number];
export type LineageDirection = 'upstream' | 'downstream' | 'both';

export interface DigitalThreadLink {
    id: string;
    threadId: string;
    sourceTwinId: string;
    targetTwinId: string;
    sourceStage: DigitalThreadStage;
    targetStage: DigitalThreadStage;
    relationType: string;
    sourceStoreRef?: string;
    targetStoreRef?: string;
    metadata?: Record<string, any>;
    createdAt: string;
    actor: string;
}

export interface DigitalThreadEvent {
    id: string;
    eventType: string;
    threadId?: string;
    linkId?: string;
    actor: string;
    createdAt: string;
    details: Record<string, any>;
}

export interface DigitalThreadLinkFilter {
    threadId?: string;
    twinId?: string;
    stage?: DigitalThreadStage;
    relationType?: string;
    limit: number;
}

export interface DigitalThreadEventFilter {
    threadId?: string;
    eventType?: string;
    limit: number;
}

export interface DigitalThreadStore {
    createLink(link: DigitalThreadLink): Promise<DigitalThreadLink>;
    listLinks(filter: DigitalThreadLinkFilter): Promise<DigitalThreadLink[]>;
    findLinksByTwin(twinId: string, direction: LineageDirection): Promise<DigitalThreadLink[]>;
    appendEvent(event: DigitalThreadEvent): Promise<DigitalThreadEvent>;
    listEvents(filter: DigitalThreadEventFilter): Promise<DigitalThreadEvent[]>;
    close?(): Promise<void>;
}

const DEFAULT_MONGO_URI = 'mongodb://mongodb:27017/openegiz_ledger';
const LINKS_COLLECTION = 'digital_thread_links';
const EVENTS_COLLECTION = 'digital_thread_events';

/**
 * In-memory append-only store for stack-independent unit tests.
 */
export class InMemoryDigitalThreadStore implements DigitalThreadStore {
    private links: DigitalThreadLink[] = [];
    private events: DigitalThreadEvent[] = [];

    async createLink(link: DigitalThreadLink): Promise<DigitalThreadLink> {
        const copy: DigitalThreadLink = {
            ...link,
            ...(link.metadata ? { metadata: { ...link.metadata } } : {}),
        };
        this.links.push(copy);
        return copy;
    }

    async listLinks(filter: DigitalThreadLinkFilter): Promise<DigitalThreadLink[]> {
        let result = [...this.links].reverse();
        if (filter.threadId) {
            result = result.filter((l) => l.threadId === filter.threadId);
        }
        if (filter.twinId) {
            result = result.filter((l) => l.sourceTwinId === filter.twinId || l.targetTwinId === filter.twinId);
        }
        if (filter.stage) {
            result = result.filter((l) => l.sourceStage === filter.stage || l.targetStage === filter.stage);
        }
        if (filter.relationType) {
            result = result.filter((l) => l.relationType === filter.relationType);
        }
        return result.slice(0, filter.limit);
    }

    async findLinksByTwin(twinId: string, direction: LineageDirection): Promise<DigitalThreadLink[]> {
        return this.links.filter((l) => {
            if (direction === 'downstream') {
                return l.sourceTwinId === twinId;
            }
            if (direction === 'upstream') {
                return l.targetTwinId === twinId;
            }
            return l.sourceTwinId === twinId || l.targetTwinId === twinId;
        });
    }

    async appendEvent(event: DigitalThreadEvent): Promise<DigitalThreadEvent> {
        const copy: DigitalThreadEvent = {
            ...event,
            details: { ...event.details },
        };
        this.events.push(copy);
        return copy;
    }

    async listEvents(filter: DigitalThreadEventFilter): Promise<DigitalThreadEvent[]> {
        let result = [...this.events].reverse();
        if (filter.threadId) {
            result = result.filter((e) => e.threadId === filter.threadId);
        }
        if (filter.eventType) {
            result = result.filter((e) => e.eventType === filter.eventType);
        }
        return result.slice(0, filter.limit);
    }

    clear(): void {
        this.links = [];
        this.events = [];
    }
}

/**
 * MongoDB-backed Digital Thread Ledger with lazy connection and idempotent indexes.
 */
export class MongoDigitalThreadStore implements DigitalThreadStore {
    private client: MongoClient | undefined;
    private initPromise: Promise<Db> | undefined;

    constructor(private readonly uri: string) {}

    private async getDb(): Promise<Db> {
        if (!this.initPromise) {
            this.initPromise = (async () => {
                const client = new MongoClient(this.uri, {
                    serverSelectionTimeoutMS: 5000,
                });
                await client.connect();
                this.client = client;
                const db = client.db();
                await this.ensureIndexes(db);
                return db;
            })();
            this.initPromise.catch(() => {
                this.initPromise = undefined;
            });
        }
        return this.initPromise;
    }

    private async ensureIndexes(db: Db): Promise<void> {
        const links = db.collection(LINKS_COLLECTION);
        await Promise.all([
            links.createIndex({ id: 1 }, { unique: true }),
            links.createIndex({ threadId: 1, createdAt: -1 }),
            links.createIndex({ sourceTwinId: 1, createdAt: -1 }),
            links.createIndex({ targetTwinId: 1, createdAt: -1 }),
            links.createIndex({ sourceStage: 1, targetStage: 1 }),
            links.createIndex({ relationType: 1 }),
        ]);

        const events = db.collection(EVENTS_COLLECTION);
        await Promise.all([
            events.createIndex({ id: 1 }, { unique: true }),
            events.createIndex({ threadId: 1, createdAt: -1 }),
            events.createIndex({ eventType: 1, createdAt: -1 }),
            events.createIndex({ createdAt: -1 }),
        ]);
    }

    private async linksCollection(): Promise<Collection<DigitalThreadLink>> {
        const db = await this.getDb();
        return db.collection<DigitalThreadLink>(LINKS_COLLECTION);
    }

    private async eventsCollection(): Promise<Collection<DigitalThreadEvent>> {
        const db = await this.getDb();
        return db.collection<DigitalThreadEvent>(EVENTS_COLLECTION);
    }

    async createLink(link: DigitalThreadLink): Promise<DigitalThreadLink> {
        const col = await this.linksCollection();
        await col.insertOne({ ...link });
        return link;
    }

    async listLinks(filter: DigitalThreadLinkFilter): Promise<DigitalThreadLink[]> {
        const col = await this.linksCollection();
        const query: Record<string, any> = {};
        const andClauses: Record<string, any>[] = [];

        if (filter.threadId) {
            andClauses.push({ threadId: filter.threadId });
        }
        if (filter.twinId) {
            andClauses.push({
                $or: [{ sourceTwinId: filter.twinId }, { targetTwinId: filter.twinId }],
            });
        }
        if (filter.stage) {
            andClauses.push({
                $or: [{ sourceStage: filter.stage }, { targetStage: filter.stage }],
            });
        }
        if (filter.relationType) {
            andClauses.push({ relationType: filter.relationType });
        }
        if (andClauses.length === 1) {
            Object.assign(query, andClauses[0]);
        } else if (andClauses.length > 1) {
            query.$and = andClauses;
        }

        return col
            .find(query, { projection: { _id: 0 } })
            .sort({ createdAt: -1 })
            .limit(filter.limit)
            .toArray();
    }

    async findLinksByTwin(twinId: string, direction: LineageDirection): Promise<DigitalThreadLink[]> {
        const col = await this.linksCollection();
        let query: Record<string, any>;
        if (direction === 'downstream') {
            query = { sourceTwinId: twinId };
        } else if (direction === 'upstream') {
            query = { targetTwinId: twinId };
        } else {
            query = { $or: [{ sourceTwinId: twinId }, { targetTwinId: twinId }] };
        }
        return col.find(query, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray();
    }

    async appendEvent(event: DigitalThreadEvent): Promise<DigitalThreadEvent> {
        const col = await this.eventsCollection();
        await col.insertOne({ ...event });
        return event;
    }

    async listEvents(filter: DigitalThreadEventFilter): Promise<DigitalThreadEvent[]> {
        const col = await this.eventsCollection();
        const query: Record<string, any> = {};
        if (filter.threadId) {
            query.threadId = filter.threadId;
        }
        if (filter.eventType) {
            query.eventType = filter.eventType;
        }
        return col
            .find(query, { projection: { _id: 0 } })
            .sort({ createdAt: -1 })
            .limit(filter.limit)
            .toArray();
    }

    async close(): Promise<void> {
        if (this.client) {
            await this.client.close();
            this.client = undefined;
            this.initPromise = undefined;
        }
    }
}

let activeStore: DigitalThreadStore | undefined;

export const getDigitalThreadStore = (): DigitalThreadStore => {
    if (!activeStore) {
        if ((process.env.DIGITAL_THREAD_STORE ?? '').trim().toLowerCase() === 'memory') {
            activeStore = new InMemoryDigitalThreadStore();
        } else {
            const uri = (process.env.MONGO_URI_DIGITAL_THREAD ?? DEFAULT_MONGO_URI).trim() || DEFAULT_MONGO_URI;
            activeStore = new MongoDigitalThreadStore(uri);
        }
    }
    return activeStore;
};

export const setDigitalThreadStore = (store: DigitalThreadStore): void => {
    activeStore = store;
};

export const resetDigitalThreadStore = (): void => {
    activeStore = undefined;
};
