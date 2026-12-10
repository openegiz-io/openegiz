/**
 * Versioned OpenAPI 3.0.3 contract for the OpenEgiz Extended API (v1).
 */
export const OPENAPI_VERSION = '2.1.0';

export const buildOpenApiSpec = (serverUrl: string = '/api/v1') => ({
    openapi: '3.0.3',
    info: {
        title: 'OpenEgiz Extended API',
        version: OPENAPI_VERSION,
        description:
            'Aggregated Twin, Twin Type, Policy, and Connectivity operations on top of Eclipse Ditto. ' +
            'Legacy /api/* paths remain available for Grafana Plugin Bundle proxy compatibility.',
        license: {
            name: 'ISC AND MIT',
        },
    },
    servers: [
        {
            url: serverUrl,
            description: 'Versioned v1 API base path',
        },
    ],
    tags: [
        { name: 'System', description: 'Service health and API specification' },
        { name: 'Twins', description: 'Digital Twin lifecycle, sync health, and parent-child composition' },
        { name: 'Types', description: 'Reusable Twin Type templates and instantiation' },
        { name: 'Policies', description: 'Access-control Policy discovery via Ditto HTTP API' },
        { name: 'Digital Thread', description: 'ISO 23247 Digital Thread Ledger links, lineage, validation, and audit events' },
        { name: 'Connections', description: 'Eclipse Ditto connectivity management' },
    ],
    components: {
        securitySchemes: {
            bearerAuth: {
                type: 'http',
                scheme: 'bearer',
                bearerFormat: 'JWT',
                description:
                    'With OIDC_ENABLED=true (Per-User OIDC Auth Mode): the caller\'s OIDC access token, ' +
                    'required on every operation except /health and the Connections operations, and forwarded ' +
                    'to Eclipse Ditto so that Policies apply per user. A missing or invalid token gets 401; ' +
                    '503 means the issuer\'s signing keys cannot be obtained. With OIDC_ENABLED unset and ' +
                    'AUTH_ENABLED=true: the shared AUTH_TOKEN.',
            },
            basicAuth: {
                type: 'http',
                scheme: 'basic',
            },
        },
        schemas: {
            DittoFeature: {
                type: 'object',
                properties: {
                    properties: {
                        type: 'object',
                        additionalProperties: true,
                    },
                    desiredProperties: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
                additionalProperties: true,
            },
            Iso23247Relationship: {
                type: 'object',
                required: ['type', 'targetId'],
                properties: {
                    type: { type: 'string', example: 'feeds' },
                    targetId: { type: 'string', example: 'openegiz:pump-02' },
                    metadata: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
            },
            Iso23247Profile: {
                type: 'object',
                description: 'Opt-in ISO 23247 Twin Profile metadata (ADR-0012)',
                required: ['omeCategory', 'lifecycleStage', 'globalId'],
                properties: {
                    omeCategory: {
                        type: 'string',
                        enum: [
                            'personnel',
                            'equipment',
                            'material',
                            'process',
                            'facility',
                            'environment',
                            'product',
                            'supporting_document',
                        ],
                    },
                    lifecycleStage: {
                        type: 'string',
                        enum: ['DTP', 'DTI'],
                    },
                    globalId: {
                        type: 'string',
                        description: 'Non-empty URI, URN, or UUID identifier',
                        example: 'urn:openegiz:asset:pump-01',
                    },
                    relationships: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Iso23247Relationship' },
                    },
                },
            },
            Twin: {
                type: 'object',
                properties: {
                    thingId: { type: 'string', example: 'openegiz:pump-01' },
                    policyId: { type: 'string', example: 'default:basic_policy' },
                    definition: { type: 'string' },
                    attributes: {
                        type: 'object',
                        properties: {
                            iso23247: { $ref: '#/components/schemas/Iso23247Profile' },
                        },
                        additionalProperties: true,
                    },
                    features: {
                        type: 'object',
                        additionalProperties: { $ref: '#/components/schemas/DittoFeature' },
                    },
                },
                additionalProperties: true,
            },
            FeatureResidual: {
                type: 'object',
                required: ['feature', 'actual', 'predicted', 'residual'],
                properties: {
                    feature: { type: 'string', example: 'power_kw' },
                    actual: { type: 'number', example: 412.5 },
                    predicted: { type: 'number', example: 405.0 },
                    residual: { type: 'number', example: 7.5 },
                    unit: { type: 'string', example: 'kW' },
                },
            },
            TwinHealthRecord: {
                type: 'object',
                required: ['thingId', 'lastModified', 'syncLagMs', 'staleAfterSec', 'status'],
                properties: {
                    thingId: { type: 'string', example: 'openegiz:pump-01' },
                    lastModified: { type: 'string', format: 'date-time', nullable: true },
                    syncLagMs: { type: 'number', nullable: true },
                    staleAfterSec: { type: 'number', example: 15 },
                    status: { type: 'string', enum: ['healthy', 'stale', 'unknown'] },
                    residuals: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/FeatureResidual' },
                    },
                },
            },
            TwinHealthListResponse: {
                type: 'object',
                required: ['staleAfterSec', 'evaluatedAt', 'summary', 'items'],
                properties: {
                    staleAfterSec: { type: 'number' },
                    evaluatedAt: { type: 'string', format: 'date-time' },
                    summary: {
                        type: 'object',
                        required: ['total', 'healthy', 'stale', 'unknown'],
                        properties: {
                            total: { type: 'integer' },
                            healthy: { type: 'integer' },
                            stale: { type: 'integer' },
                            unknown: { type: 'integer' },
                        },
                    },
                    items: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/TwinHealthRecord' },
                    },
                },
            },
            DigitalThreadLinkInput: {
                type: 'object',
                required: ['threadId', 'sourceTwinId', 'targetTwinId', 'sourceStage', 'targetStage', 'relationType'],
                properties: {
                    threadId: { type: 'string', example: 'thread-line-1' },
                    sourceTwinId: { type: 'string', example: 'openegiz:dtp-pump-v1' },
                    targetTwinId: { type: 'string', example: 'openegiz:pump-01' },
                    sourceStage: {
                        type: 'string',
                        enum: ['design', 'engineering', 'operations', 'validation', 'maintenance'],
                    },
                    targetStage: {
                        type: 'string',
                        enum: ['design', 'engineering', 'operations', 'validation', 'maintenance'],
                    },
                    relationType: { type: 'string', example: 'instantiated_from' },
                    sourceStoreRef: { type: 'string' },
                    targetStoreRef: { type: 'string' },
                    metadata: { type: 'object', additionalProperties: true },
                    actor: { type: 'string' },
                },
            },
            DigitalThreadLink: {
                allOf: [
                    { $ref: '#/components/schemas/DigitalThreadLinkInput' },
                    {
                        type: 'object',
                        required: ['id', 'createdAt', 'actor'],
                        properties: {
                            id: { type: 'string', format: 'uuid' },
                            createdAt: { type: 'string', format: 'date-time' },
                            actor: { type: 'string' },
                        },
                    },
                ],
            },
            DigitalThreadEvent: {
                type: 'object',
                required: ['id', 'eventType', 'actor', 'createdAt', 'details'],
                properties: {
                    id: { type: 'string', format: 'uuid' },
                    eventType: { type: 'string', example: 'link_created' },
                    threadId: { type: 'string' },
                    linkId: { type: 'string' },
                    actor: { type: 'string' },
                    createdAt: { type: 'string', format: 'date-time' },
                    details: { type: 'object', additionalProperties: true },
                },
            },
            DigitalThreadLineageResponse: {
                type: 'object',
                required: ['rootTwinId', 'direction', 'maxDepth', 'truncated', 'nodes', 'edges'],
                properties: {
                    rootTwinId: { type: 'string' },
                    direction: { type: 'string', enum: ['upstream', 'downstream', 'both'] },
                    maxDepth: { type: 'integer' },
                    truncated: { type: 'boolean' },
                    nodes: {
                        type: 'array',
                        items: {
                            type: 'object',
                            required: ['twinId', 'depth', 'stages'],
                            properties: {
                                twinId: { type: 'string' },
                                depth: { type: 'integer' },
                                stages: { type: 'array', items: { type: 'string' } },
                            },
                        },
                    },
                    edges: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/DigitalThreadLink' },
                    },
                },
            },
            DigitalThreadValidationResponse: {
                type: 'object',
                required: [
                    'threadId',
                    'checkedLinks',
                    'validLinks',
                    'brokenLinks',
                    'missingSource',
                    'missingTarget',
                    'forbiddenOrError',
                    'validatedAt',
                ],
                properties: {
                    threadId: { type: 'string', nullable: true },
                    checkedLinks: { type: 'integer' },
                    validLinks: { type: 'integer' },
                    brokenLinks: { type: 'integer' },
                    missingSource: { type: 'array', items: { type: 'object', additionalProperties: true } },
                    missingTarget: { type: 'array', items: { type: 'object', additionalProperties: true } },
                    forbiddenOrError: { type: 'array', items: { type: 'object', additionalProperties: true } },
                    validatedAt: { type: 'string', format: 'date-time' },
                },
            },
            TwinType: {
                allOf: [{ $ref: '#/components/schemas/Twin' }],
            },
            Policy: {
                type: 'object',
                properties: {
                    policyId: { type: 'string', example: 'default:basic_policy' },
                    entries: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
                additionalProperties: true,
            },
            ConnectionSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'mosquitto-source-connection' },
                    name: { type: 'string', example: 'mosquitto-source-connection' },
                },
                required: ['id'],
            },
            ErrorResponse: {
                oneOf: [
                    { type: 'string' },
                    {
                        type: 'object',
                        properties: {
                            error: { type: 'string' },
                            message: { type: 'string' },
                            status: { type: 'integer' },
                        },
                        additionalProperties: true,
                    },
                ],
            },
        },
        parameters: {
            TwinId: {
                name: 'twinId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Twin identifier (e.g. openegiz:pump-01)',
            },
            TypeId: {
                name: 'typeId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Twin Type identifier (e.g. openegiz:pump-type)',
            },
            PolicyId: {
                name: 'policyId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Policy identifier (e.g. default:basic_policy)',
            },
            ConnectionId: {
                name: 'connectionId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
            },
            DittoOption: {
                name: 'option',
                in: 'query',
                required: false,
                schema: { type: 'string' },
                description: 'Eclipse Ditto search option (e.g. size(50), cursor(...))',
            },
        },
    },
    security: [{ bearerAuth: [] }, { basicAuth: [] }],
    paths: {
        '/openapi.json': {
            get: {
                tags: ['System'],
                summary: 'Get OpenAPI 3.0.3 specification for Extended API v1',
                operationId: 'getOpenApiSpec',
                responses: {
                    '200': {
                        description: 'OpenAPI 3.0.3 JSON document',
                        content: { 'application/json': { schema: { type: 'object' } } },
                    },
                },
            },
        },
        '/twins': {
            get: {
                tags: ['Twins'],
                summary: 'List root Twins (Twins without a parent)',
                operationId: 'listRootTwins',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of root Twins or paginated items object',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: { $ref: '#/components/schemas/Twin' },
                                },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Twins'],
                summary: 'Create a Twin with an auto-generated ID',
                operationId: 'createTwinAutoId',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': {
                        description: 'Twin created',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                    },
                    '400': { description: 'Invalid request body' },
                },
            },
        },
        '/twins/fix': {
            put: {
                tags: ['Twins'],
                summary: 'Repair dangling parent references across Twins',
                operationId: 'fixTwinsComposition',
                responses: {
                    '200': { description: 'Compositionality check completed' },
                },
            },
        },
        '/twins/{twinId}': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Twins'],
                summary: 'Retrieve a Twin by ID',
                operationId: 'getTwin',
                responses: {
                    '200': {
                        description: 'Twin document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                    },
                    '404': { description: 'Twin not found' },
                },
            },
            put: {
                tags: ['Twins'],
                summary: 'Create or replace a Twin by ID',
                operationId: 'putTwin',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': { description: 'Twin created' },
                    '204': { description: 'Twin updated' },
                },
            },
            patch: {
                tags: ['Twins'],
                summary: 'Merge-patch a Twin by ID',
                operationId: 'patchTwin',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': { description: 'Twin created' },
                    '204': { description: 'Twin patched' },
                },
            },
            delete: {
                tags: ['Twins'],
                summary: 'Delete a Twin without deleting its children',
                operationId: 'deleteTwin',
                responses: {
                    '200': { description: 'Twin deleted' },
                    '404': { description: 'Twin not found' },
                },
            },
        },
        '/twins/{twinId}/children': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Twins'],
                summary: 'List child Twins of a parent Twin',
                operationId: 'getTwinChildren',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Child Twins',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/Twin' } },
                            },
                        },
                    },
                },
            },
            delete: {
                tags: ['Twins'],
                summary: 'Delete a Twin and all of its descendants',
                operationId: 'deleteTwinWithChildren',
                responses: {
                    '200': { description: 'Twin and descendants deleted' },
                },
            },
        },
        '/twins/{twinId}/children/{childId}': {
            put: {
                tags: ['Twins'],
                summary: 'Create or link a child Twin under a parent Twin',
                operationId: 'putTwinChild',
                parameters: [
                    { $ref: '#/components/parameters/TwinId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: {
                    '200': { description: 'Child linked' },
                    '201': { description: 'Child created and linked' },
                    '204': { description: 'Child updated and linked' },
                },
            },
        },
        '/twins/{twinId}/children/unlink': {
            patch: {
                tags: ['Twins'],
                summary: 'Unlink all child Twins from a parent Twin',
                operationId: 'unlinkTwinChildren',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Children unlinked' } },
            },
        },
        '/twins/{twinId}/parent': {
            get: {
                tags: ['Twins'],
                summary: 'Get parent reference of a Twin',
                operationId: 'getTwinParent',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Parent Twin ID' } },
            },
        },
        '/twins/{twinId}/parent/unlink': {
            patch: {
                tags: ['Twins'],
                summary: 'Unlink a Twin from its parent',
                operationId: 'unlinkTwinParent',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Parent unlinked' } },
            },
        },
        '/twins/{twinId}/duplicate/{copyId}': {
            post: {
                tags: ['Twins'],
                summary: 'Duplicate a Twin (and its children) under a new ID',
                operationId: 'duplicateTwin',
                parameters: [
                    { $ref: '#/components/parameters/TwinId' },
                    { name: 'copyId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: { '200': { description: 'Twin duplicated' } },
            },
        },
        '/types': {
            get: {
                tags: ['Types'],
                summary: 'List root Twin Types',
                operationId: 'listRootTypes',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of root Twin Types',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/TwinType' } },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Types'],
                summary: 'Create a Twin Type with an auto-generated ID',
                operationId: 'createTypeAutoId',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: { '201': { description: 'Twin Type created' } },
            },
        },
        '/types/all': {
            get: {
                tags: ['Types'],
                summary: 'List all Twin Types (including nested child types)',
                operationId: 'listAllTypes',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of all Twin Types',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/TwinType' } },
                            },
                        },
                    },
                },
            },
        },
        '/types/fix': {
            put: {
                tags: ['Types'],
                summary: 'Repair dangling parent references across Twin Types',
                operationId: 'fixTypesComposition',
                responses: { '200': { description: 'Compositionality check completed' } },
            },
        },
        '/types/{typeId}': {
            parameters: [{ $ref: '#/components/parameters/TypeId' }],
            get: {
                tags: ['Types'],
                summary: 'Retrieve a Twin Type by ID',
                operationId: 'getType',
                responses: {
                    '200': {
                        description: 'Twin Type document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                    },
                    '404': { description: 'Twin Type not found' },
                },
            },
            put: {
                tags: ['Types'],
                summary: 'Create or replace a Twin Type by ID',
                operationId: 'putType',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: {
                    '201': { description: 'Twin Type created' },
                    '204': { description: 'Twin Type updated' },
                },
            },
            patch: {
                tags: ['Types'],
                summary: 'Merge-patch a Twin Type by ID',
                operationId: 'patchType',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: {
                    '201': { description: 'Twin Type created' },
                    '204': { description: 'Twin Type patched' },
                },
            },
            delete: {
                tags: ['Types'],
                summary: 'Delete a Twin Type',
                operationId: 'deleteType',
                responses: { '200': { description: 'Twin Type deleted' } },
            },
        },
        '/types/{typeId}/children': {
            get: {
                tags: ['Types'],
                summary: 'List child Twin Types',
                operationId: 'getTypeChildren',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { $ref: '#/components/parameters/DittoOption' },
                ],
                responses: { '200': { description: 'Child Twin Types' } },
            },
        },
        '/types/{typeId}/children/{childId}/{numChild}': {
            put: {
                tags: ['Types'],
                summary: 'Link a child Twin Type with multiplicity',
                operationId: 'putTypeChild',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'numChild', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: { '200': { description: 'Child Twin Type linked' } },
            },
        },
        '/types/{typeId}/children/{childId}/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink a specific child Twin Type',
                operationId: 'unlinkTypeChild',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                responses: { '200': { description: 'Child Twin Type unlinked' } },
            },
        },
        '/types/{typeId}/children/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink all child Twin Types',
                operationId: 'unlinkAllTypeChildren',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'All child Twin Types unlinked' } },
            },
        },
        '/types/{typeId}/parent': {
            get: {
                tags: ['Types'],
                summary: 'Get parent Twin Types map',
                operationId: 'getTypeParents',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'Parent Twin Types' } },
            },
        },
        '/types/{typeId}/parent/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink a Twin Type from all its parents',
                operationId: 'unlinkAllTypeParents',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'Parents unlinked' } },
            },
        },
        '/types/{typeId}/create/{twinId}': {
            post: {
                tags: ['Types'],
                summary: 'Instantiate a Twin (and child Twins) from a Twin Type',
                operationId: 'createTwinFromType',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'twinId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: { '200': { description: 'Twin instantiated from Twin Type' } },
            },
        },
        '/policies': {
            get: {
                tags: ['Policies'],
                summary: 'List accessible Policy IDs via Eclipse Ditto HTTP API',
                operationId: 'listPolicies',
                responses: {
                    '200': {
                        description: 'Sorted list of accessible Policy IDs',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { type: 'string' } },
                            },
                        },
                    },
                },
            },
        },
        '/policies/{policyId}': {
            parameters: [{ $ref: '#/components/parameters/PolicyId' }],
            get: {
                tags: ['Policies'],
                summary: 'Retrieve a Policy document by ID',
                operationId: 'getPolicy',
                responses: {
                    '200': {
                        description: 'Policy document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Policy' } } },
                    },
                    '404': { description: 'Policy not found' },
                },
            },
        },
        '/twins/health': {
            get: {
                tags: ['Twins'],
                summary: 'Evaluate Twin synchronization health and optional model residuals (ISO 23247)',
                operationId: 'getTwinsHealth',
                parameters: [
                    { name: 'thingId', in: 'query', required: false, schema: { type: 'string' } },
                    { name: 'namespace', in: 'query', required: false, schema: { type: 'string' } },
                    {
                        name: 'staleAfterSec',
                        in: 'query',
                        required: false,
                        schema: { type: 'number', default: 15 },
                    },
                ],
                responses: {
                    '200': {
                        description: 'Twin synchronization health summary',
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/TwinHealthListResponse' },
                            },
                        },
                    },
                    '400': { description: 'Invalid query parameter' },
                },
            },
        },
        '/twins/{twinId}/health': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Twins'],
                summary: 'Evaluate synchronization health and residuals for a single Twin',
                operationId: 'getTwinHealthById',
                parameters: [
                    {
                        name: 'staleAfterSec',
                        in: 'query',
                        required: false,
                        schema: { type: 'number', default: 15 },
                    },
                ],
                responses: {
                    '200': {
                        description: 'Per-twin synchronization health',
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/TwinHealthRecord' },
                            },
                        },
                    },
                    '400': { description: 'Invalid query parameter' },
                    '404': { description: 'Twin not found' },
                },
            },
        },
        '/digital-thread/links': {
            post: {
                tags: ['Digital Thread'],
                summary: 'Create an immutable directed Digital Thread lifecycle link',
                operationId: 'createDigitalThreadLink',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: { $ref: '#/components/schemas/DigitalThreadLinkInput' },
                        },
                    },
                },
                responses: {
                    '201': {
                        description: 'Immutable link created',
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/DigitalThreadLink' },
                            },
                        },
                    },
                    '400': { description: 'Validation error' },
                },
            },
            get: {
                tags: ['Digital Thread'],
                summary: 'List Digital Thread links with optional filters',
                operationId: 'listDigitalThreadLinks',
                parameters: [
                    { name: 'threadId', in: 'query', required: false, schema: { type: 'string' } },
                    { name: 'twinId', in: 'query', required: false, schema: { type: 'string' } },
                    {
                        name: 'stage',
                        in: 'query',
                        required: false,
                        schema: {
                            type: 'string',
                            enum: ['design', 'engineering', 'operations', 'validation', 'maintenance'],
                        },
                    },
                    { name: 'relationType', in: 'query', required: false, schema: { type: 'string' } },
                    { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 100 } },
                ],
                responses: {
                    '200': {
                        description: 'Filtered Digital Thread links',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        items: {
                                            type: 'array',
                                            items: { $ref: '#/components/schemas/DigitalThreadLink' },
                                        },
                                        count: { type: 'integer' },
                                        limit: { type: 'integer' },
                                    },
                                },
                            },
                        },
                    },
                    '400': { description: 'Invalid filter parameter' },
                },
            },
        },
        '/digital-thread/lineage/{twinId}': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Digital Thread'],
                summary: 'Cycle-safe bounded Digital Thread lineage traversal for a Twin',
                operationId: 'getDigitalThreadLineage',
                parameters: [
                    {
                        name: 'direction',
                        in: 'query',
                        required: false,
                        schema: { type: 'string', enum: ['upstream', 'downstream', 'both'], default: 'both' },
                    },
                    {
                        name: 'maxDepth',
                        in: 'query',
                        required: false,
                        schema: { type: 'integer', default: 6, maximum: 20 },
                    },
                ],
                responses: {
                    '200': {
                        description: 'Bounded lineage graph',
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/DigitalThreadLineageResponse' },
                            },
                        },
                    },
                    '400': { description: 'Invalid traversal parameter' },
                },
            },
        },
        '/digital-thread/validate': {
            post: {
                tags: ['Digital Thread'],
                summary: 'Validate referenced Twin IDs against Eclipse Ditto using caller credentials',
                operationId: 'validateDigitalThreadLinks',
                requestBody: {
                    required: false,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    threadId: { type: 'string' },
                                    actor: { type: 'string' },
                                },
                            },
                        },
                    },
                },
                responses: {
                    '200': {
                        description: 'Non-mutating validation report',
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/DigitalThreadValidationResponse' },
                            },
                        },
                    },
                },
            },
        },
        '/digital-thread/events': {
            get: {
                tags: ['Digital Thread'],
                summary: 'Read append-only Digital Thread audit events',
                operationId: 'listDigitalThreadEvents',
                parameters: [
                    { name: 'threadId', in: 'query', required: false, schema: { type: 'string' } },
                    { name: 'eventType', in: 'query', required: false, schema: { type: 'string' } },
                    { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 100 } },
                ],
                responses: {
                    '200': {
                        description: 'Append-only Digital Thread events',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        items: {
                                            type: 'array',
                                            items: { $ref: '#/components/schemas/DigitalThreadEvent' },
                                        },
                                        count: { type: 'integer' },
                                        limit: { type: 'integer' },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
        '/connections': {
            get: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'List Eclipse Ditto connection IDs and names',
                operationId: 'listConnections',
                responses: {
                    '200': {
                        description: 'Connection summaries',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: { $ref: '#/components/schemas/ConnectionSummary' },
                                },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Submit a Ditto connectivity piggyback command',
                operationId: 'postConnectionCommand',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { type: 'object' } } },
                },
                responses: { '200': { description: 'Command accepted' } },
            },
        },
        '/connections/{connectionId}': {
            parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
            get: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Retrieve a connection by ID',
                operationId: 'getConnection',
                responses: { '200': { description: 'Connection configuration' } },
            },
            delete: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Delete a connection by ID',
                operationId: 'deleteConnection',
                responses: { '204': { description: 'Connection deleted' } },
            },
        },
        '/connections/{connectionId}/open': {
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Open a connection',
                operationId: 'openConnection',
                parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
                responses: { '200': { description: 'Connection opened' } },
            },
        },
        '/connections/{connectionId}/close': {
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Close a connection',
                operationId: 'closeConnection',
                parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
                responses: { '200': { description: 'Connection closed' } },
            },
        },
    },
});
