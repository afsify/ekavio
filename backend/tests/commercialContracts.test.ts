import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express from 'express';
import type { NextFunction, Response } from 'express';
import { MODULES } from '../src/commercial/catalogue.js';
import {
  createAuthenticate,
  requirePermission,
  requirePlatformOperator,
  type AuthenticatedRequest,
} from '../src/middlewares/authMiddleware.js';
import { createRequireEntitlement } from '../src/middlewares/tenantMiddleware.js';
import { permissions, permissionsForRole } from '../src/services/authorizationPolicy.js';
import type { AuthorizationContext } from '../src/services/requestContextService.js';
import { AppError } from '../src/utils/AppError.js';

const context = (
  values: Partial<AuthorizationContext> = {},
): AuthorizationContext => ({
  userId: 'user-a',
  sessionId: 'session-a',
  organizationId: 'org-a',
  membershipId: 'membership-a',
  role: 'admin',
  permissions: permissionsForRole('admin'),
  platformOperator: false,
  branchId: 'branch-a',
  ...values,
});

const attachContext = (authorization: AuthorizationContext) => (
  request: AuthenticatedRequest,
  _response: Response,
  next: NextFunction,
) => {
  request.auth = authorization;
  next();
};

const startServer = async (testContext: TestContext, app: express.Express): Promise<string> => {
  const server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  testContext.after(
    () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  );
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
};

test('requireEntitlement permits an entitled organization', async (testContext) => {
  const app = express();
  app.use(attachContext(context()));
  app.get(
    '/queue',
    createRequireEntitlement({
      async getEffective() {
        return { modules: [{ key: MODULES.QUEUE, enabled: true }] };
      },
    })(MODULES.QUEUE),
    (_request, response) => response.json({ allowed: true }),
  );
  const response = await fetch(`${await startServer(testContext, app)}/queue`);
  assert.equal(response.status, 200);
});

test('requireEntitlement denies a non-entitled organization with a stable error', async (testContext) => {
  const app = express();
  app.use(attachContext(context()));
  app.get(
    '/inventory',
    createRequireEntitlement({ async getEffective() { return { modules: [] }; } })(MODULES.INVENTORY),
    (_request, response) => response.json({ allowed: true }),
  );
  const response = await fetch(`${await startServer(testContext, app)}/inventory`);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: {
      code: 'ENTITLEMENT_REQUIRED',
      message: 'Organization does not have the required commercial entitlement',
      module: 'inventory',
    },
  });
});

test('permission and entitlement checks remain independent', async (testContext) => {
  const entitlementAllows = createRequireEntitlement({
    async getEffective() { return { modules: [{ key: MODULES.QUEUE, enabled: true }] }; },
  })(MODULES.QUEUE);
  const entitlementDenies = createRequireEntitlement({
    async getEffective() { return { modules: [{ key: MODULES.QUEUE, enabled: false }] }; },
  })(MODULES.QUEUE);
  const app = express();
  app.get(
    '/permission-denied',
    attachContext(context({ permissions: [] })),
    requirePermission(permissions.QUEUE_READ),
    entitlementAllows,
    (_request, response) => response.sendStatus(204),
  );
  app.get(
    '/entitlement-denied',
    attachContext(context()),
    requirePermission(permissions.QUEUE_READ),
    entitlementDenies,
    (_request, response) => response.sendStatus(204),
  );
  const baseUrl = await startServer(testContext, app);
  assert.equal((await fetch(`${baseUrl}/permission-denied`)).status, 403);
  const entitlementResponse = await fetch(`${baseUrl}/entitlement-denied`);
  assert.equal(entitlementResponse.status, 403);
  assert.equal((await entitlementResponse.json() as { error: { code: string } }).error.code, 'ENTITLEMENT_REQUIRED');
});

test('organization A cannot select organization B to read commercial state', async (testContext) => {
  const authenticate = createAuthenticate({
    verifyAccessToken: () => ({
      userId: 'user-a',
      defaultOrganizationId: 'org-a',
      sessionId: 'session-a',
    }),
    async resolveContext(claims, selection) {
      if (selection?.organizationId === 'org-b') {
        throw new AppError('Access denied to this organization', 403);
      }
      return context({
        userId: claims.userId,
        sessionId: claims.sessionId,
        organizationId: selection?.organizationId ?? claims.defaultOrganizationId,
      });
    },
  });
  const app = express();
  app.get('/billing/subscription', authenticate, (_request, response) => {
    response.json({ organizationId: 'org-a' });
  });
  const response = await fetch(`${await startServer(testContext, app)}/billing/subscription`, {
    headers: { authorization: 'Bearer token', 'x-tenant-id': 'org-b' },
  });
  assert.equal(response.status, 403);
});

test('tenant admin cannot change subscriptions or grant modules for itself or another organization', async (testContext) => {
  let mutations = 0;
  const app = express();
  app.use(express.json(), attachContext(context({ platformOperator: false })));
  app.put(
    '/billing/operator/organizations/:organizationId/subscription',
    requirePlatformOperator,
    (_request, response) => {
      mutations += 1;
      response.sendStatus(204);
    },
  );
  app.put(
    '/billing/operator/organizations/:organizationId/entitlements/:moduleKey',
    requirePlatformOperator,
    (_request, response) => {
      mutations += 1;
      response.sendStatus(204);
    },
  );
  const baseUrl = await startServer(testContext, app);
  for (const organizationId of ['org-a', 'org-b']) {
    for (const path of ['subscription', 'entitlements/ledger']) {
      const response = await fetch(
        `${baseUrl}/billing/operator/organizations/${organizationId}/${path}`,
        { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' },
      );
      assert.equal(response.status, 403);
    }
  }
  assert.equal(mutations, 0);
});

test('platform operator can reach the intended manual pilot mutation boundary', async (testContext) => {
  let target = '';
  const app = express();
  app.use(attachContext(context({ platformOperator: true })));
  app.put(
    '/billing/operator/organizations/:organizationId/entitlements/:moduleKey',
    requirePlatformOperator,
    (request, response) => {
      target = `${request.params.organizationId}:${request.params.moduleKey}`;
      response.json({ source: 'pilot' });
    },
  );
  const response = await fetch(
    `${await startServer(testContext, app)}/billing/operator/organizations/org-b/entitlements/ledger`,
    { method: 'PUT' },
  );
  assert.equal(response.status, 200);
  assert.equal(target, 'org-b:ledger');
});

const repositoryRoot = path.resolve(import.meta.dirname, '../..');
const source = (relativePath: string) => readFile(path.join(repositoryRoot, relativePath), 'utf8');

test('public commercial intake and manual payments do not restore fake checkout or fabricated invoices', async () => {
  const [routes, controller, billingPage, publicPricing, hero] = await Promise.all([
    source('backend/src/routes/billingRoutes.ts'),
    source('backend/src/controllers/billingController.ts'),
    source('frontend/src/pages/Billing/BillingPage.tsx'),
    source('frontend/src/pages/Landing/PricingSection.tsx'),
    source('frontend/src/pages/Landing/HeroSection.tsx'),
  ]);
  for (const contents of [routes, controller, billingPage, publicPricing]) {
    assert.doesNotMatch(
      contents,
      /create-order|mockInvoices|order_|Pro Tier|Enterprise|Starter|Growth|₹999|₹1,999/,
    );
  }
  assert.match(billingPage, /Manual payment history/);
  assert.match(billingPage, /not statutory tax invoices/);
  assert.match(publicPricing, /\/public\/commercial\/catalogue/);
  assert.match(publicPricing, /Contact for pricing/);
  assert.match(publicPricing, /Request Access/);
  assert.doesNotMatch(publicPricing, /Buy Now|Pay Now|Subscribe Now/);
  assert.doesNotMatch(hero, /Start Free Trial|\/register/);
});

test('frontend commercial intake uses server quotes and platform-operator UI guards', async () => {
  const [pricing, operatorPage, activationPanel, app, sidebar, store] = await Promise.all([
    source('frontend/src/pages/Landing/PricingSection.tsx'),
    source('frontend/src/pages/Commercial/CommercialRequestsPage.tsx'),
    source('frontend/src/pages/Commercial/CommercialActivationPanel.tsx'),
    source('frontend/src/App.tsx'),
    source('frontend/src/components/layout/navigation.ts'),
    source('frontend/src/store/useAppStore.ts'),
  ]);
  assert.match(pricing, /\/public\/commercial\/quote/);
  assert.match(pricing, /\/public\/access-requests/);
  assert.doesNotMatch(pricing, /subtotalMinor:/);
  assert.match(operatorPage, /\/billing\/operator\/access-requests/);
  assert.match(operatorPage, /CommercialActivationPanel/);
  assert.match(activationPanel, /Finalize commercial agreement/);
  assert.match(activationPanel, /\/billing\/operator\/agreements/);
  assert.match(app, /PlatformOperatorGuard/);
  assert.match(sidebar, /name: 'Commercial Intake'[^\n]*operator: true/);
  assert.match(sidebar, /!item\.operator \|\| operator/);
  assert.match(store, /isPlatformOperator: payload\.platformOperator === true/);
  assert.doesNotMatch(`${pricing}\n${operatorPage}\n${activationPanel}`, /setEntitlements|upsertEntitlement|updateSubscription/);
});

test('frontend consumes canonical backend entitlement state without local activation', async () => {
  const [store, app, dashboard, sidebar] = await Promise.all([
    source('frontend/src/store/useAppStore.ts'),
    source('frontend/src/App.tsx'),
    source('frontend/src/pages/Dashboard.tsx'),
    source('frontend/src/components/layout/navigation.ts'),
  ]);
  assert.match(store, /entitlements: payload\.entitlements/);
  assert.match(store, /client\.get<\{ data: EffectiveEntitlements \}>\('\/billing\/subscription',\{signal\}\)/);
  assert.match(store, /response\.data\.data\.organizationId !== organizationId/);
  assert.match(store, /signal\?\.aborted\|\|authority!==JSON\.stringify/);
  assert.doesNotMatch(store, /setEntitlements:/);
  assert.match(app, /ModuleGuard module=\{MODULES\.LEDGER\}/);
  assert.match(sidebar, /hasEntitlement\(entitlements, item\.module\)/);
  assert.doesNotMatch(`${store}\n${app}\n${dashboard}\n${sidebar}`, /activeModules|subscribedModules|digital-khata/);
  assert.doesNotMatch(dashboard, /setSubscribed|Subscribe Now|Module activated/);
});

test('manual renewal lifecycle keeps mutation operator-only and billing read-only for tenants', async () => {
  const [
    routes,
    controller,
    repository,
    runtime,
    operatorPage,
    billingPage,
    app,
    sidebar,
  ] = await Promise.all([
    source('backend/src/routes/billingRoutes.ts'),
    source('backend/src/controllers/commercialRenewalController.ts'),
    source('backend/src/postgres/commercialRenewalRepository.ts'),
    source('backend/src/persistence/runtimePersistence.ts'),
    source('frontend/src/pages/Commercial/CommercialRenewalsPage.tsx'),
    source('frontend/src/pages/Billing/BillingPage.tsx'),
    source('frontend/src/App.tsx'),
    source('frontend/src/components/layout/navigation.ts'),
  ]);

  for (const path of [
    '/operator/renewals',
    '/operator/subscriptions/:subscriptionId/renewal-preview',
    '/operator/subscriptions/:subscriptionId/renewals',
    '/operator/renewals/:renewalId',
    '/operator/renewals/:renewalId/payments',
    '/operator/renewals/:renewalId/payments/:paymentId/void',
    '/operator/renewals/:renewalId/apply',
    '/operator/renewals/:renewalId/cancel',
  ]) {
    const routeStart = routes.indexOf(`'${path}'`);
    assert.notEqual(routeStart, -1, path);
    assert.match(routes.slice(routeStart, routeStart + 180), /requirePlatformOperator/);
  }
  assert.match(routes, /'\/commercial'[\s\S]*requirePermission\(permissions\.BILLING_READ\)/);
  assert.match(routes, /'\/renewals'[\s\S]*requirePermission\(permissions\.BILLING_READ\)/);
  assert.match(controller, /requireAuthorizationContext/);
  assert.match(repository, /SELECT EXISTS\([\s\S]*FROM users[\s\S]*platform_role = 'operator'/);
  assert.match(runtime, /PostgresCommercialRenewalRepository/);
  assert.doesNotMatch(runtime, /Mongo.*Renewal|Renewal.*Mongo/);

  assert.match(operatorPage, /Record manual renewal payment/);
  assert.match(operatorPage, /Current server list-price preview/);
  assert.match(operatorPage, /<CommercialReview command=\{command\} busy=\{busy\}/);
  assert.match(operatorPage, /review\('Apply renewal',[\s\S]*settlement[\s\S]*true\)/);
  assert.doesNotMatch(operatorPage, /window\.confirm/);
  assert.match(operatorPage, /\/billing\/operator\/renewals/);
  assert.doesNotMatch(operatorPage, /setEntitlements|upsertEntitlement|Pay Now/);
  assert.match(billingPage, /Renewal history/);
  assert.match(billingPage, /\/billing\/renewals/);
  assert.match(billingPage, /does not charge automatically or provide a Pay Now flow/);
  assert.match(app, /path="\/commercial\/renewals"[\s\S]*PlatformOperatorGuard/);
  assert.match(sidebar, /name: 'Renewals'[^\n]*operator: true/);
  assert.match(sidebar, /!item\.operator \|\| operator/);

  const renewalRuntime = `${controller}\n${repository}`;
  assert.doesNotMatch(renewalRuntime, /stripe|razorpay|paypal|webhook|setInterval|node-cron/i);
});

test('manual activation routes preserve operator authorization and body-only public onboarding', async () => {
  const [billingRoutes, publicRoutes, schemas, onboardingPage] = await Promise.all([
    source('backend/src/routes/billingRoutes.ts'),
    source('backend/src/routes/publicRoutes.ts'),
    source('backend/src/schemas/manualCommercialSchemas.ts'),
    source('frontend/src/pages/Onboarding/OnboardingPage.tsx'),
  ]);
  assert.match(billingRoutes, /router\.use\(authenticate\)/);
  assert.ok((billingRoutes.match(/requirePlatformOperator/g) ?? []).length >= 8);
  assert.match(publicRoutes, /post\(\s*'\/onboarding\/inspect'/);
  assert.match(publicRoutes, /post\(\s*'\/onboarding\/request-mailbox'/);
  assert.match(publicRoutes, /post\(\s*'\/onboarding\/inspect-mailbox'/);
  assert.match(schemas, /mailboxToken: onboardingToken/);
  assert.match(publicRoutes, /post\(\s*'\/onboarding\/complete'/);
  assert.doesNotMatch(publicRoutes, /get\(\s*'\/onboarding/);
  assert.match(schemas, /\.strict\(\)/);
  assert.doesNotMatch(schemas, /upiPin|cardNumber|cvv|bankPassword|otp/i);
  assert.match(onboardingPage, /window\.location\.hash/);
  assert.match(onboardingPage, /window\.history\.replaceState/);
  assert.match(onboardingPage, /\/public\/onboarding\/inspect/);
  assert.match(onboardingPage, /\/public\/onboarding\/complete/);
  assert.doesNotMatch(onboardingPage, /localStorage|sessionStorage/);
});

test('manual onboarding provisions canonical commercial state without client entitlement mutation', async () => {
  const [repository, service, migration, activationPanel] = await Promise.all([
    source('backend/src/postgres/manualCommercialRepository.ts'),
    source('backend/src/services/manualCommercialService.ts'),
    source('backend/postgres/migrations/007_manual_commercial_activation.sql'),
    source('frontend/src/pages/Commercial/CommercialActivationPanel.tsx'),
  ]);
  assert.match(repository, /INSERT INTO organizations/);
  assert.match(repository, /INSERT INTO memberships/);
  assert.match(repository, /INSERT INTO subscriptions/);
  assert.match(repository, /status = 'activated'/);
  assert.match(repository, /platform_role/);
  assert.match(service, /randomBytes\(32\)/);
  assert.match(service, /createHash\('sha256'\)/);
  assert.match(migration, /token_hash CHAR\(64\)/);
  assert.match(migration, /manual payment history is append-only/);
  assert.match(activationPanel, /This link is shown once/);
  assert.doesNotMatch(activationPanel, /setEntitlements|upsertEntitlement|updateSubscription/);
});
