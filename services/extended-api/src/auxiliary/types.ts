export interface RequestResponse {
    status: number;
    message: any;
}

export type Iso23247OmeCategory =
    | 'personnel'
    | 'equipment'
    | 'material'
    | 'process'
    | 'facility'
    | 'environment'
    | 'product'
    | 'supporting_document';

export type Iso23247LifecycleStage = 'DTP' | 'DTI';

export interface Iso23247Relationship {
    type: string;
    targetId: string;
    metadata?: Record<string, any>;
}

export interface Iso23247Profile {
    omeCategory: Iso23247OmeCategory;
    lifecycleStage: Iso23247LifecycleStage;
    globalId: string;
    relationships?: Iso23247Relationship[];
}

export interface DittoThing {
    thingId?: string;
    policyId?: string;
    definition?: string;
    _modified?: string;
    attributes?: Attributes;
    features?: Features;
}

export interface Attributes {
    iso23247?: Iso23247Profile;
    [key: string]: any;
}

export interface Features {
    [key: string]: {
        definition?: string;
        properties?: any;
        desiredProperties?: any;
    };
}

export interface TypeParentAttribute {
    [key: string]: number;
}
