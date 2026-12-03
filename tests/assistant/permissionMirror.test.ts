import { describe, expect, it } from 'vitest';
import {
  buildPermissionMirror,
  MAX_PERMISSION_CACHE_TTL_MS,
  PermissionMirrorCache,
} from '../../src/assistant/auth/permissionMirror';
import type { AssistantContextData } from '../../src/assistant/auth/permissionMirror';

function makeContext(overrides: Partial<AssistantContextData['user']> = {}): AssistantContextData {
  return {
    business: {
      id: 'biz-1',
      name: 'Testing Co',
      ownerId: 'owner-1',
      isActive: true,
      allocatedModules: ['sales', 'inventory', 'ai_assistant'],
    },
    subscription: {
      status: 'ACTIVE',
      expiresAt: '2026-12-31T00:00:00.000Z',
      isActive: true,
    },
    user: {
      id: 'user-2',
      isOwner: false,
      role: { id: 'r-1', name: 'Member' },
      permissions: [],
      ...overrides,
    },
  };
}

describe('PermissionMirror (strict checkPermission.js mirror)', () => {
  it('grants full access to Owner even when permissions array is empty', () => {
    const mirror = buildPermissionMirror(
      makeContext({ id: 'owner-1', isOwner: true, permissions: [] }),
    );
    expect(mirror.isFullAccess()).toBe(true);
    expect(mirror.can('Products', 'read')).toBe(true);
    expect(mirror.can('purchase', 'read')).toBe(true);
    expect(mirror.can('anything', 'delete')).toBe(true);
  });

  it('grants full access to Admin, SUPER_ADMIN, and Owner roles', () => {
    for (const roleName of ['Admin', 'SUPER_ADMIN', 'Owner']) {
      const mirror = buildPermissionMirror(
        makeContext({ role: { id: 'r-admin', name: roleName }, permissions: [] }),
      );
      expect(mirror.isFullAccess()).toBe(true);
      expect(mirror.can('invoice', 'read')).toBe(true);
    }

    const managerMirror = buildPermissionMirror(
      makeContext({ role: { id: 'r-mgr', name: 'Manager' }, permissions: ['customer:read'] }),
    );
    expect(managerMirror.isFullAccess()).toBe(false);
    expect(managerMirror.can('customer', 'read')).toBe(true);
    expect(managerMirror.can('invoice', 'read')).toBe(false);
  });

  it('enforces Viewer (read-only), single-module, and zero-permission users strictly', () => {
    const viewer = buildPermissionMirror(
      makeContext({
        role: { id: 'r-view', name: 'Viewer' },
        permissions: ['customer:read', 'invoice:view'],
      }),
    );
    expect(viewer.can('customer', 'read')).toBe(true);
    expect(viewer.can('invoice', 'read')).toBe(true);
    expect(viewer.can('customer', 'create')).toBe(false);
    expect(viewer.formatDeniedMessage('Products', 'read')).toBe('You need Products:read');

    const oneModule = buildPermissionMirror(makeContext({ permissions: ['customer:read'] }));
    expect(oneModule.can('customer', 'read')).toBe(true);
    expect(oneModule.can('vendor', 'read')).toBe(false);

    const zeroPerm = buildPermissionMirror(makeContext({ permissions: [] }));
    expect(zeroPerm.can('customer', 'read')).toBe(false);
    expect(zeroPerm.getAllowedPairs()).toEqual([]);
  });

  it('matches case-insensitive singular/plural (Products <-> product) and user aliases, but NOT Sales Order vs sales_order', () => {
    const mirror = buildPermissionMirror(
      makeContext({
        permissions: ['Products:read', 'Sales Order:read', 'user_management:view'],
      }),
    );

    expect(mirror.can('product', 'read')).toBe(true);
    expect(mirror.can('Products', 'read')).toBe(true);
    expect(mirror.can('user', 'read')).toBe(true);

    // Space vs underscore is NOT aliased in checkPermission.js
    expect(mirror.can('sales_order', 'read')).toBe(false);
    expect(mirror.can('Sales Order', 'read')).toBe(true);
  });

  it('mirrors checkPermission.js action aliases exactly (view<->read, edit<->update, create/add->write)', () => {
    const mirror = buildPermissionMirror(
      makeContext({
        permissions: ['customer:view', 'invoice:edit', 'quotation:add'],
      }),
    );

    expect(mirror.can('customer', 'read')).toBe(true);
    expect(mirror.can('invoice', 'update')).toBe(true);
    expect(mirror.can('quotation', 'create')).toBe(true);
    expect(mirror.can('customer', 'delete')).toBe(false);
  });

  it('caches non-owner permissions up to 60s max and never caches Owner status or entitlement', () => {
    let now = 1_000_000;
    const cache = new PermissionMirrorCache({ ttlMs: 120_000, nowFn: () => now });

    const initial = makeContext({ permissions: ['customer:read'] });
    expect(cache.resolve(initial).can('customer', 'read')).toBe(true);

    // Within 60s window, cached permissions can be reused when explicitly requested
    now += MAX_PERMISSION_CACHE_TTL_MS - 1_000;
    const changed = makeContext({ permissions: [] });
    expect(cache.resolve(changed, { useCachedPermissions: true }).can('customer', 'read')).toBe(
      true,
    );

    // Even if cache was requested, Owner status is never cached as non-owner
    const ownerCtx = makeContext({ isOwner: true, permissions: [] });
    expect(cache.resolve(ownerCtx, { useCachedPermissions: true }).isFullAccess()).toBe(true);

    // Past 60s ceiling (enforced even though 120_000 was passed) cache must expire
    now += 2_000;
    expect(cache.resolve(changed, { useCachedPermissions: true }).can('customer', 'read')).toBe(
      false,
    );
  });
});
