import { describe, expect, it } from "vitest";
import { isComposeFile, isDockerfile, parseCompose, parseDockerfile } from "../src/container.js";

const DOCKERFILE = [
  "# syntax=docker/dockerfile:1",
  "FROM node:20 AS build",
  "WORKDIR /app",
  "COPY package.json pnpm-lock.yaml ./",
  "RUN pnpm install --frozen-lockfile \\",
  "    && pnpm build",
  "RUN <<EOF",
  "FROM this-is-data-not-a-stage",
  "EOF",
  "FROM node:20-slim",
  "ENV NODE_ENV=production",
  "COPY --from=build /app/dist ./dist",
  "COPY . .",
  'CMD ["node", "dist/index.js"]',
  "",
].join("\n");

describe("dockerfile reader", () => {
  it("joins continuations into one instruction", () => {
    const instructions = parseDockerfile(DOCKERFILE);
    const run = instructions.find((instruction) => instruction.args.includes("pnpm install"));
    expect(run?.key).toBe("RUN");
    expect(run?.line).toBe(5);
    expect(run?.endLine).toBe(6);
    expect(run?.args).toBe("pnpm install --frozen-lockfile && pnpm build");
  });

  it("skips heredoc bodies instead of reading them as instructions", () => {
    const instructions = parseDockerfile(DOCKERFILE);
    const froms = instructions.filter((instruction) => instruction.key === "FROM");
    expect(froms.map((instruction) => instruction.args)).toEqual([
      "node:20 AS build",
      "node:20-slim",
    ]);
  });

  it("keeps instruction order and line numbers", () => {
    const instructions = parseDockerfile(DOCKERFILE);
    expect(instructions.map((instruction) => instruction.line)).toEqual([
      2, 3, 4, 5, 7, 10, 11, 12, 13, 14,
    ]);
  });

  it("ignores blank lines and comments", () => {
    expect(parseDockerfile("\n# FROM evil\nFROM scratch\n")).toEqual([
      { key: "FROM", args: "scratch", line: 3, endLine: 3 },
    ]);
  });
});

// Assembled from parts so the repository's own secret rules stay quiet about a placeholder
// credential in a test (DECISIONS 67).
const INLINE_DB_URL = ["postgres", "://", "appuser", ":", "placeholder", "@db/app"].join("");

const COMPOSE = [
  "services:",
  "  app:",
  "    image: app:1",
  "    privileged: true",
  "    network_mode: host",
  "    volumes:",
  "      - /var/run/docker.sock:/var/run/docker.sock",
  "    environment:",
  "      DATABASE_URL: " + INLINE_DB_URL,
  "      SAFE: ${SAFE}",
  "  worker:",
  "    image: worker:1",
  "    environment:",
  "      - REDIS_URL=redis://cache:6379",
  "      - PLAIN=1",
  "",
].join("\n");

describe("compose reader", () => {
  it("reads the keys that carry privilege", () => {
    const services = parseCompose(COMPOSE)!;
    expect(services).toHaveLength(2);
    expect(services[0]!.privileged?.text).toBe("true");
    expect(services[0]!.networkMode?.text).toBe("host");
    expect(services[0]!.volumes[0]?.text).toBe("/var/run/docker.sock:/var/run/docker.sock");
  });

  it("reads environment as a map and as a list", () => {
    const services = parseCompose(COMPOSE)!;
    expect(services[0]!.environment).toEqual([
      { key: "DATABASE_URL", line: 9, value: INLINE_DB_URL },
      { key: "SAFE", line: 10, value: "${SAFE}" },
    ]);
    expect(services[1]!.environment).toEqual([
      { key: "REDIS_URL", line: 14, value: "redis://cache:6379" },
      { key: "PLAIN", line: 15, value: "1" },
    ]);
  });

  it("returns null for a compose file that does not parse", () => {
    expect(parseCompose("services: [\n")).toBeNull();
  });

  it("recognises the file names Docker uses", () => {
    expect(isDockerfile("Dockerfile")).toBe(true);
    expect(isDockerfile("api.Dockerfile")).toBe(true);
    expect(isDockerfile("Dockerfile.dev")).toBe(true);
    expect(isDockerfile("docs/dockerfile.md")).toBe(false);
    expect(isComposeFile("docker-compose.yml")).toBe(true);
    expect(isComposeFile("compose.override.yaml")).toBe(true);
    expect(isComposeFile("docker-compose.prod.yml")).toBe(true);
    expect(isComposeFile("compose.ts")).toBe(false);
  });
});
