export const PERMISSIONS = {
  DEVICES_READ: 'devices:read',
  DEVICES_MANAGE: 'devices:manage',

  BANCAS_READ: 'bancas:read',
  BANCAS_CREATE: 'bancas:create',
  BANCAS_UPDATE: 'bancas:update',
  BANCAS_DELETE: 'bancas:delete',

  PAYOUTS_READ: 'payouts:read',
  PAYOUTS_MANAGE: 'payouts:manage',

  LIMITS_READ: 'limits:read',
  LIMITS_MANAGE: 'limits:manage',

  TICKETS_READ: 'tickets:read',
  TICKETS_CREATE: 'tickets:create',
  TICKETS_PAY: 'tickets:pay',
  TICKETS_VOID: 'tickets:void',

  CAPITAL_READ: 'capital:read',
  CAPITAL_MANAGE: 'capital:manage',

  CASH_CLOSE_READ: 'cash_close:read',
  CASH_CLOSE_MANAGE: 'cash_close:manage',
  CASH_CLOSE_REOPEN: 'cash_close:reopen',

  CUSTOMERS_READ: 'customers:read',
  CUSTOMERS_CREATE: 'customers:create',
  CUSTOMERS_UPDATE: 'customers:update',
  CUSTOMERS_DELETE: 'customers:delete',
  CUSTOMERS_COLLECT: 'customers:collect',

  USERS_READ: 'users:read',
  USERS_MANAGE: 'users:manage',

  REPORTS_READ: 'reports:read',
  ORGANIZATION_MANAGE: 'organization:manage',
  SUBSCRIPTION_READ: 'subscription:read',
  SUBSCRIPTION_MANAGE: 'subscription:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

export const ROLE_CODES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  MANAGER: 'MANAGER',
  SELLER: 'SELLER',
} as const;

export type RoleCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES];

export const FULL_ACCESS_ROLES: ReadonlySet<string> = new Set([
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.OWNER,
  ROLE_CODES.ADMIN,
]);

export const ROLE_DEFAULT_PERMISSIONS: Record<RoleCode, Permission[]> = {
  SUPER_ADMIN: [...ALL_PERMISSIONS],
  OWNER: [...ALL_PERMISSIONS],
  ADMIN: [...ALL_PERMISSIONS],
  MANAGER: [
    PERMISSIONS.DEVICES_READ,
    PERMISSIONS.DEVICES_MANAGE,
    PERMISSIONS.BANCAS_READ,
    PERMISSIONS.BANCAS_UPDATE,
    PERMISSIONS.PAYOUTS_READ,
    PERMISSIONS.PAYOUTS_MANAGE,
    PERMISSIONS.LIMITS_READ,
    PERMISSIONS.LIMITS_MANAGE,
    PERMISSIONS.TICKETS_READ,
    PERMISSIONS.TICKETS_CREATE,
    PERMISSIONS.TICKETS_PAY,
    PERMISSIONS.TICKETS_VOID,
    PERMISSIONS.CAPITAL_READ,
    PERMISSIONS.CAPITAL_MANAGE,
    PERMISSIONS.CASH_CLOSE_READ,
    PERMISSIONS.CASH_CLOSE_MANAGE,
    PERMISSIONS.CASH_CLOSE_REOPEN,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_CREATE,
    PERMISSIONS.CUSTOMERS_UPDATE,
    PERMISSIONS.CUSTOMERS_DELETE,
    PERMISSIONS.CUSTOMERS_COLLECT,
    PERMISSIONS.USERS_READ,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.SUBSCRIPTION_READ,
  ],
  SELLER: [
    PERMISSIONS.DEVICES_READ,
    PERMISSIONS.BANCAS_READ,
    PERMISSIONS.PAYOUTS_READ,
    PERMISSIONS.LIMITS_READ,
    PERMISSIONS.TICKETS_READ,
    PERMISSIONS.TICKETS_CREATE,
    PERMISSIONS.TICKETS_PAY,
    PERMISSIONS.TICKETS_VOID,
    PERMISSIONS.CAPITAL_READ,
    PERMISSIONS.CASH_CLOSE_READ,
    PERMISSIONS.CASH_CLOSE_MANAGE,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_CREATE,
    PERMISSIONS.CUSTOMERS_UPDATE,
    PERMISSIONS.CUSTOMERS_COLLECT,
    PERMISSIONS.SUBSCRIPTION_READ,
  ],
};

export function resolveEffectivePermissions(
  roleCode: string,
  userPermissions: string[] = [],
  roleDefaultPermissions?: string[],
): string[] {
  if (FULL_ACCESS_ROLES.has(roleCode)) {
    return [...ALL_PERMISSIONS];
  }
  const defaults =
    roleDefaultPermissions && roleDefaultPermissions.length > 0
      ? roleDefaultPermissions
      : ROLE_DEFAULT_PERMISSIONS[roleCode as RoleCode] ?? [];
  return Array.from(new Set([...defaults, ...userPermissions]));
}
