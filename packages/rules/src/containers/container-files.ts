/**
 * Shared plumbing for the container pack.
 *
 * Same contract as the CI pack: the whole file (a Dockerfile's stages live outside the hunk), the
 * lines the change added, and a parsed model. A Dockerfile the change created is fully described by
 * its additions; one that was only modified needs a read, and is skipped when the host cannot give one.
 */

import {
  isComposeFile,
  isDockerfile,
  parseCompose,
  parseDockerfile,
  type ComposeService,
  type DockerInstruction,
  type RuleContext,
} from "@repo-doctor/core";
import { filesToScan, wholeFileFromAdditions } from "../files.js";

export interface DockerFile {
  path: string;
  added: Set<number>;
  instructions: DockerInstruction[];
}

export interface ComposeFile {
  path: string;
  added: Set<number>;
  services: ComposeService[];
}

export async function dockerfilesToScan(ctx: RuleContext): Promise<DockerFile[]> {
  const files: DockerFile[] = [];
  for (const file of await filesToScan(ctx, isDockerfile)) {
    const added = new Set(file.lines.map((line) => line.line));
    const text = (await ctx.view.read(file.path)) ?? wholeFileFromAdditions(file.lines);
    if (text === null) continue;
    files.push({ path: file.path, added, instructions: parseDockerfile(text) });
  }
  return files;
}

export async function composeFilesToScan(ctx: RuleContext): Promise<ComposeFile[]> {
  const files: ComposeFile[] = [];
  for (const file of await filesToScan(ctx, isComposeFile)) {
    const added = new Set(file.lines.map((line) => line.line));
    const text = (await ctx.view.read(file.path)) ?? wholeFileFromAdditions(file.lines);
    if (text === null) continue;
    const services = parseCompose(text);
    if (services === null) {
      ctx.note(`${file.path} is not valid YAML and its compose rules were skipped.`);
      continue;
    }
    files.push({ path: file.path, added, services });
  }
  return files;
}

export function instructionLines(file: DockerFile, instruction: DockerInstruction): number[] {
  const lines: number[] = [];
  for (let line = instruction.line; line <= instruction.endLine; line += 1) {
    if (file.added.has(line)) lines.push(line);
  }
  return lines;
}
