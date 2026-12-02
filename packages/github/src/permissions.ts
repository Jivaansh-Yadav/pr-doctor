/** Slash commands may only change state for people who can already write to the repository. */

import type { GhClient, RepoRef } from "./types.js";

const WRITE_PERMISSIONS = new Set(["admin", "maintain", "write"]);

export interface PermissionResult {
  allowed: boolean;
  permission: string | null;
}

export async function getPermission(
  client: GhClient,
  args: RepoRef & { username: string },
): Promise<PermissionResult> {
  const response = await client.request<{ permission?: string; user?: { permissions?: Record<string, boolean> } }>(
    "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
    { owner: args.owner, repo: args.repo, username: args.username },
  );

  if (response.status === 404) return { allowed: false, permission: null };

  const direct = response.data?.permission;
  if (typeof direct === "string") {
    return { allowed: WRITE_PERMISSIONS.has(direct), permission: direct };
  }

  const flags = response.data?.user?.permissions ?? {};
  const allowed = flags.admin === true || flags.maintain === true || flags.push === true;
  return { allowed, permission: allowed ? "write" : null };
}

export async function hasWriteAccess(
  client: GhClient,
  args: RepoRef & { username: string },
): Promise<boolean> {
  try {
    return (await getPermission(client, args)).allowed;
  } catch {
    return false;
  }
}
