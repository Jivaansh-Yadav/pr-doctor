/**
 * DOC-007 — a compose service that leaves the container.
 *
 * `privileged: true` is the short way to make something work, and it hands the container the host's
 * devices and kernel capabilities. A Docker socket mount is worse: the process can start another
 * container on the host, as root, with any mount it likes. `network_mode: host` removes the network
 * boundary, and `cap_add: SYS_ADMIN` plus `seccomp:unconfined` removes the last two.
 *
 * Each clause is reported on the line that writes it, with the service in the message: a compose file
 * with five services and one privileged worker is a specific problem, not a general one.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { composeFilesToScan } from "./container-files.js";

interface Clause {
  clause: string;
  line: number;
  severity: "high" | "medium";
  title: string;
  why: string;
}

interface ServiceShape {
  name: string;
  line: number;
  privileged?: { text: string; line: number };
  networkMode?: { text: string; line: number };
  pid?: { text: string; line: number };
  ipc?: { text: string; line: number };
  capAdd?: { text: string; line: number };
  securityOpt?: { text: string; line: number };
  volumes: Array<{ text: string; line: number }>;
}

const CAP_DANGEROUS = /\b(SYS_ADMIN|SYS_PTRACE|SYS_MODULE|ALL)\b/;
const SECCOMP_OFF = /(seccomp|apparmor)\s*[:=]\s*unconfined/;

function clausesOf(service: ServiceShape): Clause[] {
  const clauses: Clause[] = [];
  const privileged = service.privileged;
  if (privileged?.text.trim() === "true") {
    clauses.push({
      clause: "privileged",
      line: privileged.line,
      severity: "high",
      title: "Container runs privileged",
      why:
        "`privileged: true` gives the container every capability and every device on the host. It is " +
        "root on the host in all but name, and anything that can talk to the container can use it.",
    });
  }
  const network = service.networkMode;
  if (network?.text.trim() === "host") {
    clauses.push({
      clause: "network_mode",
      line: network.line,
      severity: "medium",
      title: "Container shares the host network",
      why:
        "`network_mode: host` removes the network namespace: the service can reach every port the host can, " +
        "including databases and admin endpoints bound to `localhost` for safety.",
    });
  }
  const namespace =
    service.pid?.text.trim() === "host"
      ? service.pid
      : service.ipc?.text.trim() === "host"
        ? service.ipc
        : undefined;
  if (namespace !== undefined) {
    clauses.push({
      clause: "namespace",
      line: namespace.line,
      severity: "medium",
      title: "Container shares a host namespace",
      why:
        "Sharing the host's PID or IPC namespace lets the container see and signal processes outside it, " +
        "which is a privilege the service rarely needs.",
    });
  }
  const capabilities = service.capAdd;
  if (capabilities !== undefined && CAP_DANGEROUS.test(capabilities.text)) {
    clauses.push({
      clause: "cap_add",
      line: capabilities.line,
      severity: "high",
      title: "Container is granted an administrative capability",
      why:
        "`SYS_ADMIN` (and `ALL`) cover mount, namespace and device operations: a container holding them can " +
        "usually escape to the host. `SYS_PTRACE` reads other processes' memory.",
    });
  }
  const security = service.securityOpt;
  if (security !== undefined && SECCOMP_OFF.test(security.text)) {
    clauses.push({
      clause: "security_opt",
      line: security.line,
      severity: "medium",
      title: "Container runs without a security profile",
      why:
        "`seccomp:unconfined` or `apparmor=unconfined` turns off the filter that stops the container from " +
        "reaching system calls the host kernel would otherwise refuse.",
    });
  }
  const socket = service.volumes.find((volume) => volume.text.includes("/var/run/docker.sock"));
  if (socket !== undefined) {
    clauses.push({
      clause: "docker-socket",
      line: socket.line,
      severity: "high",
      title: "Docker socket is mounted into the container",
      why:
        "A mounted `/var/run/docker.sock` is control of the host's Docker daemon: the container can start a " +
        "privileged container with `/` mounted and read or write anything on the machine.",
    });
  }
  return clauses;
}

export const composePrivilege: Rule = {
  id: "DOC-007",
  slug: "containers/compose-privilege",
  title: "Compose service has host-level access",
  category: "containers",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: {
    catches:
      "A compose service with `privileged`, host namespaces, a Docker socket mount, administrative capabilities or no security profile",
    fix: "Remove the clause; if a build needs the socket, run it as a one-off command with the socket mounted read-only and not as part of `docker compose up`.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await composeFilesToScan(ctx)) {
      for (const service of file.services) {
        for (const clause of clausesOf(service)) {
          if (!file.added.has(clause.line)) continue;
          findings.push({
            ruleId: "DOC-007",
            legacyId: "containers/compose-privilege",
            category: "containers",
            severity: clause.severity,
            confidence: "high",
            file: file.path,
            line: clause.line,
            title: clause.title,
            why: clause.why,
            fixHint: `Remove \`${clause.clause}\` from service \`${service.name}\`, or explain why it is needed in a comment next to it.`,
            lineText: `${service.name}:${clause.clause}`,
            fingerprintExtra: clause.clause,
          });
        }
      }
    }

    return findings;
  },
};
