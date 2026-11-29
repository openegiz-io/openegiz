import { configureProxyRoutes, PROXY_DEVOPS_URL, PROXY_DITTO_URL, PROXY_EXTENDED_URL } from './FetchService';

jest.mock('@grafana/runtime', () => ({ getBackendSrv: jest.fn() }));

test('switches all resource routes and restores the shared proxy', () => {
  const routes = () => [PROXY_EXTENDED_URL, PROXY_DITTO_URL, PROXY_DEVOPS_URL];
  const shared = [
    'api/plugin-proxy/ertis-opentwins-app/extended/api',
    'api/plugin-proxy/ertis-opentwins-app/ditto/api/2',
    'api/plugin-proxy/ertis-opentwins-app/dittodevops/api/2',
  ];
  const oidc = (uid: string) =>
    ['extended/api', 'ditto/api/2', 'devops/api/2'].map((path) => `api/datasources/uid/${uid}/resources/${path}`);

  expect(routes()).toEqual(shared);
  configureProxyRoutes({ authMode: 'oidc' });
  expect(routes()).toEqual(oidc('openegiz-identity'));
  configureProxyRoutes({ authMode: 'oidc', identityDatasourceUid: 'custom-identity' });
  expect(routes()).toEqual(oidc('custom-identity'));
  configureProxyRoutes();
  expect(routes()).toEqual(shared);
});
