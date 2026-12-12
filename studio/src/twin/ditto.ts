import { z } from 'zod';
import { labelSchema } from '../domain/log';
import { blueprintSchema, type Block, type Blueprint } from './model';

type Connection = { url: string; user: string; secret: string; auth: 'basic' | 'bearer' };
type Request = typeof fetch;
export type DittoCode =
  | 'endpoint'
  | 'identity'
  | 'credentials'
  | 'authorization'
  | 'unreachable'
  | 'notFound'
  | 'conflict'
  | 'protected'
  | 'response'
  | 'measurement'
  | 'unit'
  | 'unknownVersion'
  | 'readback'
  | 'tooLarge';
export class DittoError extends Error {
  constructor(
    readonly code: DittoCode,
    readonly status?: number,
  ) {
    super(code);
  }
}

const modelType = 'openegiz-studio-model';
const identifier = /^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+$/;
function checkId(key: string) {
  if (!identifier.test(key) || key.length > 180) throw new DittoError('identity');
  return key;
}
function baseUrl(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new DittoError('endpoint');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new DittoError('endpoint');
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/api\/2$/, '') + '/api/2/things/';
}
function authorization(config: Connection) {
  if (!config.secret || /[\r\n]/.test(config.secret)) throw new DittoError('credentials');
  if (config.auth === 'bearer') return 'Bearer ' + config.secret;
  if (!config.user || config.user.includes(':')) throw new DittoError('credentials');
  const bytes = new TextEncoder().encode(config.user + ':' + config.secret);
  return 'Basic ' + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
}

export type RemoteDrawing = { id: string; origin: string; model: Blueprint | null; tag: string | null };
const remoteSchema = z.object({
  thingId: z.string(),
  attributes: z.object({ kind: z.literal(modelType), openegizStudio: blueprintSchema }),
});
const MAX_BYTES = 512 * 1024;
export class Ditto {
  private readonly root: string;
  constructor(
    private readonly connection: Connection,
    private readonly request: Request = (url, init) => fetch(url, init),
  ) {
    this.root = baseUrl(connection.url);
  }
  private async call(
    id: string,
    options: { path?: string; body?: unknown; condition?: Record<string, string> } = {},
  ) {
    const url = this.root + encodeURIComponent(checkId(id)) + (options.path ?? '');
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body && new TextEncoder().encode(body).length > MAX_BYTES) throw new DittoError('tooLarge');
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: authorization(this.connection),
      ...options.condition,
    };
    if (body) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.request(url, {
        method: body ? 'PUT' : 'GET',
        body,
        headers,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new DittoError('unreachable');
    }
    const status = response.status;
    if (status === 401 || status === 403) throw new DittoError('authorization', status);
    if (status === 409 || status === 412) throw new DittoError('conflict', status);
    if (status === 404) throw new DittoError('notFound', status);
    if (!response.ok) throw new DittoError('response', status);
    return response;
  }
  private async json(response: Response): Promise<unknown> {
    if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new DittoError('tooLarge');
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new DittoError('tooLarge');
    try {
      return JSON.parse(text);
    } catch {
      throw new DittoError('response');
    }
  }
  async inspect(id: string): Promise<RemoteDrawing> {
    let res: Response;
    try {
      res = await this.call(id);
    } catch (e) {
      if (e instanceof DittoError && e.code === 'notFound')
        return { origin: this.root, id, tag: null, model: null };
      throw e;
    }
    const data = remoteSchema.safeParse(await this.json(res));
    if (!data.success || data.data.thingId !== id) throw new DittoError('protected');
    // Ditto versions the document with a revision and each attribute with its
    // own hash. Pair the model and ETag from the same attribute response.
    const attribute = await this.call(id, { path: '/attributes/openegizStudio' });
    const model = blueprintSchema.safeParse(await this.json(attribute));
    if (!model.success) throw new DittoError('protected');
    return { origin: this.root, id, tag: attribute.headers.get('etag'), model: model.data };
  }
  // Updating one dedicated attribute preserves other attributes, features and policy.
  // No code path can write to a signal binding, an equipment command or a policy.
  async publish(remote: RemoteDrawing, model: Blueprint, policyId: string) {
    if (remote.origin !== this.root) throw new DittoError('conflict');
    if (!blueprintSchema.safeParse(model).success) throw new DittoError('response');
    if (remote.model) {
      if (!remote.tag || !/^"[^"]+"$/.test(remote.tag)) throw new DittoError('unknownVersion');
      await this.call(remote.id, {
        path: '/attributes/openegizStudio',
        body: model,
        condition: { 'If-Match': remote.tag, condition: 'eq(attributes/kind,"' + modelType + '")' },
      });
    } else {
      await this.call(remote.id, {
        body: {
          policyId: checkId(policyId),
          attributes: { _isType: false, name: model.name, kind: modelType, openegizStudio: model },
        },
        condition: { 'If-None-Match': '*' },
      });
    }
    const after = await this.inspect(remote.id);
    if (JSON.stringify(after.model) !== JSON.stringify(blueprintSchema.parse(model)))
      throw new DittoError('readback');
    return after;
  }
  async readThing(id: string) {
    const obj = await this.json(await this.call(id));
    const parsed = thingSchema.safeParse(obj);
    if (!parsed.success || parsed.data.thingId !== id) throw new DittoError('response');
    return parsed.data;
  }
  async readInputs(model: Blueprint) {
    const selected = model.blocks.filter((b) => b.kind === 'input' && b.thingId && b.feature);
    const snapshots = new Map<string, Thing>();
    const deltas: Reading[] = [];
    for (const block of selected) {
      if (!snapshots.has(block.thingId)) snapshots.set(block.thingId, await this.readThing(block.thingId));
      const signal = readSignal(snapshots.get(block.thingId)!, block);
      deltas.push({ id: block.id, from: block.value, ...signal });
    }
    return deltas;
  }
}

const thingSchema = z.object({
  thingId: z.string().max(180).regex(identifier),
  attributes: z
    .object({ name: z.string().optional(), kind: z.string().optional(), _parents: z.unknown().optional() })
    .nullish(),
  features: z.record(z.string(), z.unknown()).nullish(),
});
export type Thing = z.infer<typeof thingSchema>;
type Reading = { id: string; from: number; value: number; unit: string };
const measurement = z.object({
  properties: z.object({ value: z.number().min(-1e12).max(1e12), unit: z.string().max(24).optional() }),
});
export function readSignal(thing: Thing, block: Block) {
  const signal = measurement.safeParse(thing.features?.[block.feature]);
  if (!signal.success) throw new DittoError('measurement');
  const { value, unit } = signal.data.properties;
  if (block.unit && block.unit !== unit) throw new DittoError('unit');
  return { value, unit: unit ?? '' };
}
export function parseThings(input: unknown): Thing[] {
  if (!input || typeof input !== 'object') throw new DittoError('response');
  const items = Array.isArray(input)
    ? input
    : 'thingId' in input
      ? [input]
      : Object.entries(input).map(([thingId, value]) =>
          typeof value === 'object' && value ? { ...value, thingId } : null,
        );
  const result = z.array(thingSchema).min(1).max(100).safeParse(items);
  if (!result.success || new Set(result.data.map((item) => item.thingId)).size !== result.data.length)
    throw new DittoError('response');
  return result.data;
}
export function numericFeatures(thing: Thing) {
  return Object.entries(thing.features ?? {}).flatMap(([feature, data]) => {
    const reading = measurement.safeParse(data);
    if (!labelSchema.safeParse(feature).success || feature.length > 100 || !reading.success) return [];
    return [{ feature, value: reading.data.properties.value, unit: reading.data.properties.unit ?? '' }];
  });
}
export function applyReadings(doc: Blueprint, readings: Reading[]): Blueprint {
  const indexed = new Map(readings.map((r) => [r.id, r]));
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      const r = indexed.get(b.id);
      return r && b.kind === 'input' ? { ...b, value: r.value, unit: r.unit } : b;
    }),
  };
}
