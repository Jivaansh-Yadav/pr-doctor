/**
 * Dockerfile and compose readers.
 *
 * A Dockerfile is not YAML and not a shell script: it is one instruction per line, with `\`
 * continuations and heredocs that look like instructions but are data. The reader joins
 * continuations, keeps the first and last line of each instruction, and skips heredoc bodies, since a
 * `RUN <<EOF` block full of `FROM` lines would otherwise be read as image definitions.
 *
 * Compose is YAML, so it borrows the positioned reader. Only the keys that carry privilege or a
 * secret are modelled; the rest of a compose file is not the review's business.
 */

import { isMap } from "yaml";
import { parseYaml, type YamlDocument, type YamlValue } from "./yaml.js";

export interface DockerInstruction {
  /** Upper-cased instruction (`FROM`, `RUN`, `ENV`, …). */
  key: string;
  /** The instruction's arguments, with continuations joined and spacing normalised. */
  args: string;
  line: number;
  endLine: number;
}

const CONTINUATION = /\\\s*$/;
const INSTRUCTION = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*(.*)$/;
const HEREDOC = /<<-?\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?/;

export function parseDockerfile(text: string): DockerInstruction[] {
  const lines = text.split("\n");
  const instructions: DockerInstruction[] = [];
  let index = 0;

  while (index < lines.length) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    index += 1;
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const first = INSTRUCTION.exec(raw);
    if (first === null) continue;
    const key = (first[1] ?? "").toUpperCase();
    const parts = [first[2] ?? ""];
    const start = index;
    let end = index;

    // A continuation is one instruction: `RUN apt-get update \` and the lines under it.
    while (CONTINUATION.test(parts[parts.length - 1] ?? "") && index < lines.length) {
      parts[parts.length - 1] = (parts[parts.length - 1] ?? "").replace(CONTINUATION, "");
      parts.push(lines[index] ?? "");
      index += 1;
      end = index;
    }

    const args = parts.join(" ").replace(/\s+/g, " ").trim();
    instructions.push({ key, args, line: start, endLine: end });

    // `RUN <<EOF` and friends: the body is data, not a sequence of instructions.
    const heredoc = HEREDOC.exec(args);
    if (heredoc !== null && ["RUN", "COPY", "ADD"].includes(key)) {
      const terminator = heredoc[1] ?? "";
      while (index < lines.length && (lines[index] ?? "").trim() !== terminator) index += 1;
      index += 1;
    }
  }

  return instructions;
}

export interface ComposeEnvironment {
  key: string;
  line: number;
  /** The value as written; `${VAR}` and `$VAR` are passed through so a rule can tell them apart. */
  value: string;
}

export interface ComposeService {
  name: string;
  line: number;
  privileged?: YamlValue;
  networkMode?: YamlValue;
  pid?: YamlValue;
  ipc?: YamlValue;
  capAdd?: YamlValue;
  securityOpt?: YamlValue;
  /** Volume declarations, in the source's own words: short (`a:b`) or long (`source: …`). */
  volumes: YamlValue[];
  environment: ComposeEnvironment[];
}

export function parseCompose(text: string): ComposeService[] | null {
  const doc = parseYaml(text);
  if (doc === null) return null;

  const services = doc.get(["services"]);
  if (services === null || !isMap(services)) return [];

  const result: ComposeService[] = [];
  for (const entry of doc.entries(services)) {
    const base = ["services", entry.key];
    const service: ComposeService = {
      name: entry.key,
      line: entry.line,
      volumes: [],
      environment: [],
    };

    const fields = [
      ["privileged", "privileged"],
      ["network_mode", "networkMode"],
      ["pid", "pid"],
      ["ipc", "ipc"],
      ["cap_add", "capAdd"],
      ["security_opt", "securityOpt"],
    ] as const;
    for (const [source, target] of fields) {
      const node = doc.get([...base, source]);
      if (node !== null) service[target] = doc.value(node);
    }

    for (const item of doc.items(doc.get([...base, "volumes"]))) {
      service.volumes.push(doc.value(item));
    }

    service.environment = environmentOf(doc, [...base, "environment"]);
    result.push(service);
  }
  return result;
}

/**
 * `environment` is written both ways in the wild: a map of names to values, and a list of `NAME=value`
 * strings. Both end up as the same pair, because the rule asks about the pair, not the syntax.
 */
function environmentOf(doc: YamlDocument, path: string[]): ComposeEnvironment[] {
  const node = doc.get(path);
  if (node === null) return [];

  if (isMap(node)) {
    return doc.entries(node).map((entry) => ({
      key: entry.key,
      line: entry.line,
      value: entry.value.text,
    }));
  }

  const pairs: ComposeEnvironment[] = [];
  for (const item of doc.items(node)) {
    const text = doc.string(item);
    if (text === null) continue;
    const equals = text.indexOf("=");
    const key = (equals === -1 ? text : text.slice(0, equals)).trim();
    if (key === "") continue;
    pairs.push({
      key,
      line: doc.value(item).line,
      value: equals === -1 ? "" : text.slice(equals + 1).trim(),
    });
  }
  return pairs;
}

/** Dockerfile paths: `Dockerfile`, `Dockerfile.dev`, `api.Dockerfile`, `docker/app.Dockerfile`. */
export function isDockerfile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === "Dockerfile" || /^Dockerfile[.-]/.test(name) || /\.dockerfile$/i.test(name);
}

/** Compose paths: `docker-compose.yml`, `compose.yaml`, `compose.override.yml` and their variants. */
export function isComposeFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return /^(docker-)?compose(\.[a-z0-9-]+)*\.ya?ml$/.test(name);
}
