/** Queue message contract. Small, serializable, and re-derivable: the worker re-reads the PR or ref. */

export type ReviewTrigger = "opened" | "synchronize" | "reopened" | "ready_for_review" | "rerun";

export type CommandName = "rerun" | "explain" | "ignore";

export interface CommandRequest {
  name: CommandName;
  argument?: string;
  actor: string;
  commentId: number;
}

export interface ReviewJob {
  /** Discriminant. Absent on the pull request jobs the earlier milestones enqueued. */
  kind?: "pr";
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
  pullNumber: number;
  trigger: ReviewTrigger | "command";
  deliveryId: string;
  command?: CommandRequest;
}

/** One commit of a push, as the payload described it. No diff: the worker re-reads what it needs. */
export interface PushCommit {
  id: string;
  message: string;
  /** Login when GitHub knows one, otherwise the display name from the commit. */
  author: string | null;
  committer: string | null;
  timestamp?: string;
  /** Paths the payload says the commit touched. Attribution still verifies against the real diff. */
  paths: string[];
}

export interface PushJob {
  kind: "push";
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
  /** Full ref, e.g. `refs/heads/main`. */
  ref: string;
  branch: string;
  /** `null` for a new branch: there is no previous commit to read config or a diff from. */
  before: string | null;
  after: string;
  created: boolean;
  forced: boolean;
  /** Oldest first, at most `MAX_ANALYZED_COMMITS` of them. */
  commits: PushCommit[];
  /** Commits in the push that were not analyzed individually; the aggregate diff covers them. */
  omittedCommits: number;
  defaultBranch: string | null;
  deliveryId: string;
}

export type QueueJob = ReviewJob | PushJob;
