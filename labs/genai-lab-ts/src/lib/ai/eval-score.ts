// Stage 7: rule-based scoring. A pure function that judges one task against one eval case by three rules
// (ADR 7-7). The same input always gives the same result, and the
// input is not changed.
// Only erasable syntax: Node runs this file through its type stripping, and tsconfig.json
// (`erasableSyntaxOnly`, `verbatimModuleSyntax`) makes `mise run typecheck` enforce it.
// The only imports are types, so this module loads nothing at run time: no model and no other module.
import type { EvalCase } from "./eval-cases.ts";
import type { Task } from "./extract-task.ts";

export const RULE_NAMES = ["priority-match", "due-date-match", "title-words"] as const;
export type RuleName = (typeof RULE_NAMES)[number];

type Priority = Task["priority"];

/**
 * What one rule found. The result may be shown, so it holds only priorities, dates and a count: never the
 * title, a word of the case or the sentence.
 */
export type RuleResult =
  | {
      readonly rule: "priority-match";
      readonly passed: boolean;
      readonly expected: Priority;
      readonly actual: Priority;
    }
  | {
      readonly rule: "due-date-match";
      readonly passed: boolean;
      readonly expected: string | null;
      readonly actual: string | null;
    }
  | { readonly rule: "title-words"; readonly passed: boolean; readonly missingWords: number };

export interface ScoredCase {
  readonly caseId: string;
  /** True when every rule passed. */
  readonly passed: boolean;
  /** One result for each rule, in the order of `RULE_NAMES`. */
  readonly rules: readonly [RuleResult, RuleResult, RuleResult];
}

/** Judges `task` by the expectations of `evalCase`. */
export function scoreTask(task: Task, evalCase: EvalCase): ScoredCase {
  const { priority, dueDate, titleWords } = evalCase.expected;
  // A model words a title its own way, so the rule asks only that each word occurs somewhere in it.
  const title = task.title.toLowerCase();
  const missingWords = titleWords.filter((word) => !title.includes(word.toLowerCase())).length;
  const rules: ScoredCase["rules"] = [
    {
      rule: "priority-match",
      passed: task.priority === priority,
      expected: priority,
      actual: task.priority,
    },
    {
      rule: "due-date-match",
      // A date and `null` are never equal, whichever side holds the date.
      passed: task.dueDate === dueDate,
      expected: dueDate,
      actual: task.dueDate,
    },
    { rule: "title-words", passed: missingWords === 0, missingWords },
  ];
  return { caseId: evalCase.id, passed: rules.every((result) => result.passed), rules };
}
