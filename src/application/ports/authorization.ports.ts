export const SENIOR_MANAGER_PERMISSION = 'approvals:decide';

export interface AuthorizationCheckerPort {
  hasPermission(userId: string, permission: string): Promise<boolean>;
}

/** Test default when no authorization checker is explicitly wired. */
export const allowNonSeniorManagerChecker: AuthorizationCheckerPort = {
  hasPermission: async () => false,
};
