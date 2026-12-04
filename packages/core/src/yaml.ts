/**
 * YAML with line numbers.
 *
 * The `yaml` package parses; this keeps the one thing a review tool cannot lose — where a value was
 * written. A finding that says "a workflow has no permissions block" and cannot point at a line is a
 * finding a reader has to go looking for, and an anchor has to land on an *added* line for the pull
 * request pass to report it at all.
 *
 * A document with syntax errors is `null` rather than guessed at: a half-parsed workflow would put
 * findings on the wrong lines, which is worse than staying quiet in a file the human cannot read
 * either.
 */

import {
  LineCounter,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  type Node,
  type Pair,
} from "yaml";

export interface YamlValue {
  /** Source text of the node, trimmed. Keeps `${{ … }}` exactly as written. */
  text: string;
  /** 1-based line the node starts on. */
  line: number;
  /** 1-based line the node ends on, for a block scalar or a list. Never before `line`. */
  endLine: number;
}

export interface YamlEntry {
  key: string;
  /** Line of the key, which is the line a reader edits. */
  line: number;
  value: YamlValue;
}

export interface YamlDocument {
  text: string;
  /** A node by path (`["jobs", "build", "steps"]`), or `null` when any part is missing. */
  get(path: ReadonlyArray<string | number>): Node | null;
  /** Whether a key exists, including a key written with no value (`permissions:` alone). */
  has(path: ReadonlyArray<string | number>): boolean;
  /** The positioned value of a node. */
  value(node: Node): YamlValue;
  /** Key/value pairs of a mapping node; an empty list for anything else. */
  entries(node: Node | null): YamlEntry[];
  /** `entries` for the mapping at a path. */
  entriesAt(path: ReadonlyArray<string | number>): YamlEntry[];
  /** Items of a sequence node; an empty list for anything else. */
  items(node: Node | null): Node[];
  /** A scalar's string value, or `null` when the node is not a scalar. */
  string(node: Node | null): string | null;
}

export function parseYaml(text: string): YamlDocument | null {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, merge: true });
  if (doc.errors.length > 0) return null;
  const root = doc.contents;
  if (root === null || !isNode(root)) return null;

  const lineOf = (node: Node): number => lineCounter.linePos(node.range?.[0] ?? 0).line;
  const endOf = (node: Node): number => {
    const end = node.range?.[2] ?? node.range?.[1];
    if (end === undefined) return lineOf(node);
    return Math.max(lineOf(node), lineCounter.linePos(end).line);
  };

  const value = (node: Node): YamlValue => {
    const range = node.range;
    const raw = range ? text.slice(range[0], range[2] ?? range[1]) : "";
    const source = raw.trim() === "" && isScalar(node) ? String(node.value ?? "") : raw;
    return { text: source.trim(), line: lineOf(node), endLine: endOf(node) };
  };

  const entries = (node: Node | null): YamlEntry[] => {
    if (node === null || !isMap(node)) return [];
    const list: YamlEntry[] = [];
    for (const pair of node.items) {
      if (!isPair(pair) || !isNode(pair.key)) continue;
      const key = String(isScalar(pair.key) ? pair.key.value : "");
      if (key === "") continue;
      // A key written with no value has nothing to point at, so it is not an entry.
      if (!isNode(pair.value)) continue;
      list.push({ key, line: lineOf(pair.key), value: value(pair.value) });
    }
    return list;
  };

  /** Walks pairs by key, keeping the difference between "absent" and "present but empty". */
  function locate(path: ReadonlyArray<string | number>): Pair | null {
    let node: Node = root as Node;
    let pair: Pair | null = null;
    for (const segment of path) {
      if (typeof segment === "number") {
        if (!isSeq(node) || !isNode(node.items[segment])) return null;
        node = node.items[segment] as Node;
        pair = null;
        continue;
      }
      if (!isMap(node)) return null;
      const found = node.items.find(
        (item): item is Pair =>
          isPair(item) && isScalar(item.key) && String(item.key.value) === segment,
      );
      if (found === undefined) return null;
      pair = found;
      if (!isNode(found.value)) return null;
      node = found.value;
    }
    return pair;
  }

  return {
    text,
    get(path) {
      if (path.length === 0) return root;
      const pair = locate(path);
      return pair !== null && isNode(pair.value) ? pair.value : null;
    },
    has(path) {
      if (path.length === 0) return true;
      const parent = path.slice(0, -1);
      const last = path[path.length - 1] as string | number;
      if (typeof last === "number") return this.get(path) !== null;
      const node = parent.length === 0 ? root : this.get(parent);
      if (node === null || !isMap(node)) return false;
      return node.items.some(
        (item) => isPair(item) && isScalar(item.key) && String(item.key.value) === last,
      );
    },
    value,
    entries,
    entriesAt(path) {
      return entries(this.get(path));
    },
    items(node) {
      if (node === null || !isSeq(node)) return [];
      return node.items.filter(isNode);
    },
    string(node) {
      return node !== null && isScalar(node) ? String(node.value ?? "") : null;
    },
  };
}

/** `yaml` hands back plain values when a path is missing; only real nodes are positioned. */
function isNode(value: unknown): value is Node {
  return (
    value !== null &&
    typeof value === "object" &&
    (isMap(value) || isSeq(value) || isScalar(value)) &&
    Array.isArray((value as { range?: unknown }).range)
  );
}
