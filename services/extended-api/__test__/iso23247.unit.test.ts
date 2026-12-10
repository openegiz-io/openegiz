/**
 * Unit tests for ISO 23247 Twin Profile validation, Digital Thread Ledger,
 * and Twin Sync Health in the Extended API (ADR-0012).
 */
import request from 'supertest';
import * as dittoRequests from '../src/auxiliary/api_calls/requests_for_ditto';
import {
    InMemoryDigitalThreadStore,
    resetDigitalThreadStore,
    setDigitalThreadStore,
} from '../src/auxiliary/digitalThreadStore';
import { createApp } from '../src/app';

jest.mock('../src/auxiliary/api_calls/requests_for_ditto', () => ({
    executeGET: jest.fn(),
    executePOST: jest.fn(),
    executePUT: jest.fn(),
    executePATCH: jest.fn(),
    executeDELETE: jest.fn(),
    executePOSTTextPlain: jest.fn(),
    executePOST_DEVOPS: jest.fn(),
    executeGET_DEVOPS: jest.fn(),
    executePOSTTextPlain_DEVOPS: jest.fn(),
    executeDELETE_DEVOPS: jest.fn(),
}));

const mockedGET = dittoRequests.executeGET as jest.MockedFunction<typeof dittoRequests.executeGET>;
const mockedPOST = dittoRequests.executePOST as jest.MockedFunction<typeof dittoRequests.executePOST>;
const mockedPUT = dittoRequests.executePUT as jest.MockedFunction<typeof dittoRequests.executePUT>;
const mockedPATCH = dittoRequests.executePATCH as jest.MockedFunction<typeof dittoRequests.executePATCH>;

describe('ISO 23247 opt-in Twin Profile validation', () => {
    beforeEach(() => {
        jest.resetAllMocks();
    });

    it('keeps Twins and Twin Types without attributes.iso23247 completely unchanged', async () => {
        mockedPOST.mockResolvedValueOnce({
            status: 201,
            message: { thingId: 'org.openegiz:legacy-1', attributes: { name: 'Legacy Pump', _isType: false } },
        });

        const app = createApp();
        const res = await request(app)
            .post('/api/v1/twins')
            .send({ policyId: 'default:basic_policy', attributes: { name: 'Legacy Pump' } });

        expect(res.status).toBe(201);
        expect(mockedPOST).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['URN', 'urn:openegiz:asset:pump-01'],
        ['UUID', '550e8400-e29b-41d4-a716-446655440000'],
        ['HTTPS URI', 'https://assets.example.org/twins/pump-01'],
    ])('accepts valid attributes.iso23247 with %s globalId and typed relationships', async (_label, globalId) => {
        mockedGET.mockResolvedValueOnce({ status: 404, message: 'not found' });
        mockedPUT.mockResolvedValueOnce({
            status: 201,
            message: {
                thingId: 'org.openegiz:pump-01',
                attributes: {
                    iso23247: {
                        omeCategory: 'equipment',
                        lifecycleStage: 'DTI',
                        globalId,
                        relationships: [
                            { type: 'feeds', targetId: 'org.openegiz:valve-01', metadata: { line: 'A' } },
                        ],
                    },
                },
            },
        });

        const app = createApp();
        const res = await request(app)
            .put('/api/v1/twins/org.openegiz:pump-01')
            .send({
                policyId: 'default:basic_policy',
                attributes: {
                    iso23247: {
                        omeCategory: 'equipment',
                        lifecycleStage: 'DTI',
                        globalId,
                        relationships: [
                            { type: 'feeds', targetId: 'org.openegiz:valve-01', metadata: { line: 'A' } },
                        ],
                    },
                },
            });

        expect(res.status).toBe(201);
        expect(mockedPUT).toHaveBeenCalledTimes(1);
    });

    it('accepts valid attributes.iso23247 on Twin Types (DTP)', async () => {
        mockedPOST.mockResolvedValueOnce({
            status: 201,
            message: {
                thingId: 'org.openegiz:pump-type',
                attributes: {
                    _isType: true,
                    iso23247: {
                        omeCategory: 'supporting_document',
                        lifecycleStage: 'DTP',
                        globalId: 'urn:openegiz:dtp:pump-v1',
                    },
                },
            },
        });

        const app = createApp();
        const res = await request(app)
            .post('/api/v1/types')
            .send({
                policyId: 'default:basic_policy',
                attributes: {
                    iso23247: {
                        omeCategory: 'supporting_document',
                        lifecycleStage: 'DTP',
                        globalId: 'urn:openegiz:dtp:pump-v1',
                    },
                },
            });

        expect(res.status).toBe(201);
        expect(mockedPOST).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid attributes.iso23247 with HTTP 400 and field-level diagnostics', async () => {
        const app = createApp();
        const res = await request(app)
            .post('/api/v1/twins')
            .send({
                policyId: 'default:basic_policy',
                attributes: {
                    iso23247: {
                        omeCategory: 'unknown_category',
                        lifecycleStage: 'OPERATIONAL',
                        globalId: 'not a valid uri',
                        relationships: [
                            { type: '', targetId: 'org.openegiz:a', metadata: 'bad-meta' },
                            { type: 'feeds' },
                        ],
                    },
                },
            });

        expect(res.status).toBe(400);
        expect(res.body.error).toContain('ISO 23247');
        const fields = res.body.details.map((d: { field: string }) => d.field);
        expect(fields).toContain('attributes.iso23247.omeCategory');
        expect(fields).toContain('attributes.iso23247.lifecycleStage');
        expect(fields).toContain('attributes.iso23247.globalId');
        expect(fields).toContain('attributes.iso23247.relationships[0].type');
        expect(fields).toContain('attributes.iso23247.relationships[0].metadata');
        expect(fields).toContain('attributes.iso23247.relationships[1].targetId');
        expect(mockedPOST).not.toHaveBeenCalled();
    });

    it('validates merged profile on PATCH and permits null deletion', async () => {
        const app = createApp();

        // Valid partial PATCH updating lifecycleStage on existing valid profile
        mockedGET.mockResolvedValueOnce({
            status: 200,
            message: {
                thingId: 'org.openegiz:pump-01',
                attributes: {
                    _isType: false,
                    iso23247: {
                        omeCategory: 'equipment',
                        lifecycleStage: 'DTP',
                        globalId: 'urn:openegiz:asset:pump-01',
                    },
                },
            },
        });
        mockedPATCH.mockResolvedValueOnce({ status: 204, message: '' });

        const okPatch = await request(app)
            .patch('/api/v1/twins/org.openegiz:pump-01')
            .send({ attributes: { iso23247: { lifecycleStage: 'DTI' } } });
        expect(okPatch.status).toBe(204);
        expect(mockedPATCH).toHaveBeenCalledTimes(1);

        // Invalid partial PATCH rejected before calling Ditto PATCH
        mockedGET.mockResolvedValueOnce({
            status: 200,
            message: {
                thingId: 'org.openegiz:pump-01',
                attributes: {
                    _isType: false,
                    iso23247: {
                        omeCategory: 'equipment',
                        lifecycleStage: 'DTI',
                        globalId: 'urn:openegiz:asset:pump-01',
                    },
                },
            },
        });

        const badPatch = await request(app)
            .patch('/api/v1/twins/org.openegiz:pump-01')
            .send({ attributes: { iso23247: { globalId: 'http://' } } });
        expect(badPatch.status).toBe(400);
        expect(mockedPATCH).toHaveBeenCalledTimes(1);

        // Null deletion via JSON Merge Patch is allowed
        mockedGET.mockResolvedValueOnce({
            status: 200,
            message: { thingId: 'org.openegiz:pump-01', attributes: { _isType: false } },
        });
        mockedPATCH.mockResolvedValueOnce({ status: 204, message: '' });

        const deletePatch = await request(app)
            .patch('/api/v1/twins/org.openegiz:pump-01')
            .send({ attributes: { iso23247: null } });
        expect(deletePatch.status).toBe(204);
        expect(mockedPATCH).toHaveBeenCalledTimes(2);
    });
});

describe('Digital Thread Ledger', () => {
    let store: InMemoryDigitalThreadStore;

    beforeEach(() => {
        jest.resetAllMocks();
        store = new InMemoryDigitalThreadStore();
        setDigitalThreadStore(store);
    });

    afterEach(() => {
        resetDigitalThreadStore();
    });

    it('creates immutable links, appends events, and filters links & events', async () => {
        const app = createApp();

        // Validation failure
        const bad = await request(app).post('/api/digital-thread/links').send({
            threadId: 't-1',
            sourceTwinId: 'org.openegiz:dtp-1',
            targetTwinId: 'org.openegiz:dti-1',
            sourceStage: 'invalid_stage',
            targetStage: 'operations',
            relationType: 'instantiated_from',
        });
        expect(bad.status).toBe(400);
        expect(bad.body.details.some((d: { field: string }) => d.field === 'sourceStage')).toBe(true);

        // Create two links
        const r1 = await request(app).post('/api/digital-thread/links').send({
            threadId: 'thread-alpha',
            sourceTwinId: 'org.openegiz:dtp-flow-1',
            targetTwinId: 'org.openegiz:pump-01',
            sourceStage: 'design',
            targetStage: 'operations',
            relationType: 'instantiated_from',
            sourceStoreRef: 'git://specs/flow-v1',
            metadata: { revision: 1 },
            actor: 'engineer-1',
        });
        expect(r1.status).toBe(201);
        expect(r1.body.id).toBeTruthy();
        expect(r1.body.createdAt).toBeTruthy();
        expect(r1.body.actor).toBe('engineer-1');

        const r2 = await request(app).post('/api/v1/digital-thread/links').send({
            threadId: 'thread-alpha',
            sourceTwinId: 'org.openegiz:pump-01',
            targetTwinId: 'org.openegiz:wo-101',
            sourceStage: 'operations',
            targetStage: 'maintenance',
            relationType: 'triggered_work_order',
        });
        expect(r2.status).toBe(201);

        // Filter links
        const byStage = await request(app).get('/api/digital-thread/links?threadId=thread-alpha&stage=maintenance');
        expect(byStage.status).toBe(200);
        expect(byStage.body.count).toBe(1);
        expect(byStage.body.items[0].relationType).toBe('triggered_work_order');

        const byTwin = await request(app).get('/api/digital-thread/links?twinId=org.openegiz:pump-01');
        expect(byTwin.status).toBe(200);
        expect(byTwin.body.count).toBe(2);

        // Audit events recorded
        const events = await request(app).get('/api/digital-thread/events?threadId=thread-alpha&eventType=link_created');
        expect(events.status).toBe(200);
        expect(events.body.count).toBe(2);
    });

    it('performs cycle-safe bounded lineage traversal across upstream, downstream, and both', async () => {
        const app = createApp();

        // Create a cycle: A -> B -> C -> A, plus C -> D
        const pairs = [
            ['org.openegiz:a', 'org.openegiz:b', 'design', 'engineering'],
            ['org.openegiz:b', 'org.openegiz:c', 'engineering', 'operations'],
            ['org.openegiz:c', 'org.openegiz:a', 'operations', 'validation'],
            ['org.openegiz:c', 'org.openegiz:d', 'operations', 'maintenance'],
        ];
        for (const [src, tgt, sStage, tStage] of pairs) {
            const res = await request(app).post('/api/digital-thread/links').send({
                threadId: 'cycle-thread',
                sourceTwinId: src,
                targetTwinId: tgt,
                sourceStage: sStage,
                targetStage: tStage,
                relationType: 'flows_to',
            });
            expect(res.status).toBe(201);
        }

        // Downstream from A with full depth terminates safely despite cycle
        const down = await request(app).get('/api/digital-thread/lineage/org.openegiz:a?direction=downstream&maxDepth=6');
        expect(down.status).toBe(200);
        expect(down.body.rootTwinId).toBe('org.openegiz:a');
        expect(down.body.truncated).toBe(false);
        expect(down.body.nodes.map((n: { twinId: string }) => n.twinId)).toEqual([
            'org.openegiz:a',
            'org.openegiz:b',
            'org.openegiz:c',
            'org.openegiz:d',
        ]);
        expect(down.body.edges).toHaveLength(4);

        // Bounded maxDepth=1 truncates further links
        const bounded = await request(app).get('/api/digital-thread/lineage/org.openegiz:a?direction=downstream&maxDepth=1');
        expect(bounded.status).toBe(200);
        expect(bounded.body.truncated).toBe(true);
        expect(bounded.body.nodes.map((n: { twinId: string }) => n.twinId)).toEqual([
            'org.openegiz:a',
            'org.openegiz:b',
        ]);

        // Upstream from D finds C -> B -> A
        const up = await request(app).get('/api/digital-thread/lineage/org.openegiz:d?direction=upstream&maxDepth=2');
        expect(up.status).toBe(200);
        expect(up.body.nodes.map((n: { twinId: string }) => n.twinId)).toEqual([
            'org.openegiz:d',
            'org.openegiz:c',
            'org.openegiz:b',
        ]);
    });

    it('validates links against Ditto non-mutatingly and appends a validation_run event', async () => {
        const app = createApp();

        await request(app).post('/api/digital-thread/links').send({
            threadId: 'val-thread',
            sourceTwinId: 'org.openegiz:ok-src',
            targetTwinId: 'org.openegiz:ok-tgt',
            sourceStage: 'design',
            targetStage: 'operations',
            relationType: 'derived',
        });
        await request(app).post('/api/digital-thread/links').send({
            threadId: 'val-thread',
            sourceTwinId: 'org.openegiz:missing-src',
            targetTwinId: 'org.openegiz:missing-tgt',
            sourceStage: 'operations',
            targetStage: 'validation',
            relationType: 'validated_by',
        });
        await request(app).post('/api/digital-thread/links').send({
            threadId: 'val-thread',
            sourceTwinId: 'org.openegiz:ok-src',
            targetTwinId: 'org.openegiz:forbidden-tgt',
            sourceStage: 'operations',
            targetStage: 'maintenance',
            relationType: 'maintains',
        });

        mockedGET.mockImplementation(async (path: string = '') => {
            if (path.includes('ok-src') || path.includes('ok-tgt')) {
                return { status: 200, message: { thingId: 'ok' } };
            }
            if (path.includes('missing-')) {
                return { status: 404, message: { error: 'not found' } };
            }
            if (path.includes('forbidden-tgt')) {
                return { status: 403, message: { error: 'forbidden' } };
            }
            return { status: 500, message: 'unexpected' };
        });

        const res = await request(app).post('/api/digital-thread/validate').send({ threadId: 'val-thread' });
        expect(res.status).toBe(200);
        expect(res.body.checkedLinks).toBe(3);
        expect(res.body.validLinks).toBe(1);
        expect(res.body.brokenLinks).toBe(2);
        expect(res.body.missingSource).toHaveLength(1);
        expect(res.body.missingTarget).toHaveLength(1);
        expect(res.body.forbiddenOrError).toHaveLength(1);
        expect(res.body.forbiddenOrError[0]).toMatchObject({
            twinId: 'org.openegiz:forbidden-tgt',
            role: 'target',
            status: 403,
        });

        // Links were not mutated
        const linksAfter = await request(app).get('/api/digital-thread/links?threadId=val-thread');
        expect(linksAfter.body.count).toBe(3);

        // Validation event was appended
        const valEvents = await request(app).get('/api/digital-thread/events?threadId=val-thread&eventType=validation_run');
        expect(valEvents.status).toBe(200);
        expect(valEvents.body.count).toBe(1);
        expect(valEvents.body.items[0].details.brokenLinks).toBe(2);
    });

    it('enforces AUTH_ENABLED middleware on Digital Thread and Twin Health routes', async () => {
        const prevEnabled = process.env.AUTH_ENABLED;
        const prevToken = process.env.AUTH_TOKEN;
        process.env.AUTH_ENABLED = 'true';
        process.env.AUTH_TOKEN = 'ledger-secret';
        try {
            const app = createApp();
            expect((await request(app).get('/api/digital-thread/links')).status).toBe(401);
            expect((await request(app).get('/api/twins/health')).status).toBe(401);

            const authed = await request(app)
                .get('/api/digital-thread/links')
                .set('Authorization', 'Bearer ledger-secret');
            expect(authed.status).toBe(200);
        } finally {
            if (prevEnabled === undefined) delete process.env.AUTH_ENABLED;
            else process.env.AUTH_ENABLED = prevEnabled;
            if (prevToken === undefined) delete process.env.AUTH_TOKEN;
            else process.env.AUTH_TOKEN = prevToken;
        }
    });
});

describe('Twin Sync Health', () => {
    beforeEach(() => {
        jest.resetAllMocks();
    });

    it('evaluates healthy, stale, and unknown twins plus numeric feature residuals', async () => {
        const now = Date.now();
        const freshIso = new Date(now - 2_000).toISOString();
        const staleIso = new Date(now - 45_000).toISOString();

        mockedGET.mockResolvedValueOnce({
            status: 200,
            message: {
                items: [
                    {
                        thingId: 'org.openegiz.demo:pump-01',
                        _modified: freshIso,
                        features: {
                            power_kw: { properties: { value: 412.5, predicted: 405.0, unit: 'kW' } },
                            status_str: { properties: { value: 'RUNNING' } },
                        },
                    },
                    {
                        thingId: 'org.openegiz.demo:pump-02',
                        _modified: staleIso,
                        features: {
                            flow_m3h: { properties: { value: 110.0 } },
                        },
                    },
                    {
                        thingId: 'org.openegiz.demo:pump-03',
                    },
                ],
            },
        });

        const app = createApp();
        const res = await request(app).get('/api/twins/health?namespace=org.openegiz.demo&staleAfterSec=15');
        expect(res.status).toBe(200);
        expect(mockedGET).toHaveBeenCalledWith(
            '/search/things?filter=not(eq(attributes/_isType,true))&namespaces=org.openegiz.demo&fields=thingId,_modified,features&option=size(200)'
        );
        expect(res.body.summary).toEqual({ total: 3, healthy: 1, stale: 1, unknown: 1 });

        const p1 = res.body.items.find((i: any) => i.thingId === 'org.openegiz.demo:pump-01');
        expect(p1.status).toBe('healthy');
        expect(p1.syncLagMs).toBeGreaterThanOrEqual(0);
        expect(p1.syncLagMs).toBeLessThan(15_000);
        expect(p1.residuals).toEqual([
            { feature: 'power_kw', actual: 412.5, predicted: 405, residual: 7.5, unit: 'kW' },
        ]);

        const p2 = res.body.items.find((i: any) => i.thingId === 'org.openegiz.demo:pump-02');
        expect(p2.status).toBe('stale');
        expect(p2.residuals).toBeUndefined();

        const p3 = res.body.items.find((i: any) => i.thingId === 'org.openegiz.demo:pump-03');
        expect(p3.status).toBe('unknown');
        expect(p3.lastModified).toBeNull();
        expect(p3.syncLagMs).toBeNull();
    });

    it('returns single twin health on GET /api/twins/:thingId/health and propagates 404', async () => {
        const freshIso = new Date(Date.now() - 1_000).toISOString();
        mockedGET
            .mockResolvedValueOnce({
                status: 200,
                message: {
                    thingId: 'org.openegiz.demo:pump-01',
                    _modified: freshIso,
                    features: {
                        temp_c: { properties: { value: 60.2, predicted: 62.0, unit: '°C' } },
                    },
                },
            })
            .mockResolvedValueOnce({
                status: 404,
                message: { error: 'things:thing.notfound' },
            });

        const app = createApp();
        const ok = await request(app).get('/api/v1/twins/org.openegiz.demo:pump-01/health?staleAfterSec=10');
        expect(ok.status).toBe(200);
        expect(ok.body.thingId).toBe('org.openegiz.demo:pump-01');
        expect(ok.body.status).toBe('healthy');
        expect(ok.body.residuals).toEqual([
            { feature: 'temp_c', actual: 60.2, predicted: 62, residual: -1.8, unit: '°C' },
        ]);

        const missing = await request(app).get('/api/twins/org.openegiz.demo:missing/health');
        expect(missing.status).toBe(404);

        const badParam = await request(app).get('/api/twins/health?staleAfterSec=-5');
        expect(badParam.status).toBe(400);
    });
});
