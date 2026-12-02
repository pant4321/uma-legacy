import {
  GP1_SLOTS,
  GP2_SLOTS,
  MAIN_SLOTS,
  TREE_SLOTS,
  type FilterState,
  type NodeFilter,
  type PriorityMode,
  type PriorityRule,
  type SortKey,
  type SparkGroup,
  type SparkRule,
  type SparkSlot,
  type SparkType,
  type Veteran,
} from "../types";
import { allCharacters, uniqueFactorsByTypes } from "./names";
import { computeAffinity, type AffinityTargetLike } from "./affinity";
import { resolveSaddleId, resolveScenarioId, scenarioName } from "./races";
import { evaluatePriorities, type PriorityEvaluation } from "./priority";
import { ANY_FACTOR } from "./sparks";

export type UqlDiagnostic = {
  state: "empty" | "valid" | "invalid";
  message: string;
  targetCharaId: number | null;
  partnerCharaId: number | null;
  sortBy?: SortKey;
  priorities: PriorityRule[];
  matchedKeys: Set<string>;
  warnings: string[];
};

export type UqlEvaluationResult = {
  matches: boolean;
  affinity: number | null;
  priority: PriorityEvaluation;
};

type Token =
  | { kind: "op"; value: string }
  | { kind: "punct"; value: "(" | ")" | "[" | "]" | "," }
  | { kind: "number"; value: number; isOcc?: boolean }
  | { kind: "string"; value: string }
  | { kind: "word"; value: string };

const STOP_IDENT_WORDS = new Set([
  "and",
  "or",
  "not",
  "in",
  "has",
  "contains",
  "overlaps",
  "between",
  "does",
  "is",
  "any",
  "all",
  "sort",
]);

function cleanIdent(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s._]+/g, "_");
}

function tokenizeUql(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (two === ">=" || two === "<=" || two === "!=" || two === "<>" || two === "==") {
      tokens.push({ kind: "op", value: two === "==" ? "=" : two === "<>" ? "!=" : two });
      i += 2;
      continue;
    }
    if (ch === "=" || ch === ">" || ch === "<" || ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === ",") {
      tokens.push({ kind: "punct", value: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let out = "";
      while (i < n && input[i] !== quote) {
        if (input[i] === "\\" && i + 1 < n) {
          out += input[i + 1];
          i += 2;
        } else {
          out += input[i];
          i++;
        }
      }
      if (i < n && input[i] === quote) i++;
      tokens.push({ kind: "string", value: out });
      continue;
    }
    if (/\d/.test(ch)) {
      let j = i;
      while (j < n && /[\d.]/.test(input[j])) j++;
      const numVal = Number(input.slice(i, j));
      let isOcc = false;
      if (j < n && (input[j] === "x" || input[j] === "X") && (j + 1 >= n || !/[A-Za-z0-9_]/.test(input[j + 1]))) {
        isOcc = true;
        j++;
      } else if (j < n && input[j] === "★") {
        j++;
      }
      tokens.push({ kind: "number", value: numVal, isOcc });
      i = j;
      continue;
    }

    // Read word/symbol token (allows Unicode symbols like ○ ◎ ! ? ' - inside skill names)
    let j = i;
    while (j < n && !/[\s(),[\]=<>+*/"']/.test(input[j])) {
      if (input[j] === "-") {
        const prev = j > i ? input[j - 1] : "";
        const next = j + 1 < n ? input[j + 1] : "";
        if (!(/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next))) break;
      }
      j++;
    }
    // Include single apostrophe inside unquoted names like Playtime's
    while (
      j < n &&
      input[j] === "'" &&
      j + 1 < n &&
      /[A-Za-z]/.test(input[j + 1])
    ) {
      j++;
      while (j < n && !/[\s(),[\]=<>+*/"']/.test(input[j])) {
        if (input[j] === "-") {
          const prev = j > i ? input[j - 1] : "";
          const next = j + 1 < n ? input[j + 1] : "";
          if (!(/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next))) break;
        }
        j++;
      }
    }
    tokens.push({ kind: "word", value: input.slice(i, j) });
    i = j;
  }

  return tokens;
}

type ExprNode =
  | { kind: "bool"; value: boolean }
  | { kind: "not"; child: ExprNode }
  | { kind: "bin"; op: "and" | "or"; left: ExprNode; right: ExprNode }
  | { kind: "cmp"; op: "=" | "!=" | ">=" | "<=" | ">" | "<"; left: ValueNode; right: ValueNode }
  | { kind: "in"; negated: boolean; target: ValueNode; items: ListItem[] }
  | { kind: "has"; negated: boolean; mode: "any" | "all"; target: ValueNode; items: ListItem[] }
  | {
      kind: "priorityFn";
      fn: "optional_white" | "optional_main_white" | "lineage_white";
      rules: PriorityRule[];
      items: ListItem[];
    }
  | { kind: "target"; charaId: number | null; raw: string }
  | { kind: "partner"; charaId: number | null; raw: string };

type ValueNode =
  | { kind: "num"; value: number; isOcc?: boolean }
  | { kind: "str"; value: string }
  | { kind: "ident"; raw: string }
  | { kind: "arith"; op: "+" | "-" | "*" | "/"; left: ValueNode; right: ValueNode }
  | { kind: "fn"; name: string; args: (ValueNode | ListItem[])[] };

type ListItem =
  | { kind: "kv"; key: string; value: string | number }
  | { kind: "val"; value: string | number; isOcc?: boolean };

const characterLookup = (() => {
  const byClean = new Map<string, number>();
  for (const row of allCharacters()) {
    byClean.set(row.name.toLowerCase(), row.charaId);
    byClean.set(cleanIdent(row.name), row.charaId);
  }
  return byClean;
})();

export function resolveCharacterId(raw: string | number): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw >= 10000 ? Math.floor(raw / 100) : Math.trunc(raw);
  }
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n >= 10000 ? Math.floor(n / 100) : n;
  }
  const lower = s.toLowerCase();
  if (characterLookup.has(lower)) return characterLookup.get(lower)!;
  const cleaned = cleanIdent(s);
  if (characterLookup.has(cleaned)) return characterLookup.get(cleaned)!;
  for (const [k, id] of characterLookup.entries()) {
    if (k.includes(lower)) return id;
  }
  return null;
}

const SORT_ALIAS: Record<string, SortKey> = {
  score: "priorityScore",
  priority: "priorityScore",
  priorityscore: "priorityScore",
  priority_score: "priorityScore",
  match: "priorityScore",
  affinity: "affinity",
  affinity_score: "affinity",
  total_affinity: "affinity",
  whites: "whiteCount",
  white_count: "whiteCount",
  whitecount: "whiteCount",
  main_whites: "whiteParentCount",
  parent_whites: "whiteParentCount",
  rank: "rankScore",
  rank_score: "rankScore",
  rating: "rankScore",
  wins: "g1",
  g1: "g1",
  g1_wins: "g1",
  win_count: "g1",
  saddles: "g1",
  speed: "speed",
  stamina: "stamina",
  power: "power",
  guts: "guts",
  wit: "wit",
  newest: "newest",
  oldest: "oldest",
};

const FACTOR_ALIAS: Record<string, { type?: SparkType; name: string }> = {
  speed: { type: 1, name: "Speed" },
  spd: { type: 1, name: "Speed" },
  stamina: { type: 1, name: "Stamina" },
  stam: { type: 1, name: "Stamina" },
  power: { type: 1, name: "Power" },
  pwr: { type: 1, name: "Power" },
  pow: { type: 1, name: "Power" },
  guts: { type: 1, name: "Guts" },
  wit: { type: 1, name: "Wit" },
  wisdom: { type: 1, name: "Wit" },
  wiz: { type: 1, name: "Wit" },
  turf: { type: 2, name: "Turf" },
  dirt: { type: 2, name: "Dirt" },
  sprint: { type: 2, name: "Sprint" },
  short: { type: 2, name: "Sprint" },
  mile: { type: 2, name: "Mile" },
  medium: { type: 2, name: "Medium" },
  med: { type: 2, name: "Medium" },
  long: { type: 2, name: "Long" },
  front: { type: 2, name: "Front Runner" },
  front_runner: { type: 2, name: "Front Runner" },
  pace: { type: 2, name: "Pace Chaser" },
  pace_chaser: { type: 2, name: "Pace Chaser" },
  late: { type: 2, name: "Late Surger" },
  late_surger: { type: 2, name: "Late Surger" },
  end: { type: 2, name: "End Closer" },
  end_closer: { type: 2, name: "End Closer" },
};

function parsePrioritySpec(fnName: string, items: ListItem[]): PriorityRule[] {
  const mode: PriorityMode =
    fnName === "lineage_white"
      ? "lineage"
      : fnName === "optional_main_white"
        ? "optionalMain"
        : "optional";

  let priority = mode === "lineage" ? 1 : 0;
  let weight = 1;
  let decay = 0.5;
  let base = 1;
  let minStars = 1;
  let maxStars: number | undefined;
  const names: string[] = [];

  for (const item of items) {
    if (item.kind === "kv") {
      const k = cleanIdent(item.key);
      const numVal = Number(item.value);
      if ((k === "priority" || k === "priority_group" || k === "prio_group" || k === "group") && Number.isFinite(numVal)) {
        priority = Math.max(0, Math.trunc(numVal));
      } else if (k === "weight" && Number.isFinite(numVal)) {
        weight = Math.max(0.01, numVal);
      } else if (k === "decay" && Number.isFinite(numVal)) {
        decay = Math.max(0, Math.min(2, numVal));
      } else if (k === "base" && Number.isFinite(numVal)) {
        base = Math.max(0.01, numVal);
      } else if ((k === "min_stars" || k === "min" || k === "stars") && Number.isFinite(numVal)) {
        minStars = Math.max(1, Math.min(9, Math.trunc(numVal)));
      } else if ((k === "max_stars" || k === "max") && Number.isFinite(numVal)) {
        maxStars = Math.max(1, Math.min(9, Math.trunc(numVal)));
      }
    } else {
      const s = String(item.value).trim();
      if (s) names.push(s);
    }
  }

  return names.map((kind, idx) => ({
    id: `uql-${fnName}-${priority}-${idx}-${kind}`,
    mode,
    type: 4,
    kind,
    minStars,
    maxStars,
    priority,
    weight,
    decay,
    base,
  }));
}

class UqlParser {
  private tokens: Token[];
  private pos = 0;
  public targetCharaId: number | null = null;
  public partnerCharaId: number | null = null;
  public sortBy?: SortKey;
  public priorities: PriorityRule[] = [];
  public matchedKeys = new Set<string>();
  public warnings: string[] = [];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private matchWord(w: string): boolean {
    const t = this.peek();
    if (t?.kind === "word" && t.value.toLowerCase() === w) {
      this.pos++;
      return true;
    }
    return false;
  }

  private peekWord(w: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === "word" && t.value.toLowerCase() === w;
  }

  parseAll(): ExprNode | null {
    if (this.tokens.length === 0) return null;
    if (this.peekWord("where")) this.next();

    const clauses: ExprNode[] = [];
    while (this.pos < this.tokens.length) {
      if (this.peekWord("sort")) {
        this.parseSortDirective();
        continue;
      }
      const expr = this.parseOr();
      clauses.push(expr);
      if (this.peekWord("sort")) {
        this.parseSortDirective();
        continue;
      }
      if (this.pos < this.tokens.length && !this.peekWord("and") && !this.peekWord("or")) {
        // Check if stray token left
        const t = this.peek();
        throw new Error(`Unexpected token "${t?.kind === "word" || t?.kind === "string" || t?.kind === "op" ? t.value : t?.kind === "punct" ? t.value : String(t?.value)}"`);
      }
      if (this.matchWord("and")) continue;
    }

    if (clauses.length === 0) return { kind: "bool", value: true };
    return clauses.reduce((acc, cur) => ({ kind: "bin", op: "and", left: acc, right: cur }));
  }

  private parseSortDirective() {
    this.next(); // sort
    if (this.peekWord("by")) this.next();
    if (this.peek()?.kind === "op" && (this.peek() as { value: string }).value === "=") this.next();
    const parts: string[] = [];
    while (this.pos < this.tokens.length) {
      const t = this.peek();
      if (!t || (t.kind === "word" && (t.value.toLowerCase() === "and" || t.value.toLowerCase() === "or"))) break;
      if (t.kind === "word" || t.kind === "string") {
        parts.push(t.value);
        this.next();
      } else {
        break;
      }
    }
    const key = SORT_ALIAS[cleanIdent(parts.join(" "))];
    if (!key) throw new Error(`Unknown sort field: ${parts.join(" ")}`);
    this.sortBy = key;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.matchWord("or")) {
      const right = this.parseAnd();
      left = { kind: "bin", op: "or", left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.matchWord("and")) {
      if (this.peekWord("sort")) {
        this.parseSortDirective();
        continue;
      }
      const right = this.parseNot();
      left = { kind: "bin", op: "and", left, right };
    }
    return left;
  }

  private parseNot(): ExprNode {
    if (this.matchWord("not")) {
      return { kind: "not", child: this.parseNot() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (!t) throw new Error("Unexpected end of UQL expression");

    if (t.kind === "punct" && t.value === "(") {
      // Distinguish grouped boolean expression from parenthesized arithmetic comparison `(Power + Stamina) >= 8`
      const save = this.pos;
      try {
        this.next(); // consume (
        const inner = this.parseOr();
        const close = this.peek();
        if (close?.kind === "punct" && close.value === ")") {
          this.next();
          const after = this.peek();
          // If followed by binary math or comparison op, backtrack and parse as arithmetic comparison!
          if (after?.kind === "op") {
            throw new Error("backtrack_to_arith");
          }
          return inner;
        }
      } catch (err) {
        if ((err as Error).message === "backtrack_to_arith" || true) {
          this.pos = save;
        }
      }
    }

    return this.parsePredicate();
  }

  private isWhiteFnPrefix(): "optional_white" | "optional_main_white" | "lineage_white" | null {
    const save = this.pos;
    const words: string[] = [];
    for (let k = 0; k < 4; k++) {
      const tk = this.peek(k);
      if (tk?.kind !== "word") break;
      words.push(tk.value.toLowerCase());
      const joined = words.join("_");
      if (joined === "optional_white" || joined === "optional_any_white") {
        this.pos = save + k + 1;
        return "optional_white";
      }
      if (joined === "optional_main_white") {
        this.pos = save + k + 1;
        return "optional_main_white";
      }
      if (joined === "lineage_white") {
        this.pos = save + k + 1;
        return "lineage_white";
      }
    }
    this.pos = save;
    return null;
  }

  private parsePredicate(): ExprNode {
    const fn = this.isWhiteFnPrefix();
    if (fn) {
      if (this.peekWord("not")) this.next();
      if (this.peekWord("in")) this.next();
      const items = this.parseListItems();
      const rules = parsePrioritySpec(fn, items);
      this.priorities.push(...rules);
      for (const r of rules) {
        this.matchedKeys.add(`4:${r.kind}`);
        this.matchedKeys.add(`5:${r.kind}`);
        this.matchedKeys.add(`6:${r.kind}`);
      }
      return { kind: "priorityFn", fn, rules, items };
    }

    const left = this.parseValueExpr();

    // Standalone function predicate e.g. `overlaps(white_sparks, ...)` or `any_spark(...)`
    if (left.kind === "fn" && (!this.peek() || this.peek()?.kind !== "op")) {
      return { kind: "cmp", op: ">=", left, right: { kind: "num", value: 1 } };
    }

    // `does not have` / `not in` / `in` / `has [any|all]` / `contains [any|all]` / `overlaps`
    if (this.peekWord("does") && this.peekWord("not", 1) && (this.peekWord("have", 2) || this.peekWord("contain", 2))) {
      this.pos += 3;
      const items = this.parseListItemsOrSingle();
      return { kind: "has", negated: true, mode: "any", target: left, items };
    }

    if (this.peekWord("not") && this.peekWord("in", 1)) {
      this.pos += 2;
      const items = this.parseListItems();
      return { kind: "in", negated: true, target: left, items };
    }

    if (this.matchWord("in")) {
      const items = this.parseListItems();
      return { kind: "in", negated: false, target: left, items };
    }

    if (this.matchWord("has") || this.matchWord("contains") || this.matchWord("overlaps")) {
      let mode: "any" | "all" = "any";
      if (this.matchWord("all")) mode = "all";
      else this.matchWord("any");
      const items = this.parseListItemsOrSingle();
      return { kind: "has", negated: false, mode, target: left, items };
    }

    if (this.matchWord("between")) {
      const low = this.parseValueExpr();
      if (!this.matchWord("and")) throw new Error("Expected AND in BETWEEN clause");
      const high = this.parseValueExpr();
      return {
        kind: "bin",
        op: "and",
        left: { kind: "cmp", op: ">=", left, right: low },
        right: { kind: "cmp", op: "<=", left, right: high },
      };
    }

    const opTok = this.peek();
    if (opTok?.kind === "op" && ["=", "!=", ">=", "<=", ">", "<"].includes(opTok.value)) {
      this.next();
      const right = this.parseValueExpr();

      if (left.kind === "ident" && cleanIdent(left.raw) === "target" && opTok.value === "=") {
        const rawStr = right.kind === "str" ? right.value : right.kind === "ident" ? right.raw : right.kind === "num" ? String(right.value) : "";
        const cid = resolveCharacterId(rawStr);
        if (cid) this.targetCharaId = cid;
        return { kind: "target", charaId: cid, raw: rawStr };
      }
      if (left.kind === "ident" && ["partner", "parent2", "borrow"].includes(cleanIdent(left.raw)) && opTok.value === "=") {
        const rawStr = right.kind === "str" ? right.value : right.kind === "ident" ? right.raw : right.kind === "num" ? String(right.value) : "";
        const cid = resolveCharacterId(rawStr);
        if (cid) this.partnerCharaId = cid;
        return { kind: "partner", charaId: cid, raw: rawStr };
      }

      // Track factor hints for chip highlighting
      if (left.kind === "ident") {
        const mapped = resolveFactorKeyForHighlight(left.raw);
        if (mapped) this.matchedKeys.add(mapped);
      }

      return {
        kind: "cmp",
        op: opTok.value as "=" | "!=" | ">=" | "<=" | ">" | "<",
        left,
        right,
      };
    }

    throw new Error(`Expected operator after "${left.kind === "ident" ? left.raw : left.kind}"`);
  }

  private parseListItemsOrSingle(): ListItem[] {
    const p = this.peek();
    if (p?.kind === "punct" && (p.value === "(" || p.value === "[")) {
      return this.parseListItems();
    }
    const v = this.parseValueExpr();
    if (v.kind === "num") return [{ kind: "val", value: v.value, isOcc: v.isOcc }];
    if (v.kind === "str") return [{ kind: "val", value: v.value }];
    if (v.kind === "ident") return [{ kind: "val", value: v.raw }];
    throw new Error("Expected value list");
  }

  private parseListItems(): ListItem[] {
    const open = this.peek();
    if (open?.kind !== "punct" || (open.value !== "(" && open.value !== "[")) {
      throw new Error("Expected '(' or '[' to start list");
    }
    const closeChar = open.value === "(" ? ")" : "]";
    this.next();

    const items: ListItem[] = [];
    while (this.pos < this.tokens.length) {
      const cur = this.peek();
      if (!cur) break;
      if (cur.kind === "punct" && cur.value === closeChar) {
        this.next();
        return items;
      }
      if (cur.kind === "punct" && cur.value === ",") {
        this.next();
        continue;
      }

      // Parse one item up to `,` or closeChar, checking for `key = value`
      const words: Token[] = [];
      while (this.pos < this.tokens.length) {
        const tk = this.peek();
        if (!tk) break;
        if (tk.kind === "punct" && (tk.value === "," || tk.value === closeChar)) break;
        words.push(tk);
        this.next();
      }

      if (words.length >= 3 && words.some((w) => w.kind === "op" && w.value === "=")) {
        const eqIdx = words.findIndex((w) => w.kind === "op" && w.value === "=");
        const keyStr = words
          .slice(0, eqIdx)
          .map((w) => ("value" in w ? String(w.value) : ""))
          .join(" ");
        const valToks = words.slice(eqIdx + 1);
        const valStr = valToks
          .map((w) => ("value" in w ? String(w.value) : ""))
          .join(" ");
        const num = Number(valStr);
        items.push({ kind: "kv", key: keyStr, value: Number.isFinite(num) && valStr !== "" ? num : valStr });
      } else if (words.length === 1 && words[0].kind === "number") {
        items.push({ kind: "val", value: words[0].value, isOcc: words[0].isOcc });
      } else {
        const text = words.map((w) => ("value" in w ? String(w.value) : "")).join(" ");
        items.push({ kind: "val", value: text });
      }
    }
    throw new Error(`Unclosed list expected '${closeChar}'`);
  }

  private parseValueExpr(): ValueNode {
    let left = this.parseMulDiv();
    while (this.peek()?.kind === "op" && (this.peek()?.value === "+" || this.peek()?.value === "-")) {
      const op = (this.next() as { value: "+" | "-" }).value;
      const right = this.parseMulDiv();
      left = { kind: "arith", op, left, right };
    }
    return left;
  }

  private parseMulDiv(): ValueNode {
    let left = this.parseAtom();
    while (this.peek()?.kind === "op" && (this.peek()?.value === "*" || this.peek()?.value === "/")) {
      const op = (this.next() as { value: "*" | "/" }).value;
      const right = this.parseAtom();
      left = { kind: "arith", op, left, right };
    }
    return left;
  }

  private parseAtom(): ValueNode {
    const t = this.peek();
    if (!t) throw new Error("Unexpected end of expression");

    if (t.kind === "punct" && t.value === "(") {
      this.next();
      const expr = this.parseValueExpr();
      const close = this.peek();
      if (close?.kind !== "punct" || close.value !== ")") {
        throw new Error("Expected ')'");
      }
      this.next();
      return expr;
    }

    if (t.kind === "op" && t.value === "-") {
      this.next();
      const next = this.parseAtom();
      if (next.kind === "num") return { kind: "num", value: -next.value };
      return { kind: "arith", op: "-", left: { kind: "num", value: 0 }, right: next };
    }

    if (t.kind === "number") {
      this.next();
      return { kind: "num", value: t.value, isOcc: t.isOcc };
    }

    if (t.kind === "string") {
      this.next();
      return { kind: "str", value: t.value };
    }

    if (t.kind === "word") {
      // Collect multi-word identifier until operator / punct / logical keyword
      const words: string[] = [];
      while (this.pos < this.tokens.length) {
        const cur = this.peek();
        if (!cur || cur.kind !== "word") break;
        if (words.length > 0 && STOP_IDENT_WORDS.has(cur.value.toLowerCase())) break;
        if (words.length === 0 && STOP_IDENT_WORDS.has(cur.value.toLowerCase())) break;
        // Stop before `not in` / `does not`
        if (words.length > 0 && cur.value.toLowerCase() === "does" && this.peekWord("not", 1)) break;
        words.push(cur.value);
        this.next();
        // Check function call immediately following
        if (this.peek()?.kind === "punct" && this.peek()?.value === "(") {
          const fnName = cleanIdent(words.join("_"));
          const args = this.parseFnArgs();
          return { kind: "fn", name: fnName, args };
        }
      }
      if (words.length === 0) {
        throw new Error(`Unexpected keyword "${t.value}"`);
      }
      return { kind: "ident", raw: words.join(" ") };
    }

    throw new Error(`Unexpected token in expression`);
  }

  private parseFnArgs(): (ValueNode | ListItem[])[] {
    this.next(); // consume (
    const args: (ValueNode | ListItem[])[] = [];
    while (this.pos < this.tokens.length) {
      const p = this.peek();
      if (!p) break;
      if (p.kind === "punct" && p.value === ")") {
        this.next();
        return args;
      }
      if (p.kind === "punct" && p.value === ",") {
        this.next();
        continue;
      }
      if (p.kind === "punct" && (p.value === "(" || p.value === "[")) {
        args.push(this.parseListItems());
      } else {
        args.push(this.parseValueExpr());
      }
    }
    throw new Error("Expected ')' closing function call");
  }
}

function resolveFactorKeyForHighlight(raw: string): string | null {
  const c = cleanIdent(raw);
  const alias = FACTOR_ALIAS[c];
  if (alias) return `${alias.type}:${alias.name}`;
  const trimmed = raw.trim();
  if (trimmed.length > 1) return `4:${trimmed}`;
  return null;
}

function sumSparkStars(veteran: Veteran, factorName: string, slots: SparkSlot[]): number {
  const target = factorName.trim().toLowerCase();
  const alias = FACTOR_ALIAS[cleanIdent(factorName)];
  const wantedName = (alias?.name ?? target).toLowerCase();
  let sum = 0;
  for (const s of veteran.sparks) {
    if (!slots.includes(s.slot)) continue;
    if (s.name.toLowerCase() === wantedName) sum += s.stars;
  }
  return sum;
}

function countFactorOccurrences(veteran: Veteran, factorName: string, slots: SparkSlot[]): number {
  const target = factorName.trim().toLowerCase();
  const alias = FACTOR_ALIAS[cleanIdent(factorName)];
  const wantedName = (alias?.name ?? target).toLowerCase();
  const hitSlots = new Set<SparkSlot>();
  for (const s of veteran.sparks) {
    if (!slots.includes(s.slot)) continue;
    if (s.name.toLowerCase() === wantedName && s.stars > 0) hitSlots.add(s.slot);
  }
  return hitSlots.size;
}

function sumTypeStars(veteran: Veteran, types: SparkType[], slots: SparkSlot[]): number {
  let sum = 0;
  for (const s of veteran.sparks) {
    if (!slots.includes(s.slot)) continue;
    if (types.includes(s.type)) sum += s.stars;
  }
  return sum;
}

function countUniqueByTypes(veteran: Veteran, types: SparkType[], slots: SparkSlot[]): number {
  const names = new Set<string>();
  for (const s of veteran.sparks) {
    if (!slots.includes(s.slot)) continue;
    if (types.includes(s.type)) names.add(`${s.type}:${s.name}`);
  }
  return names.size;
}

function getSlotsForScope(scope: string): SparkSlot[] {
  const c = cleanIdent(scope);
  if (c.startsWith("main") || c === "parent") return MAIN_SLOTS;
  if (c.startsWith("gp1") || c.startsWith("left")) return GP1_SLOTS;
  if (c.startsWith("gp2") || c.startsWith("right")) return GP2_SLOTS;
  return TREE_SLOTS;
}

function evalScalarValue(
  node: ValueNode,
  veteran: Veteran,
  targetCharaId: number | null,
  partner: AffinityTargetLike | null,
  cachedAffinity: { value: number | null },
): number | string {
  if (node.kind === "num") return node.value;
  if (node.kind === "str") return node.value;

  if (node.kind === "arith") {
    const l = Number(evalScalarValue(node.left, veteran, targetCharaId, partner, cachedAffinity));
    const r = Number(evalScalarValue(node.right, veteran, targetCharaId, partner, cachedAffinity));
    if (node.op === "+") return l + r;
    if (node.op === "-") return l - r;
    if (node.op === "*") return l * r;
    return r === 0 ? 0 : l / r;
  }

  if (node.kind === "fn") {
    if (node.name === "occurrences" || node.name === "count") {
      const arg = node.args[0];
      if (!arg || Array.isArray(arg)) return 0;
      const name = arg.kind === "ident" ? arg.raw : arg.kind === "str" ? arg.value : "";
      return countFactorOccurrences(veteran, name, TREE_SLOTS);
    }
    if (node.name === "spark_sum") {
      let total = 0;
      for (const arg of node.args) {
        if (Array.isArray(arg)) continue;
        const val = evalScalarValue(arg, veteran, targetCharaId, partner, cachedAffinity);
        if (typeof val === "number") total += val;
      }
      return total;
    }
    if (node.name === "main" && node.args[0] && !Array.isArray(node.args[0])) {
      const a = node.args[0];
      const name = a.kind === "ident" ? a.raw : a.kind === "str" ? a.value : "";
      return sumSparkStars(veteran, name, MAIN_SLOTS);
    }
    if (node.name === "gp1" && node.args[0] && !Array.isArray(node.args[0])) {
      const a = node.args[0];
      const name = a.kind === "ident" ? a.raw : a.kind === "str" ? a.value : "";
      return sumSparkStars(veteran, name, GP1_SLOTS);
    }
    if (node.name === "gp2" && node.args[0] && !Array.isArray(node.args[0])) {
      const a = node.args[0];
      const name = a.kind === "ident" ? a.raw : a.kind === "str" ? a.value : "";
      return sumSparkStars(veteran, name, GP2_SLOTS);
    }
    return 0;
  }

  const c = cleanIdent(node.raw);
  switch (c) {
    case "affinity":
    case "affinity_score":
    case "total_affinity": {
      if (cachedAffinity.value === null) {
        cachedAffinity.value = targetCharaId
          ? computeAffinity(targetCharaId, veteran, partner).total
          : 0;
      }
      return cachedAffinity.value;
    }
    case "followers":
    case "follower_num":
      return 0;
    case "white_count":
    case "whites":
      return veteran.whiteCount;
    case "main_white_count":
    case "parent_white_count":
      return veteran.whiteParentCount;
    case "white_stars":
    case "white_stars_sum":
      return veteran.whiteStars;
    case "main_white_stars":
    case "parent_white_stars":
      return veteran.whiteParentStars;
    case "blue_stars":
    case "blue_stars_sum":
      return sumTypeStars(veteran, [1], TREE_SLOTS);
    case "pink_stars":
    case "red_stars":
    case "pink_stars_sum":
    case "red_stars_sum":
      return sumTypeStars(veteran, [2], TREE_SLOTS);
    case "green_stars":
    case "green_stars_sum":
      return sumTypeStars(veteran, [3], TREE_SLOTS);
    case "race_white_count":
      return countUniqueByTypes(veteran, [5], TREE_SLOTS);
    case "race_white_stars":
      return sumTypeStars(veteran, [5], TREE_SLOTS);
    case "scenario_white_count":
      return countUniqueByTypes(veteran, [6], TREE_SLOTS);
    case "scenario_white_stars":
      return sumTypeStars(veteran, [6], TREE_SLOTS);
    case "wins":
    case "g1_wins":
    case "g1":
    case "win_count":
      return veteran.g1WinCount ?? veteran.winSaddleCount;
    case "saddles":
    case "win_saddles":
    case "win_saddle_count":
      return veteran.winSaddleCount;
    case "rank":
    case "rank_score":
    case "score":
    case "parent_rank":
    case "rating":
      return veteran.rankScore;
    case "stat_speed":
      return veteran.speed;
    case "stat_stamina":
      return veteran.stamina;
    case "stat_power":
      return veteran.power;
    case "stat_guts":
      return veteran.guts;
    case "stat_wit":
      return veteran.wit;
    case "scenario":
    case "scenario_id":
      return veteran.scenarioId ?? 0;
    case "id":
    case "inheritance_id":
      return veteran.id;
    case "card_id":
      return veteran.cardId;
    case "chara_id":
    case "main":
    case "main_parent":
    case "main_parent_id":
      return veteran.charaId;
    case "gp1":
    case "gp1_id":
    case "grandparent_1":
    case "parent_left":
      return veteran.family.find((m) => m.slot === "parent1")?.charaId ?? 0;
    case "gp2":
    case "gp2_id":
    case "grandparent_2":
    case "parent_right":
      return veteran.family.find((m) => m.slot === "parent2")?.charaId ?? 0;
    case "name":
      return veteran.name;
    default: {
      if (c.startsWith("main_") && !c.includes("white")) {
        const sub = node.raw.replace(/^main\s+/i, "");
        return sumSparkStars(veteran, sub, MAIN_SLOTS);
      }
      if (c.startsWith("gp1_") && !c.includes("white")) {
        const sub = node.raw.replace(/^gp1\s+/i, "");
        return sumSparkStars(veteran, sub, GP1_SLOTS);
      }
      if (c.startsWith("gp2_") && !c.includes("white")) {
        const sub = node.raw.replace(/^gp2\s+/i, "");
        return sumSparkStars(veteran, sub, GP2_SLOTS);
      }
      return sumSparkStars(veteran, node.raw, TREE_SLOTS);
    }
  }
}

function evalListMatch(
  scopeIdent: string,
  items: ListItem[],
  mode: "any" | "all",
  veteran: Veteran,
): boolean {
  const c = cleanIdent(scopeIdent);
  const values = items
    .filter((i): i is { kind: "val"; value: string | number; isOcc?: boolean } => i.kind === "val")
    .map((i) => i.value);
  if (values.length === 0) return true;

  const checkOne = (val: string | number): boolean => {
    // Character scopes
    if (["main", "parent", "main_parent", "main_parent_id"].includes(c)) {
      const cid = resolveCharacterId(val);
      return cid ? veteran.charaId === cid : veteran.name.toLowerCase().includes(String(val).toLowerCase());
    }
    if (["gp1", "left", "grandparent_1"].includes(c)) {
      const gp1 = veteran.family.find((m) => m.slot === "parent1");
      if (!gp1) return false;
      const cid = resolveCharacterId(val);
      return cid ? gp1.charaId === cid : gp1.name.toLowerCase().includes(String(val).toLowerCase());
    }
    if (["gp2", "right", "grandparent_2"].includes(c)) {
      const gp2 = veteran.family.find((m) => m.slot === "parent2");
      if (!gp2) return false;
      const cid = resolveCharacterId(val);
      return cid ? gp2.charaId === cid : gp2.name.toLowerCase().includes(String(val).toLowerCase());
    }
    if (["characters", "parents", "parent_id"].includes(c)) {
      const cid = resolveCharacterId(val);
      const ids = [
        veteran.charaId,
        veteran.family.find((m) => m.slot === "parent1")?.charaId ?? 0,
        veteran.family.find((m) => m.slot === "parent2")?.charaId ?? 0,
      ];
      if (cid) return ids.includes(cid);
      const needle = String(val).toLowerCase();
      return (
        veteran.name.toLowerCase().includes(needle) ||
        veteran.family.some((m) => m.name.toLowerCase().includes(needle))
      );
    }
    if (["scenario", "scenario_id"].includes(c)) {
      const sid = resolveScenarioId(val);
      return sid !== null && veteran.scenarioId === sid;
    }
    if (["race_wins", "win_saddles", "main_race_wins", "main_win_saddles"].includes(c)) {
      const sid = resolveSaddleId(val);
      return sid !== null && (veteran.winSaddleIds ?? []).includes(sid);
    }

    // Factor / skill matching on scope slots
    const slots = getSlotsForScope(scopeIdent);
    const str = String(val).trim();
    const starSuffix = str.match(/^(.*?)\s*(\d+)\s*★?$/);
    if (starSuffix) {
      return sumSparkStars(veteran, starSuffix[1], slots) >= Number(starSuffix[2]);
    }
    return sumSparkStars(veteran, str, slots) >= 1;
  };

  return mode === "all" ? values.every(checkOne) : values.some(checkOne);
}

function compareValues(
  op: "=" | "!=" | ">=" | "<=" | ">" | "<",
  left: number | string,
  right: number | string,
  rightNode: ValueNode,
  leftNode: ValueNode,
  veteran: Veteran,
): boolean {
  // Handle occurrence syntax e.g. `Medium >= 2x`
  if (rightNode.kind === "num" && rightNode.isOcc && leftNode.kind === "ident") {
    const occ = countFactorOccurrences(veteran, leftNode.raw, TREE_SLOTS);
    const r = rightNode.value;
    switch (op) {
      case "=": return occ === r;
      case "!=": return occ !== r;
      case ">=": return occ >= r;
      case "<=": return occ <= r;
      case ">": return occ > r;
      case "<": return occ < r;
    }
  }

  const rightText =
    rightNode.kind === "str"
      ? rightNode.value
      : rightNode.kind === "ident"
        ? rightNode.raw
        : typeof right === "string"
          ? right
          : null;

  // Handle scenario name string equality (`Scenario = Unity Cup`)
  if (leftNode.kind === "ident" && ["scenario", "scenario_id"].includes(cleanIdent(leftNode.raw)) && rightText !== null) {
    const sid = resolveScenarioId(rightText);
    const actual = veteran.scenarioId ?? 0;
    if (sid !== null) return op === "!=" ? actual !== sid : actual === sid;
    return scenarioName(actual).toLowerCase() === rightText.toLowerCase();
  }

  // Handle Main/GP1/GP2 character equality (`Main = Gold Ship`)
  if (
    leftNode.kind === "ident" &&
    ["main", "parent", "main_parent", "gp1", "gp2", "grandparent_1", "grandparent_2"].includes(cleanIdent(leftNode.raw)) &&
    rightText !== null
  ) {
    const cid = resolveCharacterId(rightText);
    if (cid !== null) {
      return op === "!=" ? Number(left) !== cid : Number(left) === cid;
    }
  }

  if (typeof left === "string" || typeof right === "string") {
    const ls = String(left).toLowerCase();
    const rs = String(rightText ?? right).toLowerCase();
    if (op === "=") return ls === rs;
    if (op === "!=") return ls !== rs;
    return false;
  }

  switch (op) {
    case "=": return left === right;
    case "!=": return left !== right;
    case ">=": return left >= right;
    case "<=": return left <= right;
    case ">": return left > right;
    case "<": return left < right;
  }
}

export type CompiledUql = {
  diagnostic: UqlDiagnostic;
  evaluate: (
    veteran: Veteran,
    overrideTargetCharaId?: number | null,
    partner?: AffinityTargetLike | null,
    excludeSameCharacter?: boolean,
  ) => UqlEvaluationResult;
};

export function compileUql(query: string): CompiledUql {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      diagnostic: {
        state: "empty",
        message: "Enter a UQL query or click 'Sync from filters' to generate one.",
        targetCharaId: null,
        partnerCharaId: null,
        priorities: [],
        matchedKeys: new Set(),
        warnings: [],
      },
      evaluate: (veteran) => ({
        matches: true,
        affinity: null,
        priority: evaluatePriorities(veteran, []),
      }),
    };
  }

  try {
    const tokens = tokenizeUql(trimmed);
    const parser = new UqlParser(tokens);
    const ast = parser.parseAll();

    const warnings: string[] = [];
    if (/\bfollowers?\b/i.test(trimmed)) {
      warnings.push("Followers is treated as 0 on local veterans.");
    }

    const evalNode = (
      node: ExprNode,
      veteran: Veteran,
      targetCharaId: number | null,
      partner: AffinityTargetLike | null,
      excludeSameCharacter: boolean,
      cachedAff: { value: number | null },
    ): boolean => {
      switch (node.kind) {
        case "bool":
          return node.value;
        case "not":
          return !evalNode(node.child, veteran, targetCharaId, partner, excludeSameCharacter, cachedAff);
        case "bin": {
          const l = evalNode(node.left, veteran, targetCharaId, partner, excludeSameCharacter, cachedAff);
          if (node.op === "and" && !l) return false;
          if (node.op === "or" && l) return true;
          return evalNode(node.right, veteran, targetCharaId, partner, excludeSameCharacter, cachedAff);
        }
        case "target": {
          const effTarget = targetCharaId ?? node.charaId;
          if (!effTarget) return true;
          return !excludeSameCharacter || veteran.charaId !== effTarget;
        }
        case "partner": {
          const effPartner = partner?.charaId ?? node.charaId;
          if (!effPartner) return true;
          return !excludeSameCharacter || veteran.charaId !== effPartner;
        }
        case "priorityFn": {
          if (node.fn === "lineage_white") return true;
          return evaluatePriorities(veteran, node.rules).matchesRequired;
        }
        case "in": {
          const ident = node.target.kind === "ident" ? node.target.raw : "";
          const hit = evalListMatch(ident, node.items, "any", veteran);
          return node.negated ? !hit : hit;
        }
        case "has": {
          const ident = node.target.kind === "ident" ? node.target.raw : "tree";
          const hit = evalListMatch(ident, node.items, node.mode, veteran);
          return node.negated ? !hit : hit;
        }
        case "cmp": {
          const lv = evalScalarValue(node.left, veteran, targetCharaId, partner, cachedAff);
          const rv = evalScalarValue(node.right, veteran, targetCharaId, partner, cachedAff);
          return compareValues(node.op, lv, rv, node.right, node.left, veteran);
        }
      }
    };

    const diagnostic: UqlDiagnostic = {
      state: "valid",
      message: "Ready",
      targetCharaId: parser.targetCharaId,
      partnerCharaId: parser.partnerCharaId,
      sortBy: parser.sortBy,
      priorities: parser.priorities,
      matchedKeys: parser.matchedKeys,
      warnings,
    };

    return {
      diagnostic,
      evaluate: (
        veteran,
        overrideTargetCharaId,
        partner = null,
        excludeSameCharacter = true,
      ) => {
        const effTarget = overrideTargetCharaId ?? parser.targetCharaId;
        const cachedAff = { value: null as number | null };
        const priority = evaluatePriorities(veteran, parser.priorities);
        let matches = true;
        if (ast) {
          matches = evalNode(ast, veteran, effTarget, partner, excludeSameCharacter, cachedAff);
        }
        if (matches && effTarget && excludeSameCharacter && veteran.charaId === effTarget) {
          matches = false;
        }
        if (matches && partner?.charaId && excludeSameCharacter && veteran.charaId === partner.charaId) {
          matches = false;
        }
        if (cachedAff.value === null && effTarget) {
          cachedAff.value = computeAffinity(effTarget, veteran, partner).total;
        }
        return {
          matches,
          affinity: cachedAff.value,
          priority,
        };
      },
    };
  } catch (err) {
    return {
      diagnostic: {
        state: "invalid",
        message: err instanceof Error ? err.message : "Invalid UQL syntax",
        targetCharaId: null,
        partnerCharaId: null,
        priorities: [],
        matchedKeys: new Set(),
        warnings: [],
      },
      evaluate: (veteran) => ({
        matches: true,
        affinity: null,
        priority: evaluatePriorities(veteran, []),
      }),
    };
  }
}

function quoteIfNeeded(s: string): string {
  if (/^[A-Za-z0-9_○◎△.!'\-\s]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

function serializeNode(node: FilterState["tree"], scopePrefix = ""): string {
  const activeGroups = node.groups.filter((g) => g.sparks.some((s) => s.kind));
  if (activeGroups.length === 0) return "";
  const groupExprs = activeGroups.map((group) => {
    const parts = group.sparks
      .filter((s) => s.kind)
      .map((s) => {
        const label = s.kind === ANY_FACTOR
          ? s.type === 1
            ? "blue_stars"
            : s.type === 2
              ? "pink_stars"
              : s.type === 3
                ? "green_stars"
                : "white_stars"
          : scopePrefix
            ? `${scopePrefix}(${quoteIfNeeded(s.kind)})`
            : quoteIfNeeded(s.kind);
        return `${label} >= ${s.minStars}`;
      });
    if (parts.length === 1) return parts[0];
    return `(${parts.join(group.join === "or" ? " or " : " and ")})`;
  });
  if (groupExprs.length === 1) return groupExprs[0];
  return `(${groupExprs.join(node.join === "or" ? " or " : " and ")})`;
}

/** Convert a visual FilterState into a UQL query string. */
export function filterToUql(
  filter: FilterState,
  characterNameById: (id: number) => string,
): string {
  const parts: string[] = [];

  if (filter.affinity?.targetCharaId) {
    parts.push(`target = ${characterNameById(filter.affinity.targetCharaId)}`);
  }
  if (filter.affinity?.minAffinity && filter.affinity.minAffinity > 0) {
    parts.push(`affinity >= ${filter.affinity.minAffinity}`);
  }

  const treeExpr = serializeNode(filter.tree);
  if (treeExpr) parts.push(treeExpr);

  const mainExpr = serializeNode(filter.main, "Main");
  if (mainExpr) parts.push(mainExpr);

  if (filter.gp1) {
    const gp1Expr = serializeNode(filter.gp1, "GP1");
    if (gp1Expr) parts.push(gp1Expr);
  }
  if (filter.gp2) {
    const gp2Expr = serializeNode(filter.gp2, "GP2");
    if (gp2Expr) parts.push(gp2Expr);
  }

  const ex = filter.extras;
  if (ex) {
    if (ex.minG1Wins > 0) parts.push(`G1 wins >= ${ex.minG1Wins}`);
    if (ex.minWhiteCount > 0) parts.push(`White count >= ${ex.minWhiteCount}`);
    if (ex.minWhiteStars > 0) parts.push(`White stars >= ${ex.minWhiteStars}`);
    if (ex.minBlueStars > 0) parts.push(`Blue stars >= ${ex.minBlueStars}`);
    if (ex.minPinkStars > 0) parts.push(`Pink stars >= ${ex.minPinkStars}`);
    if (ex.minRankScore > 0) parts.push(`Rank >= ${ex.minRankScore}`);
    if (ex.scenarioIds.length > 0) {
      const names = ex.scenarioIds.map((id) => scenarioName(id) || String(id));
      parts.push(`Scenario in (${names.join(", ")})`);
    }
    if (ex.includeMainCharaIds.length > 0) {
      parts.push(`Main in (${ex.includeMainCharaIds.map(characterNameById).join(", ")})`);
    }
    if (ex.excludeMainCharaIds.length > 0) {
      parts.push(`Main not in (${ex.excludeMainCharaIds.map(characterNameById).join(", ")})`);
    }
    if (ex.includeParentCharaIds.length > 0) {
      parts.push(`Characters in (${ex.includeParentCharaIds.map(characterNameById).join(", ")})`);
    }
    if (ex.excludeParentCharaIds.length > 0) {
      parts.push(`Characters not in (${ex.excludeParentCharaIds.map(characterNameById).join(", ")})`);
    }
    if (ex.requiredWinSaddles.length > 0) {
      parts.push(`Race wins has (${ex.requiredWinSaddles.join(", ")})`);
    }
  }

  // Group priorities by (mode, priority)
  const prioBuckets = new Map<string, { mode: PriorityMode; priority: number; kinds: string[] }>();
  for (const r of filter.priorities ?? []) {
    if (!r.kind.trim()) continue;
    const key = `${r.mode}:${r.priority}`;
    let b = prioBuckets.get(key);
    if (!b) {
      b = { mode: r.mode, priority: r.priority, kinds: [] };
      prioBuckets.set(key, b);
    }
    b.kinds.push(quoteIfNeeded(r.kind.trim()));
  }
  for (const b of prioBuckets.values()) {
    const fn =
      b.mode === "lineage"
        ? "lineage white"
        : b.mode === "optionalMain"
          ? "optional main white"
          : "optional white";
    parts.push(`${fn} in (${b.kinds.join(", ")}, priority = ${b.priority})`);
  }

  if (filter.sort && filter.sort !== "whiteCount") {
    const sortName = Object.entries(SORT_ALIAS).find(([, v]) => v === filter.sort)?.[0] ?? filter.sort;
    parts.push(`sort by ${sortName}`);
  }

  return parts.join("\nand ");
}

const factorMetaLookup = (() => {
  const map = new Map<string, { type: SparkRule["type"]; name: string }>();
  for (const row of uniqueFactorsByTypes([3, 4, 5, 6])) {
    const t = row.type as SparkRule["type"];
    map.set(row.name.toLowerCase(), { type: t, name: row.name });
  }
  for (const [, v] of Object.entries(FACTOR_ALIAS)) {
    if (v.type && v.type !== 7) map.set(v.name.toLowerCase(), { type: v.type, name: v.name });
  }
  return map;
})();

function resolveFactorMeta(raw: string): { type: SparkRule["type"]; name: string } {
  const cleaned = cleanIdent(raw);
  const alias = FACTOR_ALIAS[cleaned];
  if (alias?.type && alias.type !== 7) return { type: alias.type, name: alias.name };
  const exact = factorMetaLookup.get(raw.trim().toLowerCase());
  if (exact) return exact;
  return { type: 4, name: raw.trim() };
}

function emptyFilterForConvert(base?: FilterState, uql = ""): FilterState {
  return {
    query: base?.query ?? "",
    tree: { join: "and", groups: [{ id: crypto.randomUUID(), join: "and", sparks: [] }] },
    main: { join: "and", groups: [{ id: crypto.randomUUID(), join: "and", sparks: [] }] },
    gp1: { join: "and", groups: [{ id: crypto.randomUUID(), join: "and", sparks: [] }] },
    gp2: { join: "and", groups: [{ id: crypto.randomUUID(), join: "and", sparks: [] }] },
    priorities: [],
    affinity: {
      targetCharaId: null,
      partnerVeteranId: base?.affinity?.partnerVeteranId ?? null,
      partnerCharaId: null,
      excludeSameCharacter: base?.affinity?.excludeSameCharacter ?? true,
      minAffinity: 0,
    },
    extras: {
      minG1Wins: 0,
      minWhiteCount: 0,
      minWhiteStars: 0,
      minBlueStars: 0,
      minPinkStars: 0,
      minRankScore: 0,
      scenarioIds: [],
      includeMainCharaIds: [],
      excludeMainCharaIds: [],
      includeParentCharaIds: [],
      excludeParentCharaIds: [],
      requiredWinSaddles: [],
    },
    uql,
    mode: "visual",
    sort: "whiteCount",
  };
}

function describeValueNode(v: ValueNode): string {
  if (v.kind === "num") return `${v.value}${v.isOcc ? "x" : ""}`;
  if (v.kind === "str") return `"${v.value}"`;
  if (v.kind === "ident") return v.raw;
  if (v.kind === "arith") return `(${describeValueNode(v.left)} ${v.op} ${describeValueNode(v.right)})`;
  return `${v.name}(...)`;
}

function describeExprNode(e: ExprNode): string {
  switch (e.kind) {
    case "bool": return String(e.value);
    case "not": return `not (${describeExprNode(e.child)})`;
    case "bin": return `(${describeExprNode(e.left)} ${e.op} ${describeExprNode(e.right)})`;
    case "cmp": return `${describeValueNode(e.left)} ${e.op} ${describeValueNode(e.right)}`;
    case "in": return `${describeValueNode(e.target)} ${e.negated ? "not in" : "in"} (...)`;
    case "has": return `${describeValueNode(e.target)} ${e.negated ? "does not have" : "has"} (...)`;
    case "priorityFn": return `${e.fn}(...)`;
    case "target": return `target = ${e.raw}`;
    case "partner": return `partner = ${e.raw}`;
  }
}

type ScopedSparkRule = {
  scope: "tree" | "main" | "gp1" | "gp2";
  rule: SparkRule;
};

function extractSparkComparison(node: ExprNode): ScopedSparkRule | null {
  if (node.kind !== "cmp") return null;
  if (node.right.kind !== "num" || node.right.isOcc) return null;
  if (node.op !== ">=" && node.op !== ">" && node.op !== "=") return null;

  let minStars = node.op === ">" ? Math.trunc(node.right.value) + 1 : Math.trunc(node.right.value);
  minStars = Math.max(1, Math.min(9, minStars));

  let scope: "tree" | "main" | "gp1" | "gp2" = "tree";
  let rawName = "";

  if (node.left.kind === "fn" && ["main", "gp1", "gp2"].includes(node.left.name)) {
    const arg = node.left.args[0];
    if (!arg || Array.isArray(arg)) return null;
    rawName = arg.kind === "ident" ? arg.raw : arg.kind === "str" ? arg.value : "";
    scope = node.left.name as "main" | "gp1" | "gp2";
  } else if (node.left.kind === "ident") {
    const c = cleanIdent(node.left.raw);
    // Exclude numeric summary fields handled by extras/affinity
    if (
      [
        "affinity",
        "affinity_score",
        "total_affinity",
        "followers",
        "follower_num",
        "white_count",
        "whites",
        "main_white_count",
        "parent_white_count",
        "white_stars",
        "white_stars_sum",
        "main_white_stars",
        "parent_white_stars",
        "blue_stars",
        "blue_stars_sum",
        "pink_stars",
        "red_stars",
        "pink_stars_sum",
        "red_stars_sum",
        "green_stars",
        "green_stars_sum",
        "race_white_count",
        "race_white_stars",
        "scenario_white_count",
        "scenario_white_stars",
        "wins",
        "g1_wins",
        "g1",
        "win_count",
        "saddles",
        "win_saddles",
        "win_saddle_count",
        "rank",
        "rank_score",
        "score",
        "parent_rank",
        "rating",
        "stat_speed",
        "stat_stamina",
        "stat_power",
        "stat_guts",
        "stat_wit",
        "scenario",
        "scenario_id",
        "id",
        "inheritance_id",
        "card_id",
        "chara_id",
        "main",
        "main_parent",
        "main_parent_id",
        "gp1",
        "gp1_id",
        "grandparent_1",
        "parent_left",
        "gp2",
        "gp2_id",
        "grandparent_2",
        "parent_right",
        "name",
      ].includes(c)
    ) {
      return null;
    }
    if (c.startsWith("main_")) {
      scope = "main";
      rawName = node.left.raw.replace(/^main\s+/i, "");
    } else if (c.startsWith("gp1_")) {
      scope = "gp1";
      rawName = node.left.raw.replace(/^gp1\s+/i, "");
    } else if (c.startsWith("gp2_")) {
      scope = "gp2";
      rawName = node.left.raw.replace(/^gp2\s+/i, "");
    } else {
      rawName = node.left.raw;
    }
  } else {
    return null;
  }

  if (!rawName.trim()) return null;
  const meta = resolveFactorMeta(rawName);
  const clampedMax = scope === "tree" ? 9 : 3;
  return {
    scope,
    rule: {
      id: crypto.randomUUID(),
      type: meta.type,
      kind: meta.name,
      minStars: Math.min(clampedMax, minStars),
    },
  };
}

function flattenBin(node: ExprNode, op: "and" | "or"): ExprNode[] {
  if (node.kind === "bin" && node.op === op) {
    return [...flattenBin(node.left, op), ...flattenBin(node.right, op)];
  }
  return [node];
}

function pushSparkGroup(nodeFilter: NodeFilter, group: SparkGroup) {
  if (nodeFilter.groups.length === 1 && nodeFilter.groups[0].sparks.length === 0) {
    nodeFilter.groups = [group];
  } else {
    nodeFilter.groups.push(group);
  }
}

export type UqlConvertResult = {
  ok: boolean;
  filter: FilterState;
  skipped: string[];
  error?: string;
};

/**
 * Convert a UQL query string back into a Visual Builder FilterState.
 * Unsupported clauses (e.g. arithmetic expressions or remote-only fields like Followers)
 * are returned cleanly in `skipped` instead of being silently lost.
 */
export function uqlToFilter(uql: string, base?: FilterState): UqlConvertResult {
  const trimmed = uql.trim();
  const filter = emptyFilterForConvert(base, uql);
  if (!trimmed) {
    return { ok: true, filter, skipped: [] };
  }

  try {
    const tokens = tokenizeUql(trimmed);
    const parser = new UqlParser(tokens);
    const ast = parser.parseAll();

    if (parser.targetCharaId) filter.affinity!.targetCharaId = parser.targetCharaId;
    if (parser.partnerCharaId) filter.affinity!.partnerCharaId = parser.partnerCharaId;
    if (parser.sortBy) filter.sort = parser.sortBy;

    const skipped: string[] = [];

    const addRuleToScope = (scope: "tree" | "main" | "gp1" | "gp2", rule: SparkRule) => {
      const targetNode = filter[scope]!;
      // Append into the first AND group if possible, else create new AND group
      const last = targetNode.groups[targetNode.groups.length - 1];
      if (last && last.join === "and") {
        last.sparks.push(rule);
      } else {
        pushSparkGroup(targetNode, {
          id: crypto.randomUUID(),
          join: "and",
          sparks: [rule],
        });
      }
    };

    const handleOrClause = (clause: ExprNode): boolean => {
      const branches = flattenBin(clause, "or");
      const simpleSparks = branches.map(extractSparkComparison);
      if (simpleSparks.every((s): s is ScopedSparkRule => s !== null)) {
        const scopes = new Set(simpleSparks.map((s) => s.scope));
        if (scopes.size === 1) {
          const scope = simpleSparks[0].scope;
          pushSparkGroup(filter[scope]!, {
            id: crypto.randomUUID(),
            join: "or",
            sparks: simpleSparks.map((s) => s.rule),
          });
          return true;
        }
      }

      // Check (A and B) or (C and D) on the same column
      const andBranches = branches.map((b) => flattenBin(b, "and").map(extractSparkComparison));
      if (andBranches.every((arr) => arr.every((s): s is ScopedSparkRule => s !== null))) {
        const scopes = new Set(andBranches.flatMap((arr) => arr.map((s) => s!.scope)));
        if (scopes.size === 1) {
          const scope = andBranches[0][0]!.scope;
          const nf = filter[scope]!;
          const hasExisting = nf.groups.some((g) => g.sparks.length > 0);
          if (!hasExisting) {
            nf.join = "or";
            nf.groups = andBranches.map((arr) => ({
              id: crypto.randomUUID(),
              join: "and",
              sparks: arr.map((s) => s!.rule),
            }));
            return true;
          }
        }
      }
      return false;
    };

    const applyLeaf = (node: ExprNode) => {
      if (node.kind === "bool") return;
      if (node.kind === "target") {
        if (node.charaId) filter.affinity!.targetCharaId = node.charaId;
        return;
      }
      if (node.kind === "partner") {
        if (node.charaId) filter.affinity!.partnerCharaId = node.charaId;
        return;
      }
      if (node.kind === "priorityFn") {
        for (const r of node.rules) {
          const meta = resolveFactorMeta(r.kind);
          filter.priorities!.push({ ...r, type: meta.type, kind: meta.name });
        }
        return;
      }
      if (node.kind === "bin" && node.op === "or") {
        if (!handleOrClause(node)) {
          skipped.push(describeExprNode(node));
        }
        return;
      }
      if (node.kind === "bin" && node.op === "and") {
        for (const child of flattenBin(node, "and")) applyLeaf(child);
        return;
      }

      const sparkHit = extractSparkComparison(node);
      if (sparkHit) {
        addRuleToScope(sparkHit.scope, sparkHit.rule);
        return;
      }

      if (node.kind === "cmp" && node.left.kind === "ident") {
        const c = cleanIdent(node.left.raw);
        const op = node.op;
        const numVal = node.right.kind === "num" && !node.right.isOcc ? node.right.value : null;
        const minInt = numVal !== null ? (op === ">" ? Math.trunc(numVal) + 1 : Math.trunc(numVal)) : null;

        if (minInt !== null && (op === ">=" || op === ">" || op === "=")) {
          if (["affinity", "affinity_score", "total_affinity"].includes(c)) {
            filter.affinity!.minAffinity = Math.max(filter.affinity!.minAffinity, minInt);
            return;
          }
          if (["white_count", "whites"].includes(c)) {
            filter.extras!.minWhiteCount = Math.max(filter.extras!.minWhiteCount, minInt);
            return;
          }
          if (["white_stars", "white_stars_sum"].includes(c)) {
            filter.extras!.minWhiteStars = Math.max(filter.extras!.minWhiteStars, minInt);
            return;
          }
          if (["blue_stars", "blue_stars_sum"].includes(c)) {
            filter.extras!.minBlueStars = Math.max(filter.extras!.minBlueStars, minInt);
            return;
          }
          if (["pink_stars", "red_stars", "pink_stars_sum", "red_stars_sum"].includes(c)) {
            filter.extras!.minPinkStars = Math.max(filter.extras!.minPinkStars, minInt);
            return;
          }
          if (["wins", "g1_wins", "g1", "win_count"].includes(c)) {
            filter.extras!.minG1Wins = Math.max(filter.extras!.minG1Wins, minInt);
            return;
          }
          if (["rank", "rank_score", "score", "parent_rank", "rating"].includes(c)) {
            filter.extras!.minRankScore = Math.max(filter.extras!.minRankScore, minInt);
            return;
          }
        }

        const rightText =
          node.right.kind === "str"
            ? node.right.value
            : node.right.kind === "ident"
              ? node.right.raw
              : node.right.kind === "num"
                ? String(node.right.value)
                : null;

        if (["scenario", "scenario_id"].includes(c) && rightText && op === "=") {
          const sid = resolveScenarioId(rightText);
          if (sid !== null && !filter.extras!.scenarioIds.includes(sid)) {
            filter.extras!.scenarioIds.push(sid);
            return;
          }
        }
        if (["main", "parent", "main_parent", "main_parent_id"].includes(c) && rightText && op === "=") {
          const cid = resolveCharacterId(rightText);
          if (cid !== null && !filter.extras!.includeMainCharaIds.includes(cid)) {
            filter.extras!.includeMainCharaIds.push(cid);
            return;
          }
        }
        if (["followers", "follower_num"].includes(c)) {
          skipped.push(`${describeExprNode(node)} (local dumps have 0 followers)`);
          return;
        }
      }

      if ((node.kind === "in" || node.kind === "has") && node.target.kind === "ident") {
        const c = cleanIdent(node.target.raw);
        const vals = node.items
          .filter((i): i is { kind: "val"; value: string | number } => i.kind === "val")
          .map((i) => i.value);

        if (["scenario", "scenario_id"].includes(c) && !node.negated) {
          for (const v of vals) {
            const sid = resolveScenarioId(v);
            if (sid !== null && !filter.extras!.scenarioIds.includes(sid)) {
              filter.extras!.scenarioIds.push(sid);
            }
          }
          return;
        }
        if (["main", "parent", "main_parent", "main_parent_id"].includes(c)) {
          const targetArr = node.negated ? filter.extras!.excludeMainCharaIds : filter.extras!.includeMainCharaIds;
          for (const v of vals) {
            const cid = resolveCharacterId(v);
            if (cid !== null && !targetArr.includes(cid)) targetArr.push(cid);
          }
          return;
        }
        if (["characters", "parents", "parent_id"].includes(c)) {
          const targetArr = node.negated ? filter.extras!.excludeParentCharaIds : filter.extras!.includeParentCharaIds;
          for (const v of vals) {
            const cid = resolveCharacterId(v);
            if (cid !== null && !targetArr.includes(cid)) targetArr.push(cid);
          }
          return;
        }
        if (["race_wins", "win_saddles", "main_race_wins", "main_win_saddles"].includes(c) && !node.negated) {
          for (const v of vals) {
            const sid = resolveSaddleId(v);
            if (sid !== null && !filter.extras!.requiredWinSaddles.includes(sid)) {
              filter.extras!.requiredWinSaddles.push(sid);
            }
          }
          return;
        }
        if (!node.negated && ["white", "white_sparks", "main_white_factors", "main_has", "tree", "all"].includes(c)) {
          const scope = c.startsWith("main") ? "main" : c.startsWith("gp1") ? "gp1" : c.startsWith("gp2") ? "gp2" : "tree";
          const mode = node.kind === "has" ? node.mode : "or";
          const sparks: SparkRule[] = vals.map((v) => {
            const meta = resolveFactorMeta(String(v));
            return {
              id: crypto.randomUUID(),
              type: meta.type,
              kind: meta.name,
              minStars: 1,
            };
          });
          if (sparks.length > 0) {
            pushSparkGroup(filter[scope]!, {
              id: crypto.randomUUID(),
              join: mode === "all" ? "and" : "or",
              sparks,
            });
            return;
          }
        }
      }

      skipped.push(describeExprNode(node));
    };

    if (ast) {
      for (const top of flattenBin(ast, "and")) {
        applyLeaf(top);
      }
    }

    return { ok: true, filter, skipped };
  } catch (err) {
    return {
      ok: false,
      filter,
      skipped: [],
      error: err instanceof Error ? err.message : "Invalid UQL syntax",
    };
  }
}
