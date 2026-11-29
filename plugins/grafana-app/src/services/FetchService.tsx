import { getBackendSrv } from "@grafana/runtime";
import { lastValueFrom } from "rxjs";
import { PLUGIN_ID } from "utils/data/consts";

// Base routes for the Grafana plugin proxy
export const PROXY_EXTENDED_URL = `api/plugin-proxy/${PLUGIN_ID}/extended/api`;
export const PROXY_DITTO_URL = `api/plugin-proxy/${PLUGIN_ID}/ditto/api/2`;
export const PROXY_DEVOPS_URL = `api/plugin-proxy/${PLUGIN_ID}/dittodevops/api/2`;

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
