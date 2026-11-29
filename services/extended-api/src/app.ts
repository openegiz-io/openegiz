import express, { Express, NextFunction, Request, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { router } from './router';
import { config } from './config';
import { authMiddleware } from './middleware/auth';
import { buildOpenApiSpec, OPENAPI_VERSION } from './openapi';

export const createApp = (): Express => {
    const app = express();
    const openApiSpec = buildOpenApiSpec();

    // settings
    app.set('port', process.env.PORT || 3001);
    app.set('json spaces', 2);

    // config (body parsers + configurable CORS)
    config(app);

    // unauthenticated liveness/readiness endpoint
    app.get('/health', (_req, res) => {
        res.status(200).json({ status: 'ok', version: OPENAPI_VERSION });
    });

    // Swagger UI + OpenAPI 3.0.3 JSON spec
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
    app.get('/api/v1/openapi.json', (_req, res) => {
        res.status(200).json(openApiSpec);
    });

    // optional authentication (AUTH_ENABLED=true; disabled by default, see src/middleware/auth.ts)
    app.use(authMiddleware);

    // routes (/api/v1/* and legacy /api/*)
    router(app);

    // JSON error handler for unhandled route/middleware errors
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
        const status = typeof err?.status === 'number' ? err.status : 500;
        res.status(status).json({ error: err?.message || 'Internal server error' });
    });

    return app;
};

const app = createApp();

if (require.main === module) {
    app.listen(app.get('port'), function () {
        console.log('Extended API for Eclipse Ditto listening');
    });
}

export default app;
