/**
 * Twin Sync Health computation on top of Eclipse Ditto reads (ADR-0012).
 *
 * Uses `executeGET` so Per-User OIDC Bearer token forwarding (ADR-0010) and
 * Ditto Policy enforcement apply identically to all other Twin routes.
 */
import { Request, Response } from 'express';
import { executeGET } from '../auxiliary/api_calls/requests_for_ditto';
import { statusIsCorrect } from '../auxiliary/api_calls/responses';
import { attIsType } from '../auxiliary/attributes/consts';
import { DittoThing } from '../auxiliary/types';

export type TwinSyncStatus = 'healthy' | 'stale' | 'unknown';

export interface FeatureResidual {
    feature: string;
    actual: number;
    predicted: number;
    residual: number;
    unit?: string;
}

export interface TwinHealthRecord {
    thingId: string;
    lastModified: string | null;
    syncLagMs: number | null;
    staleAfterSec: number;
    status: TwinSyncStatus;
    residuals?: FeatureResidual[];
}

const DEFAULT_STALE_AFTER_SEC = 15;
const MAX_SEARCH_PAGES = 20;

const isFiniteNumber = (val: unknown): val is number =>
    typeof val === 'number' && Number.isFinite(val);

const parseStaleAfterSec = (raw: unknown): { value?: number; error?: string } => {
    if (raw === undefined || raw === null || raw === '') {
        return { value: DEFAULT_STALE_AFTER_SEC };
    }
    const parsed = Number(String(raw).trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return { error: "Query parameter 'staleAfterSec' must be a positive number" };
    }
    return { value: parsed };
};

export const computeResiduals = (features: DittoThing['features']): FeatureResidual[] => {
    if (!features || typeof features !== 'object') {
        return [];
    }
    const residuals: FeatureResidual[] = [];
    for (const [featureId, featureObj] of Object.entries(features)) {
        const props = featureObj?.properties;
        if (!props || typeof props !== 'object' || Array.isArray(props)) {
            continue;
        }
        if (isFiniteNumber(props.value) && isFiniteNumber(props.predicted)) {
            const residual = Number((props.value - props.predicted).toFixed(6));
            residuals.push({
                feature: featureId,
                actual: props.value,
                predicted: props.predicted,
                residual,
                ...(typeof props.unit === 'string' && props.unit.length > 0 ? { unit: props.unit } : {}),
            });
        }
    }
    residuals.sort((a, b) => a.feature.localeCompare(b.feature));
    return residuals;
};

export const evaluateTwinHealth = (
    thing: DittoThing,
    staleAfterSec: number,
    nowMs: number = Date.now(),
    fallbackThingId?: string
): TwinHealthRecord => {
    const thingId = thing.thingId ?? fallbackThingId ?? '';
    let lastModified: string | null = null;
    let syncLagMs: number | null = null;
    let status: TwinSyncStatus = 'unknown';

    if (typeof thing._modified === 'string' && thing._modified.trim().length > 0) {
        const parsedMs = Date.parse(thing._modified);
        if (!Number.isNaN(parsedMs)) {
            lastModified = new Date(parsedMs).toISOString();
            syncLagMs = Math.max(0, nowMs - parsedMs);
            status = syncLagMs <= staleAfterSec * 1000 ? 'healthy' : 'stale';
        }
    }

    const residuals = computeResiduals(thing.features);
    return {
        thingId,
        lastModified,
        syncLagMs,
        staleAfterSec,
        status,
        ...(residuals.length > 0 ? { residuals } : {}),
    };
};

export const twinHealthController = {
    /**
     * GET /api/twins/health
     * Optional query params: ?thingId=...&namespace=...&staleAfterSec=15
     */
    getTwinsHealth: async (req: Request, res: Response): Promise<void> => {
        const parsedStale = parseStaleAfterSec(req.query.staleAfterSec);
        if (parsedStale.error) {
            res.status(400).json({ error: parsedStale.error });
            return;
        }
        const staleAfterSec = parsedStale.value!;
        const thingId = typeof req.query.thingId === 'string' && req.query.thingId.trim() ? req.query.thingId.trim() : undefined;
        const namespace = typeof req.query.namespace === 'string' && req.query.namespace.trim() ? req.query.namespace.trim() : undefined;

        const nowMs = Date.now();
        const items: TwinHealthRecord[] = [];

        if (thingId) {
            const response = await executeGET(
                '/things/' + encodeURIComponent(thingId) + '?fields=thingId,_modified,features'
            );
            if (statusIsCorrect(response.status)) {
                items.push(evaluateTwinHealth(response.message as DittoThing, staleAfterSec, nowMs, thingId));
            } else if (response.status !== 404) {
                res.status(response.status || 500).json(response.message);
                return;
            }
        } else {
            let cursor: string | undefined;
            for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
                const option = cursor
                    ? `size(200),cursor(${encodeURIComponent(cursor)})`
                    : 'size(200)';
                const nsParam = namespace ? `&namespaces=${encodeURIComponent(namespace)}` : '';
                const path =
                    `/search/things?filter=not(eq(attributes/${attIsType},true))` +
                    `${nsParam}&fields=thingId,_modified,features&option=${option}`;
                const response = await executeGET(path);
                if (!statusIsCorrect(response.status)) {
                    res.status(response.status || 500).json(response.message);
                    return;
                }

                const payload = response.message;
                const batch: DittoThing[] = Array.isArray(payload)
                    ? payload
                    : Array.isArray(payload?.items)
                        ? payload.items
                        : [];

                for (const thing of batch) {
                    if (thing && typeof thing.thingId === 'string') {
                        items.push(evaluateTwinHealth(thing, staleAfterSec, nowMs));
                    }
                }

                if (payload && typeof payload === 'object' && typeof payload.cursor === 'string' && payload.cursor.length > 0) {
                    cursor = payload.cursor;
                } else {
                    break;
                }
            }
        }

        const summary = {
            total: items.length,
            healthy: items.filter((i) => i.status === 'healthy').length,
            stale: items.filter((i) => i.status === 'stale').length,
            unknown: items.filter((i) => i.status === 'unknown').length,
        };

        res.status(200).json({
            staleAfterSec,
            evaluatedAt: new Date(nowMs).toISOString(),
            summary,
            items,
        });
    },

    /**
     * GET /api/twins/:thingId/health
     * Optional query param: ?staleAfterSec=15
     */
    getTwinHealthById: async (req: Request, res: Response): Promise<void> => {
        const thingId = (req.params.thingId ?? '').trim();
        const parsedStale = parseStaleAfterSec(req.query.staleAfterSec);
        if (parsedStale.error) {
            res.status(400).json({ error: parsedStale.error });
            return;
        }
        const staleAfterSec = parsedStale.value!;

        const response = await executeGET(
            '/things/' + encodeURIComponent(thingId) + '?fields=thingId,_modified,features'
        );
        if (!statusIsCorrect(response.status)) {
            res.status(response.status || 500).json(response.message);
            return;
        }

        const record = evaluateTwinHealth(response.message as DittoThing, staleAfterSec, Date.now(), thingId);
        res.status(200).json(record);
    },
};
