import type { EmailService } from '../services/emailService.js';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { publicCommercialHandlers } from '../controllers/publicCommercialController.js';
import { validateRequest } from '../middlewares/validateRequest.js';
import {
  publicAccessRequestSchema,
  publicQuoteSchema,
} from '../schemas/publicCommercialSchemas.js';
import { manualCommercialHandlers } from '../controllers/manualCommercialController.js';
import {
  completeOnboardingSchema,
  inspectOnboardingSchema,
  inspectOwnerMailboxSchema,
} from '../schemas/manualCommercialSchemas.js';

export const createAccessRequestRateLimiter = ({
  limit = 5,
  windowMs = 15 * 60 * 1000,
}: { limit?: number; windowMs?: number } = {}) => rateLimit({
  windowMs,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'fail',
    message: 'Too many access requests from this IP, please try again later',
  },
});

export const createPublicRoutes = (email?: EmailService) => {
const router = Router();
const accessRequestLimiter = createAccessRequestRateLimiter();
const onboardingLimiter = createAccessRequestRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });

router.get('/commercial/catalogue', publicCommercialHandlers.getCatalogue);
router.post(
  '/commercial/quote',
  validateRequest(publicQuoteSchema),
  publicCommercialHandlers.previewQuote,
);
router.post(
  '/access-requests',
  accessRequestLimiter,
  validateRequest(publicAccessRequestSchema),
  publicCommercialHandlers.submitRequest,
);
router.use('/onboarding', (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  next();
});
router.post('/onboarding/request-mailbox', onboardingLimiter, validateRequest(inspectOnboardingSchema),
  (request, response) => manualCommercialHandlers.requestMailboxSetup(request, response, email));
router.post('/onboarding/inspect-mailbox', onboardingLimiter, validateRequest(inspectOwnerMailboxSchema),
  manualCommercialHandlers.inspectOwnerMailbox);
router.post(
  '/onboarding/inspect',
  onboardingLimiter,
  validateRequest(inspectOnboardingSchema),
  manualCommercialHandlers.inspectOnboarding,
);
router.post(
  '/onboarding/complete',
  onboardingLimiter,
  validateRequest(completeOnboardingSchema),
  manualCommercialHandlers.completeOnboarding,
);

return router;
};
