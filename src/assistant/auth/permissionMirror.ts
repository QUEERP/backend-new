import type { AssistantContextResponse } from '../queerp-client';

export type AssistantContextData = AssistantContextResponse['data'];

export interface PermissionPair {
  module: string;
  action: string;
}

export interface PermissionMirror {
  can(moduleName: string, action: string): boolean;
  isFullAccess(): boolean;
  getAllowedPairs(): PermissionPair[];
  formatDeniedMessage(moduleName: string, action: string): string;
}

interface CachedPermissionEntry {
  roleName: string | null;
  rawPermissions: string[];
  expiresAtMs: number;
}

const ADMIN_BYPASS_ROLES = new Set(['Admin', 'SUPER_ADMIN', 'Owner']);
export const MAX_PERMISSION_CACHE_TTL_MS = 60_000;

function expandModuleCandidates(moduleName: string): Set<string> {
  const normalizedMod = String(moduleName || '')
    .trim()
    .toLowerCase();
  if (!normalizedMod) {
    return new Set();
  }
  const singularMod = normalizedMod.endsWith('s') ? normalizedMod.slice(0, -1) : normalizedMod;
  const pluralMod = normalizedMod.endsWith('s') ? normalizedMod : `${normalizedMod}s`;

  return new Set([
    normalizedMod,
    singularMod,
    pluralMod,
    ...(normalizedMod === 'user' || normalizedMod === 'users'
      ? ['user', 'users', 'user_management', 'usermanagement']
      : []),
  ]);
}

function expandActionCandidates(action: string): Set<string> {
  const actionLower = String(action || '')
    .trim()
    .toLowerCase();
  if (!actionLower) {
    return new Set();
  }
  const candidates = new Set<string>([actionLower]);
  if (actionLower === 'view') candidates.add('read');
  if (actionLower === 'read') candidates.add('view');
  if (actionLower === 'edit') candidates.add('update');
  if (actionLower === 'update') candidates.add('edit');
  if (actionLower === 'create') {
    candidates.add('add');
    candidates.add('write');
  }
  if (actionLower === 'add') {
    candidates.add('create');
    candidates.add('write');
  }
  return candidates;
}

function parsePermissionStrings(rawPermissions: string[]): PermissionPair[] {
  const pairs: PermissionPair[] = [];
  for (const entry of rawPermissions) {
    const colonIdx = entry.lastIndexOf(':');
    if (colonIdx <= 0 || colonIdx >= entry.length - 1) {
      continue;
    }
    const module = entry.slice(0, colonIdx).trim();
    const action = entry.slice(colonIdx + 1).trim();
    if (module && action) {
      pairs.push({ module, action });
    }
  }
  return pairs;
}

/**
 * Mirrors QueERP `backend/src/middlewares/checkPermission.js` strictly:
 * - Business owner (`user.isOwner` or `business.ownerId === user.id`) bypasses all checks even with `[]` permissions.
 * - Active membership with role `'Admin'`, `'SUPER_ADMIN'`, or `'Owner'` bypasses all checks.
 * - Case-insensitive module match (`singular`/`plural` + `user*` alias; spaces/underscores NOT bridged).
 * - Case-insensitive action aliases (`view<->read`, `edit<->update`, `create->add,write`, `add->create,write`).
 * - `permissions` array from `assistant-context` is already the union of `RolePermission` and `UserPermission`.
 */
export function buildPermissionMirror(context: AssistantContextData): PermissionMirror {
  const isOwner = Boolean(context.user.isOwner || context.business.ownerId === context.user.id);
  const roleName = context.user.role?.name ?? null;
  const isAdminRole = Boolean(roleName && ADMIN_BYPASS_ROLES.has(roleName));
  const fullAccess = isOwner || isAdminRole;
  const allowedPairs = parsePermissionStrings(context.user.permissions);

  return {
    isFullAccess(): boolean {
      return fullAccess;
    },

    getAllowedPairs(): PermissionPair[] {
      return allowedPairs.map((pair) => ({ ...pair }));
    },

    can(moduleName: string, action: string): boolean {
      if (fullAccess) {
        return true;
      }

      const requiredModCandidates = expandModuleCandidates(moduleName);
      const requiredActionCandidates = expandActionCandidates(action);
      if (requiredModCandidates.size === 0 || requiredActionCandidates.size === 0) {
        return false;
      }

      return allowedPairs.some(
        (pair) =>
          requiredModCandidates.has(pair.module.toLowerCase()) &&
          requiredActionCandidates.has(pair.action.toLowerCase()),
      );
    },

    formatDeniedMessage(moduleName: string, action: string): string {
      return `You need ${moduleName}:${action}`;
    },
  };
}

export class PermissionDeniedError extends Error {
  public readonly status = 403;
  public readonly code = 'PERMISSION_DENIED';
  public readonly moduleName: string;
  public readonly action: string;

  constructor(moduleName: string, action: string, message?: string) {
    super(message ?? `You need ${moduleName}:${action}`);
    this.name = 'PermissionDeniedError';
    this.moduleName = moduleName;
    this.action = action;
  }
}

/**
 * Enforces tool-time module:action permission on a PermissionMirror, throwing a 403 PermissionDeniedError.
 */
export function assertCanUse(mirror: PermissionMirror, moduleName: string, action: string): void {
  if (!mirror.can(moduleName, action)) {
    throw new PermissionDeniedError(
      moduleName,
      action,
      mirror.formatDeniedMessage(moduleName, action),
    );
  }
}

/**
 * Caches ONLY non-Owner role/user permission lists for at most 60 seconds per `(userId, businessId)`.
 * Never caches Owner status or business/subscription entitlement.
 */
export class PermissionMirrorCache {
  private readonly ttlMs: number;
  private readonly nowFn: () => number;
  private readonly entries = new Map<string, CachedPermissionEntry>();

  constructor(options?: { ttlMs?: number; nowFn?: () => number }) {
    const requestedTtl = options?.ttlMs ?? MAX_PERMISSION_CACHE_TTL_MS;
    this.ttlMs = Math.min(Math.max(0, requestedTtl), MAX_PERMISSION_CACHE_TTL_MS);
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  private key(userId: string, businessId: string): string {
    return `${userId}:${businessId}`;
  }

  /**
   * Builds a PermissionMirror using fresh `isOwner`, while optionally reusing cached permission pairs
   * for non-owner users within the 60s TTL (or refreshing cache from fresh `assistant-context`).
   */
  resolve(
    context: AssistantContextData,
    options?: { useCachedPermissions?: boolean },
  ): PermissionMirror {
    const isOwner = Boolean(context.user.isOwner || context.business.ownerId === context.user.id);
    if (isOwner) {
      // Owner status is never cached; empty permissions array for Owner is normal.
      return buildPermissionMirror(context);
    }

    const cacheKey = this.key(context.user.id, context.business.id);
    const now = this.nowFn();

    if (options?.useCachedPermissions) {
      const existing = this.entries.get(cacheKey);
      if (existing && existing.expiresAtMs > now) {
        return buildPermissionMirror({
          ...context,
          user: {
            ...context.user,
            isOwner: false,
            role: existing.roleName
              ? { id: context.user.role?.id ?? '', name: existing.roleName }
              : null,
            permissions: existing.rawPermissions,
          },
        });
      }
    }

    if (this.ttlMs > 0) {
      this.entries.set(cacheKey, {
        roleName: context.user.role?.name ?? null,
        rawPermissions: [...context.user.permissions],
        expiresAtMs: now + this.ttlMs,
      });
    }

    return buildPermissionMirror(context);
  }

  invalidate(userId: string, businessId?: string): void {
    if (businessId) {
      this.entries.delete(this.key(userId, businessId));
      return;
    }
    const prefix = `${userId}:`;
    for (const k of this.entries.keys()) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
