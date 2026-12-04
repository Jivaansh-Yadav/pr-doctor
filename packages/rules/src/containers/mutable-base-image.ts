/**
 * DOC-003 — a base image on a moving tag.
 *
 * `FROM node:latest` (or `FROM node`, which is the same thing) means the build picks up whatever was
 * published last. That is fine until a minor release changes a default, a CVE lands in the layer the
 * cache still holds, or two builds a week apart produce different images from the same commit. A
 * digest pins the bytes.
 *
 * Low severity and tier 2: a tag like `node:20.11` is a reasonable middle ground, and this rule does
 * not ask for the digest — only for a tag that is not `latest` and not absent.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { dockerfilesToScan } from "./container-files.js";

const MOVING_TAGS = new Set(["latest", "stable", "current", "edge", "nightly", "main", "master"]);

interface Base {
  image: string;
  stage?: string;
}

/** `FROM --platform=$BUILDPLATFORM node:20 AS build` → image `node:20`, stage `build`. */
function baseOf(args: string): Base {
  const parts = args.split(/\s+/).filter((part) => part !== "" && !part.startsWith("--"));
  const image = parts[0] ?? "";
  const as = parts.findIndex((part) => part.toLowerCase() === "as");
  const stage = as === -1 ? undefined : parts[as + 1];
  return { image, ...(stage !== undefined ? { stage } : {}) };
}

function isMoving(image: string): boolean {
  if (image === "" || image === "scratch" || image.includes("$") || image.includes("@sha256:"))
    return false;
  const tag = image.includes(":") ? image.slice(image.lastIndexOf(":") + 1) : null;
  return tag === null || MOVING_TAGS.has(tag.toLowerCase());
}

export const mutableBaseImage: Rule = {
  id: "DOC-003",
  slug: "containers/mutable-base-image",
  title: "Base image tag can move",
  category: "containers",
  severity: "low",
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "A `FROM` that names an image without a tag, or with a moving tag such as `latest`",
    fix: "Pin a version tag (`node:20.11-slim`) or a digest, and update it deliberately.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await dockerfilesToScan(ctx)) {
      const stages = new Set<string>();

      for (const instruction of file.instructions) {
        if (instruction.key !== "FROM") continue;
        const base = baseOf(instruction.args);
        const earlierStage = stages.has(base.image.toLowerCase());
        if (base.stage !== undefined) stages.add(base.stage.toLowerCase());
        if (earlierStage || !isMoving(base.image)) continue;
        if (!file.added.has(instruction.line)) continue;

        const tagged = base.image.includes(":");
        findings.push({
          ruleId: "DOC-003",
          legacyId: "containers/mutable-base-image",
          category: "containers",
          severity: "low",
          confidence: "high",
          file: file.path,
          line: instruction.line,
          title: tagged ? "Base image tag can move" : "Base image has no tag",
          why:
            `\`${base.image}\` resolves to whatever the registry publishes at build time. Two builds of the ` +
            "same commit can produce different images, and a moved or broken tag arrives without a change " +
            "in this repository.",
          fixHint: "Pin a version tag or a digest: `FROM node:20.11-slim` or `FROM node@sha256:…`.",
          lineText: `FROM:${base.image}`,
        });
      }
    }

    return findings;
  },
};
