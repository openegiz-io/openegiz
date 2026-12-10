/**
 * HTTP controller for the ISO 23247 Digital Thread Ledger (ADR-0012).
 */
import crypto from 'crypto';
import { Request, Response } from 'express';
import { executeGET } from '../auxiliary/api_calls/requests_for_ditto';
import { statusIsCorrect } from '../auxiliary/api_calls/responses';
import {
    DIGITAL_THREAD_STAGES,
    DigitalThreadEvent,
    DigitalThreadLink,
    DigitalThreadStage,
    getDigitalThreadStore,
    LineageDirection,
} from '../auxiliary/digitalThreadStore';
import { getOidcRequestContext } from '../middleware/oidc';

const STAGE_SET = new Set<string>(DIGITAL_THREAD_STAGES);
const VALID_DIRECTIONS = new Set<LineageDirection>(['upstream', 'downstream', 'both']);
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const DEFAULT_MAX_DEPTH = 6;
const MAX_DEPTH_CAP = 20;
const MAX_VALIDATE_LINKS = 2000;

interface ValidationIssue {
    field: string;
    message: string;
}

const isPlainObject = (value: unknown): value is Record<string, any> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0;

const resolveActor = (bodyActor?: unknown): string => {
    const oidc = getOidcRequestContext();
    if (oidc) {
        if (typeof oidc.claims.preferred_username === 'string' && oidc.claims.preferred_username.trim()) {
            return oidc.claims.preferred_username.trim();
        }
        if (typeof oidc.claims.sub === 'string' && oidc.claims.sub.trim()) {
            return oidc.claims.sub.trim();
        }
    }
    if (isNonEmptyString(bodyActor)) {
        return bodyActor.trim();
    }
    return 'service';
};

const parsePositiveInt = (
    raw: unknown,
    defaultVal: number,
    minVal: number,
    maxVal: number,
    paramName: string
): { value?: number; error?: string } => {
    if (raw === undefined || raw === null || raw === '') {
        return { value: defaultVal };
    }
    const str = String(raw).trim();
    if (!/^\d+$/.test(str)) {
        return { error: `Query parameter '${paramName}' must be a positive integer` };
    }
    const parsed = Number(str);
    if (parsed < minVal) {
        return { error: `Query parameter '${paramName}' must be >= ${minVal}` };
    }
    return { value: Math.min(parsed, maxVal) };
};

export const digitalThreadController = {
    /**
     * POST /api/digital-thread/links
     */
    createLink: async (req: Request, res: Response): Promise<void> => {
        const body = req.body;
        if (!isPlainObject(body)) {
            res.status(400).json({ error: 'Request body must be a JSON object' });
            return;
        }

        const issues: ValidationIssue[] = [];
        if (!isNonEmptyString(body.threadId)) {
            issues.push({ field: 'threadId', message: 'must be a non-empty string' });
        }
        if (!isNonEmptyString(body.sourceTwinId)) {
            issues.push({ field: 'sourceTwinId', message: 'must be a non-empty string' });
        }
        if (!isNonEmptyString(body.targetTwinId)) {
            issues.push({ field: 'targetTwinId', message: 'must be a non-empty string' });
        }
        if (!isNonEmptyString(body.sourceStage) || !STAGE_SET.has(body.sourceStage)) {
            issues.push({
                field: 'sourceStage',
                message: `must be one of: ${DIGITAL_THREAD_STAGES.join(', ')}`,
            });
        }
        if (!isNonEmptyString(body.targetStage) || !STAGE_SET.has(body.targetStage)) {
            issues.push({
                field: 'targetStage',
                message: `must be one of: ${DIGITAL_THREAD_STAGES.join(', ')}`,
            });
        }
        if (!isNonEmptyString(body.relationType)) {
            issues.push({ field: 'relationType', message: 'must be a non-empty string' });
        }
        if (body.sourceStoreRef !== undefined && !isNonEmptyString(body.sourceStoreRef)) {
            issues.push({ field: 'sourceStoreRef', message: 'must be a non-empty string when provided' });
        }
        if (body.targetStoreRef !== undefined && !isNonEmptyString(body.targetStoreRef)) {
            issues.push({ field: 'targetStoreRef', message: 'must be a non-empty string when provided' });
        }
        if (body.metadata !== undefined && !isPlainObject(body.metadata)) {
            issues.push({ field: 'metadata', message: 'must be a plain object when provided' });
        }

        if (issues.length > 0) {
            res.status(400).json({ error: 'Invalid Digital Thread link payload', details: issues });
            return;
        }

        const now = new Date().toISOString();
        const actor = resolveActor(body.actor);
        const link: DigitalThreadLink = {
            id: crypto.randomUUID(),
            threadId: body.threadId.trim(),
            sourceTwinId: body.sourceTwinId.trim(),
            targetTwinId: body.targetTwinId.trim(),
            sourceStage: body.sourceStage as DigitalThreadStage,
            targetStage: body.targetStage as DigitalThreadStage,
            relationType: body.relationType.trim(),
            ...(body.sourceStoreRef !== undefined ? { sourceStoreRef: body.sourceStoreRef.trim() } : {}),
            ...(body.targetStoreRef !== undefined ? { targetStoreRef: body.targetStoreRef.trim() } : {}),
            ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
            createdAt: now,
            actor,
        };

        const store = getDigitalThreadStore();
        const saved = await store.createLink(link);

        const event: DigitalThreadEvent = {
            id: crypto.randomUUID(),
            eventType: 'link_created',
            threadId: saved.threadId,
            linkId: saved.id,
            actor,
            createdAt: now,
            details: {
                sourceTwinId: saved.sourceTwinId,
                targetTwinId: saved.targetTwinId,
                sourceStage: saved.sourceStage,
                targetStage: saved.targetStage,
                relationType: saved.relationType,
            },
        };
        await store.appendEvent(event);

        res.status(201).json(saved);
    },

    /**
     * GET /api/digital-thread/links
     */
    listLinks: async (req: Request, res: Response): Promise<void> => {
        const threadId = typeof req.query.threadId === 'string' && req.query.threadId.trim() ? req.query.threadId.trim() : undefined;
        const twinId = typeof req.query.twinId === 'string' && req.query.twinId.trim() ? req.query.twinId.trim() : undefined;
        const relationType =
            typeof req.query.relationType === 'string' && req.query.relationType.trim()
                ? req.query.relationType.trim()
                : undefined;

        let stage: DigitalThreadStage | undefined;
        if (typeof req.query.stage === 'string' && req.query.stage.trim()) {
            const rawStage = req.query.stage.trim();
            if (!STAGE_SET.has(rawStage)) {
                res.status(400).json({
                    error: `Invalid stage '${rawStage}'; must be one of: ${DIGITAL_THREAD_STAGES.join(', ')}`,
                });
                return;
            }
            stage = rawStage as DigitalThreadStage;
        }

        const parsedLimit = parsePositiveInt(req.query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
        if (parsedLimit.error) {
            res.status(400).json({ error: parsedLimit.error });
            return;
        }

        const store = getDigitalThreadStore();
        const items = await store.listLinks({
            threadId,
            twinId,
            stage,
            relationType,
            limit: parsedLimit.value!,
        });

        res.status(200).json({
            items,
            count: items.length,
            limit: parsedLimit.value!,
        });
    },

    /**
     * GET /api/digital-thread/lineage/:twinId
     */
    getLineage: async (req: Request, res: Response): Promise<void> => {
        const rootTwinId = (req.params.twinId ?? '').trim();
        if (!rootTwinId) {
            res.status(400).json({ error: 'twinId path parameter is required' });
            return;
        }

        const rawDirection = typeof req.query.direction === 'string' && req.query.direction.trim()
            ? req.query.direction.trim().toLowerCase()
            : 'both';
        if (!VALID_DIRECTIONS.has(rawDirection as LineageDirection)) {
            res.status(400).json({
                error: `Invalid direction '${rawDirection}'; expected upstream, downstream, or both`,
            });
            return;
        }
        const direction = rawDirection as LineageDirection;

        const parsedDepth = parsePositiveInt(req.query.maxDepth, DEFAULT_MAX_DEPTH, 1, MAX_DEPTH_CAP, 'maxDepth');
        if (parsedDepth.error) {
            res.status(400).json({ error: parsedDepth.error });
            return;
        }
        const maxDepth = parsedDepth.value!;

        const store = getDigitalThreadStore();
        const nodeMap = new Map<string, { twinId: string; depth: number; stages: Set<DigitalThreadStage> }>();
        nodeMap.set(rootTwinId, { twinId: rootTwinId, depth: 0, stages: new Set() });

        const seenEdgeIds = new Set<string>();
        const edges: DigitalThreadLink[] = [];
        const queue: Array<{ twinId: string; depth: number }> = [{ twinId: rootTwinId, depth: 0 }];
        let truncated = false;

        while (queue.length > 0) {
            const current = queue.shift()!;
            const adjacent = await store.findLinksByTwin(current.twinId, direction);

            for (const link of adjacent) {
                const isOutgoing = link.sourceTwinId === current.twinId;
                const isIncoming = link.targetTwinId === current.twinId;
                const neighborIds: string[] = [];

                if ((direction === 'downstream' || direction === 'both') && isOutgoing) {
                    neighborIds.push(link.targetTwinId);
                }
                if ((direction === 'upstream' || direction === 'both') && isIncoming) {
                    neighborIds.push(link.sourceTwinId);
                }

                if (neighborIds.length === 0) {
                    continue;
                }

                if (current.depth >= maxDepth) {
                    if (!seenEdgeIds.has(link.id)) {
                        truncated = true;
                    }
                    continue;
                }

                if (!seenEdgeIds.has(link.id)) {
                    seenEdgeIds.add(link.id);
                    edges.push(link);
                }

                const srcNode = nodeMap.get(link.sourceTwinId);
                if (srcNode) {
                    srcNode.stages.add(link.sourceStage);
                }
                const tgtNode = nodeMap.get(link.targetTwinId);
                if (tgtNode) {
                    tgtNode.stages.add(link.targetStage);
                }

                for (const neighborId of neighborIds) {
                    const existing = nodeMap.get(neighborId);
                    if (!existing) {
                        const stages = new Set<DigitalThreadStage>();
                        if (neighborId === link.sourceTwinId) stages.add(link.sourceStage);
                        if (neighborId === link.targetTwinId) stages.add(link.targetStage);
                        nodeMap.set(neighborId, {
                            twinId: neighborId,
                            depth: current.depth + 1,
                            stages,
                        });
                        queue.push({ twinId: neighborId, depth: current.depth + 1 });
                    } else {
                        if (neighborId === link.sourceTwinId) existing.stages.add(link.sourceStage);
                        if (neighborId === link.targetTwinId) existing.stages.add(link.targetStage);
                    }
                }
            }
        }

        const nodes = Array.from(nodeMap.values())
            .sort((a, b) => a.depth - b.depth || a.twinId.localeCompare(b.twinId))
            .map((n) => ({
                twinId: n.twinId,
                depth: n.depth,
                stages: Array.from(n.stages).sort(),
            }));

        res.status(200).json({
            rootTwinId,
            direction,
            maxDepth,
            truncated,
            nodes,
            edges,
        });
    },

    /**
     * POST /api/digital-thread/validate
     *
     * Verifies referenced source/target Twin IDs against Eclipse Ditto using the
     * caller's forwarded credentials (ADR-0010) without mutating stored links.
     */
    validateLinks: async (req: Request, res: Response): Promise<void> => {
        const rawThreadId =
            (isPlainObject(req.body) && typeof req.body.threadId === 'string' && req.body.threadId.trim())
                ? req.body.threadId.trim()
                : typeof req.query.threadId === 'string' && req.query.threadId.trim()
                    ? req.query.threadId.trim()
                    : undefined;

        const store = getDigitalThreadStore();
        const links = await store.listLinks({
            threadId: rawThreadId,
            limit: MAX_VALIDATE_LINKS,
        });

        const uniqueTwinIds = new Set<string>();
        for (const link of links) {
            uniqueTwinIds.add(link.sourceTwinId);
            uniqueTwinIds.add(link.targetTwinId);
        }

        const twinStatus = new Map<string, { state: 'ok' | 'missing' | 'error'; status: number }>();
        for (const twinId of uniqueTwinIds) {
            if (!twinId.includes(':')) {
                twinStatus.set(twinId, { state: 'missing', status: 404 });
                continue;
            }
            const response = await executeGET('/things/' + encodeURIComponent(twinId) + '?fields=thingId');
            if (statusIsCorrect(response.status)) {
                twinStatus.set(twinId, { state: 'ok', status: response.status });
            } else if (response.status === 404) {
                twinStatus.set(twinId, { state: 'missing', status: 404 });
            } else {
                twinStatus.set(twinId, { state: 'error', status: response.status });
            }
        }

        const missingSource: Array<{ linkId: string; threadId: string; sourceTwinId: string }> = [];
        const missingTarget: Array<{ linkId: string; threadId: string; targetTwinId: string }> = [];
        const forbiddenOrError: Array<{
            linkId: string;
            threadId: string;
            twinId: string;
            role: 'source' | 'target';
            status: number;
        }> = [];
        let validLinks = 0;

        for (const link of links) {
            const src = twinStatus.get(link.sourceTwinId)!;
            const tgt = twinStatus.get(link.targetTwinId)!;
            let linkBroken = false;

            if (src.state === 'missing') {
                linkBroken = true;
                missingSource.push({
                    linkId: link.id,
                    threadId: link.threadId,
                    sourceTwinId: link.sourceTwinId,
                });
            } else if (src.state === 'error') {
                linkBroken = true;
                forbiddenOrError.push({
                    linkId: link.id,
                    threadId: link.threadId,
                    twinId: link.sourceTwinId,
                    role: 'source',
                    status: src.status,
                });
            }

            if (tgt.state === 'missing') {
                linkBroken = true;
                missingTarget.push({
                    linkId: link.id,
                    threadId: link.threadId,
                    targetTwinId: link.targetTwinId,
                });
            } else if (tgt.state === 'error') {
                linkBroken = true;
                forbiddenOrError.push({
                    linkId: link.id,
                    threadId: link.threadId,
                    twinId: link.targetTwinId,
                    role: 'target',
                    status: tgt.status,
                });
            }

            if (!linkBroken) {
                validLinks += 1;
            }
        }

        const brokenLinks = links.length - validLinks;
        const validatedAt = new Date().toISOString();
        const actor = resolveActor(isPlainObject(req.body) ? req.body.actor : undefined);

        const summaryEvent: DigitalThreadEvent = {
            id: crypto.randomUUID(),
            eventType: 'validation_run',
            ...(rawThreadId ? { threadId: rawThreadId } : {}),
            actor,
            createdAt: validatedAt,
            details: {
                checkedLinks: links.length,
                validLinks,
                brokenLinks,
                missingSourceCount: missingSource.length,
                missingTargetCount: missingTarget.length,
                forbiddenOrErrorCount: forbiddenOrError.length,
            },
        };
        await store.appendEvent(summaryEvent);

        res.status(200).json({
            threadId: rawThreadId ?? null,
            checkedLinks: links.length,
            validLinks,
            brokenLinks,
            missingSource,
            missingTarget,
            forbiddenOrError,
            validatedAt,
        });
    },

    /**
     * GET /api/digital-thread/events
     */
    listEvents: async (req: Request, res: Response): Promise<void> => {
        const threadId = typeof req.query.threadId === 'string' && req.query.threadId.trim() ? req.query.threadId.trim() : undefined;
        const eventType =
            typeof req.query.eventType === 'string' && req.query.eventType.trim()
                ? req.query.eventType.trim()
                : undefined;

        const parsedLimit = parsePositiveInt(req.query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
        if (parsedLimit.error) {
            res.status(400).json({ error: parsedLimit.error });
            return;
        }

        const store = getDigitalThreadStore();
        const items = await store.listEvents({
            threadId,
            eventType,
            limit: parsedLimit.value!,
        });

        res.status(200).json({
            items,
            count: items.length,
            limit: parsedLimit.value!,
        });
    },
};
