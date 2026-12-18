import compression from 'compression';
import cors, { type CorsOptions } from 'cors';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import mongoSanitize from 'express-mongo-sanitize';
import swaggerUi from 'swagger-ui-express';
import type { RuntimeConfig } from './config/env.js';
import { swaggerDocs } from './config/swagger.js';
import { createRoutes } from './routes/index.js';
import type { EmailService } from './services/emailService.js';
import type { IdentityAccountService } from './services/identityAccountService.js';
import { createHealthRouter, type ReadinessProbe } from './routes/healthRoutes.js';
import { AppError } from './utils/AppError.js';

interface CreateAppOptions {
  identityAccountService?: IdentityAccountService;
  ownerSetupEmail?: EmailService;
  config: RuntimeConfig;
  isReady?: ReadinessProbe;
}

interface OperationalError extends Error {
  statusCode?: number;
  status?: 'fail' | 'error';
  isOperational?: boolean;
}

const sensitiveAuthPaths = new Set(['/login', '/refresh', '/register', '/forgot-password', '/reset-password', '/inspect-action', '/verify-email', '/email', '/email/resend', '/accept-invitation']);

export const createAuthRateLimiter = () => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (request) => !sensitiveAuthPaths.has(request.path),
  handler: (_request, response, _next, options) => {
    response.setHeader('X-EkaVio-Rate-Limit-Scope', 'auth');
    response.status(options.statusCode).send(options.message);
  },
  message: {
    status: 'fail',
    message: 'Too many authentication attempts from this IP, please try again later',
  },
});

const createOriginPolicy = (allowedOrigins: string[]): CorsOptions['origin'] => {
  return (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new AppError('Origin is not allowed by CORS policy', 403));
  };
};

/**
 * express-mongo-sanitize 2.x assigns request.query, but Express 5 exposes it
 * through a getter. Sanitize the existing objects in place and shadow the
 * query getter with the reviewed, sanitized value for downstream handlers.
 */
export const sanitizeMongoInputs = (
  request: Request,
  _response: Response,
  next: NextFunction,
): void => {
  for (const target of [request.body, request.params, request.headers]) {
    if (target && typeof target === 'object') mongoSanitize.sanitize(target);
  }

  const query = request.query;
  mongoSanitize.sanitize(query);
  Object.defineProperty(request, 'query', {
    configurable: true,
    enumerable: true,
    value: query,
  });
  next();
};

export const createApp = ({
  config,
  isReady = async () => ({
    postgresql: false,
  }),
  identityAccountService,
  ownerSetupEmail,
}: CreateAppOptions) => {
  const app = express();
  app.set('trust proxy', config.trustProxyHops);

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response, _next, options) => {
      response.setHeader('X-EkaVio-Rate-Limit-Scope', 'api');
      response.status(options.statusCode).send(options.message);
    },
    message: {
      status: 'fail',
      message: 'Too many requests from this IP, please try again after 15 minutes',
    },
  });
  const authLimiter = createAuthRateLimiter();

  app.use((_request, response, next) => {
    response.locals.requestId = randomUUID();
    response.setHeader('x-request-id', response.locals.requestId as string);
    next();
  });
  app.use(helmet());
  app.use((_request, response, next) => {
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(compression());
  app.use(cors({
    origin: createOriginPolicy(config.httpAllowedOrigins),
    credentials: true,
    exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'X-EkaVio-Rate-Limit-Scope'],
  }));
  app.use(express.json());

  app.use('/health', createHealthRouter(isReady));
  app.use(sanitizeMongoInputs);
  app.use('/api/auth', authLimiter);
  app.use('/api', apiLimiter, createRoutes(identityAccountService ? () => identityAccountService : undefined, ownerSetupEmail));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs));

  app.get('/', (_request: Request, response: Response) => {
    response.send('Ekavio API is running');
  });

  app.use(
    (
      error: OperationalError,
      request: Request,
      response: Response,
      _next: NextFunction,
    ) => {
      const statusCode = error.statusCode ?? 500;
      console.error('Request failed', {
        requestId: response.locals.requestId,
        method: request.method,
        path: request.path,
        statusCode,
        errorType: error.name,
        operational: Boolean(error instanceof AppError || error.isOperational),
      });

      if (error instanceof AppError || error.isOperational) {
        response.status(error.statusCode ?? 400).json({
          status: error.status ?? 'fail',
          message: error.message,
        });
        return;
      }

      const status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';

      response.status(statusCode).json({
        status: error.status ?? status,
        message: 'Internal Server Error',
      });
    },
  );

  return app;
};
