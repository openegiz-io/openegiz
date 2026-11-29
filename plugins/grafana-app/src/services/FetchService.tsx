import { getBackendSrv } from "@grafana/runtime";
import { lastValueFrom } from "rxjs";

const PLUGIN_ID = 'ertis-opentwins-app';

const SHARED_PROXY = `api/plugin-proxy/${PLUGIN_ID}`;

export interface ProxySettings {
    authMode?: string;
    identityDatasourceUid?: string;
}

export let PROXY_EXTENDED_URL = `${SHARED_PROXY}/extended/api`;
export let PROXY_DITTO_URL = `${SHARED_PROXY}/ditto/api/2`;
export let PROXY_DEVOPS_URL = `${SHARED_PROXY}/dittodevops/api/2`;

export function configureProxyRoutes(jsonData?: ProxySettings) {
    if (jsonData?.authMode === 'oidc') {
        const uid = encodeURIComponent(jsonData.identityDatasourceUid || 'openegiz-identity');
        const resources = `api/datasources/uid/${uid}/resources`;
        PROXY_EXTENDED_URL = `${resources}/extended/api`;
        PROXY_DITTO_URL = `${resources}/ditto/api/2`;
        PROXY_DEVOPS_URL = `${resources}/devops/api/2`;
    } else {
        PROXY_EXTENDED_URL = `${SHARED_PROXY}/extended/api`;
        PROXY_DITTO_URL = `${SHARED_PROXY}/ditto/api/2`;
        PROXY_DEVOPS_URL = `${SHARED_PROXY}/dittodevops/api/2`;
    }
}

// --- Helper Wrapper ---
export async function fetchFromGrafanaProxy(url: string, options: any) {
    const responseObservable = getBackendSrv().fetch<any>({
        url: url,
        showErrorAlert: false,
        ...options
    });
    const result = await lastValueFrom(responseObservable);
    return result.data;
}
