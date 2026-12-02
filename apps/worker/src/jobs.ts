/** Queue message contract. Small, serializable, and re-derivable: the worker re-reads the PR. */

export type ReviewTrigger = "opened" | "synchronize" | "reopened" | "ready_for_review" | "rerun";

export type CommandName = "rerun" | "explain" | "ignore";

export interface CommandRequest {
  name: CommandName;
  argument?: string;
  actor: string;
  commentId: number;
}

export interface ReviewJob {
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
  pullNumber: number;
  trigger: ReviewTrigger | "command";
  deliveryId: string;
  command?: CommandRequest;
}
