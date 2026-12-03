import type { NextFunction, Request, Response } from 'express';
import type { AssistantContextData } from '../auth/permissionMirror';
import { ASSISTANT_UNAVAILABLE_MESSAGE } from './authMiddleware';

export interface EntitlementOptions {
  /**
   * Optional Layer 2 per-user entitlement hook (implemented in Step 3 using AssistantAccess).
   * Returning `false` denies access with 403.
   */
  layer2Check?: (context: AssistantContextData, req: Request) => Promise<boolean>;
}

export function isBusinessAssistantEnabled(context: AssistantContextData): boolean {
  return Boolean(
    context.business.isActive &&
    context.subscription.isActive &&
    Array.isArray(context.business.allocatedModules) &&
    context.business.allocatedModules.includes('ai_assistant'),
  );
}

/**
 * Reusable Layer 1 entitlement guard (plus Step 3 Layer 2 hook).
 * Expects `createAssistantAuthMiddleware` to have already attached fresh `req.assistantContext`.
 */
export function createEntitlementMiddleware(options: EntitlementOptions = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const context = req.assistantContext;
    if (!context) {
      res.status(401).json({
        success: false,
        code: 'SESSION_REQUIRED',
        message: 'Authentication required.',
      });
      return;
    }

    if (!context.business.isActive) {
      res.status(403).json({
        success: false,
        code: 'BUSINESS_INACTIVE',
        message: 'Business is inactive.',
      });
      return;
    }

    if (!context.subscription.isActive) {
      res.status(403).json({
        success: false,
        code: 'SUBSCRIPTION_INACTIVE',
        message: 'Business subscription is not active.',
      });
      return;
    }

    if (
      !Array.isArray(context.business.allocatedModules) ||
      !context.business.allocatedModules.includes('ai_assistant')
    ) {
      res.status(403).json({
        success: false,
        code: 'ASSISTANT_NOT_ENABLED',
        message: 'AI Assistant is not enabled for this business.',
      });
      return;
    }

    if (options.layer2Check) {
      const allowedByLayer2 = await options.layer2Check(context, req);
      if (!allowedByLayer2) {
        res.status(403).json({
          success: false,
          code: 'ASSISTANT_UNAVAILABLE',
          message: ASSISTANT_UNAVAILABLE_MESSAGE,
        });
        return;
      }
    }

    next();
  };
}
