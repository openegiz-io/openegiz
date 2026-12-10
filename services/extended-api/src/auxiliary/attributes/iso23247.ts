/**
 * Opt-in ISO 23247 Twin Profile validation for `attributes.iso23247` (ADR-0012).
 *
 * Twins and Twin Types without `attributes.iso23247` are completely unaffected.
 * When `attributes.iso23247` is supplied, its required metadata and optional
 * typed relationships are validated before forwarding writes to Eclipse Ditto.
 */
import { DittoThing, Iso23247LifecycleStage, Iso23247OmeCategory, RequestResponse } from '../types';

export const ISO_23247_OME_CATEGORIES: readonly Iso23247OmeCategory[] = [
    'personnel',
    'equipment',
    'material',
    'process',
    'facility',
    'environment',
    'product',
    'supporting_document',
] as const;

export const ISO_23247_LIFECYCLE_STAGES: readonly Iso23247LifecycleStage[] = ['DTP', 'DTI'] as const;

const OME_CATEGORY_SET = new Set<string>(ISO_23247_OME_CATEGORIES);
const LIFECYCLE_STAGE_SET = new Set<string>(ISO_23247_LIFECYCLE_STAGES);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URN_RE = /^urn:[a-z0-9][a-z0-9-]{0,31}:[^\s]+$/i;
const HIERARCHICAL_URI_RE = /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#]+[^\s]*$/i;
const OPAQUE_URI_RE = /^[a-z][a-z0-9+.-]*:[^\s]+$/i;

export interface Iso23247ValidationIssue {
    field: string;
    message: string;
}

const isPlainObject = (value: unknown): value is Record<string, any> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validates URI, URN, or UUID syntax for `attributes.iso23247.globalId`.
 */
export const isValidGlobalId = (value: unknown): boolean => {
    if (typeof value !== 'string') {
        return false;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed !== value || /\s/.test(trimmed)) {
        return false;
    }
    if (UUID_RE.test(trimmed)) {
        return true;
    }
    if (/^urn:/i.test(trimmed)) {
        return URN_RE.test(trimmed);
    }
    if (trimmed.includes('://')) {
        return HIERARCHICAL_URI_RE.test(trimmed);
    }
    return OPAQUE_URI_RE.test(trimmed);
};

export const validateIso23247Profile = (profile: unknown): Iso23247ValidationIssue[] => {
    const issues: Iso23247ValidationIssue[] = [];

    if (!isPlainObject(profile)) {
        return [{ field: 'attributes.iso23247', message: 'must be a plain object' }];
    }

    if (typeof profile.omeCategory !== 'string' || !OME_CATEGORY_SET.has(profile.omeCategory)) {
        issues.push({
            field: 'attributes.iso23247.omeCategory',
            message: `must be one of: ${ISO_23247_OME_CATEGORIES.join(', ')}`,
        });
    }

    if (typeof profile.lifecycleStage !== 'string' || !LIFECYCLE_STAGE_SET.has(profile.lifecycleStage)) {
        issues.push({
            field: 'attributes.iso23247.lifecycleStage',
            message: `must be one of: ${ISO_23247_LIFECYCLE_STAGES.join(', ')}`,
        });
    }

    if (!isValidGlobalId(profile.globalId)) {
        issues.push({
            field: 'attributes.iso23247.globalId',
            message: 'must be a non-empty string conforming to URI, URN, or UUID syntax',
        });
    }

    if (profile.relationships !== undefined) {
        if (!Array.isArray(profile.relationships)) {
            issues.push({
                field: 'attributes.iso23247.relationships',
                message: 'must be an array of relationship objects',
            });
        } else {
            profile.relationships.forEach((rel, index) => {
                const base = `attributes.iso23247.relationships[${index}]`;
                if (!isPlainObject(rel)) {
                    issues.push({ field: base, message: 'must be a plain object' });
                    return;
                }
                if (typeof rel.type !== 'string' || rel.type.trim().length === 0) {
                    issues.push({ field: `${base}.type`, message: 'must be a non-empty string' });
                }
                if (typeof rel.targetId !== 'string' || rel.targetId.trim().length === 0) {
                    issues.push({ field: `${base}.targetId`, message: 'must be a non-empty string' });
                }
                if (rel.metadata !== undefined && !isPlainObject(rel.metadata)) {
                    issues.push({ field: `${base}.metadata`, message: 'must be a plain object when provided' });
                }
            });
        }
    }

    return issues;
};

const mergePatchProfile = (existing: unknown, patch: Record<string, any>): Record<string, any> => {
    const merged: Record<string, any> = isPlainObject(existing) ? { ...existing } : {};
    for (const [key, value] of Object.entries(patch)) {
        if (value === null) {
            delete merged[key];
        } else {
            merged[key] = value;
        }
    }
    return merged;
};

/**
 * Validates `body.attributes.iso23247` if present. Returns a 400 RequestResponse
 * when invalid, or `undefined` when valid or omitted.
 */
export const validateThingIso23247Attribute = (
    body: DittoThing | undefined,
    options?: { allowNullDelete?: boolean; existingProfile?: unknown }
): RequestResponse | undefined => {
    if (!body || !isPlainObject(body.attributes)) {
        return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(body.attributes, 'iso23247')) {
        return undefined;
    }
    const rawProfile = body.attributes.iso23247;
    if (rawProfile === undefined) {
        return undefined;
    }
    if (options?.allowNullDelete && rawProfile === null) {
        return undefined;
    }

    const candidate =
        options?.existingProfile !== undefined && isPlainObject(rawProfile)
            ? mergePatchProfile(options.existingProfile, rawProfile)
            : rawProfile;

    const issues = validateIso23247Profile(candidate);
    if (issues.length === 0) {
        return undefined;
    }

    return {
        status: 400,
        message: {
            error: 'Invalid ISO 23247 Twin Profile in attributes.iso23247',
            details: issues,
        },
    };
};
