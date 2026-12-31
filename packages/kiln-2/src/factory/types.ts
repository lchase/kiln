import type { Check, Field } from './checks.js'
import type { Problem } from './problem.js'
import type { Rule } from './rules.js'
import type { PostSources } from '../posted-review.js'
import type { ReviewSources } from '../review.js'

export type JsonSchema = Record<string, unknown>

/** A factory that passed every check. */
export interface Factory {
  /** Names the exact contents of the files it was read from. */
  version: string
  name: string
  repositories: Repository[]
  workers: Worker[]
  /** Missing when the factory has no blueprint, or takes it from a shared one. */
  workflow?: Group
  /** What a task goes through when its open pull request needs more work. Without it, Kiln only takes note. */
  round?: Group
  /** How many rounds one pull request gets before it comes to you. Set when there is a `round`. */
  maxRounds?: number
  /** Whose comments on the pull request Kiln answers. */
  comments?: AnsweredComments
  /** The kinds of work that Kiln finds by itself. An item that fits several goes to the first. */
  automations: Automation[]
  /** What finished work is judged by, for you to see how the factory does. They change nothing about how work is done. */
  scorers: Scorer[]
  /** Valid parts of the spec that this factory uses and Kiln can't run yet. A task must not start while there are any. */
  notYet: Problem[]
}

/** One kind of work, from `automations/<name>/automation.md`. */
export interface Automation {
  name: string
  /** When false, nothing new starts. What started goes on. */
  enabled: boolean
  /** What it looks for, in the spec's words: open issues with a label, pull requests that ask for your review, those that
   * a bot opened to update a dependency, or a set time. */
  event: 'issue_labeled' | 'pull_request_review_requested' | 'pull_request_opened' | 'cron_fired'
  /** For a schedule: its times, and the time zone they are in, which can be `local`. */
  schedule?: { cron: string; timeZone: string }
  /** The stage at the top of the blueprint where its tasks begin. Without it, where all others do. */
  stage?: string
  /** An open issue with any of these is ready. */
  labels: string[]
  /** For review requests: the teams whose requests count too, besides those that name you. */
  teams?: string[]
  /** For issues: the bots whose issues are taken in too. */
  trustedBots?: string[]
  /** For dependency updates: the bots that open them. */
  authors?: string[]
  /** By `owner/name`. Without it, every one in the factory. */
  repositories?: string[]
  /** The most tasks it may add in any 24 hours. */
  newTasksPerDay?: number
  /** For issues: up to this many that name the same Sonar rule, in the same repository, become one task. */
  sameRule?: number
  /** What its agents are told about this kind of work. For a schedule, all that they are told. */
  prompt: string
}

/** From `scorers/<slug>/scorer.md`. With neither `stages` nor `workers`, it is about whole tasks. */
export interface Scorer {
  name: string
  description?: string
  /** The stages whose work it judges, each time that they finish. */
  stages?: string[]
  /** The same for every stage that one of these does. */
  workers?: string[]
  /** What the agent can choose from. */
  labels: ScoreLabel[]
  /** Work passes with a label that has at least this score. */
  passingScore: number
  /** How much of the work it judges, in percent. */
  samplingRate: number
  model?: string
  /** What good work looks like. */
  rubric: string
}

export interface ScoreLabel {
  value: string
  /** From 0 to 1. */
  score: number
  description?: string
}

export interface AnsweredComments {
  /** The bots, by their names on GitHub. */
  from: string[]
  /** Also those of people who may write to the repository. They get no answer that you haven't seen. */
  people: boolean
  /** Where a round leaves its answers: a list, each with `comment`, `fixed` and `reply`. */
  answers: Field
}

export interface Repository {
  owner: string
  name: string
  codeForge?: string
  /** The shuru checkpoint that its agents start from. Default: the one in `config.json`. */
  checkpoint?: string
  /** Websites that may be reached for it, besides those in `config.json`. */
  allow?: string[]
  /** Commands that Kiln runs before the first agent works on a copy of the files. */
  setup?: string[]
  /** Commands that show whether the work is right. */
  checks?: string[]
}

export interface Worker {
  name: string
  role: string
  model?: string
  prompt: string
  /** What it can use: its own skills, the factory's, and those from other repositories. */
  skills: Skill[]
}

export interface Skill {
  name: string
  /** Its folder in the factory. */
  dir: string
}

/** Stages with a start and an end, led by one worker. */
export interface Group {
  worker: string
  start: Route[]
  stages: Stage[]
  /** All stages run at the same time. Each has its own copy of the task's files, and only its answer is kept. */
  parallel: boolean
  /** For the whole blueprint of a task that only reads somebody's change. Nothing is ever pushed or brought up to date. */
  readsOnly?: boolean
}

interface StageBase {
  name: string
  displayName?: string
  inputs?: string
  outputs?: string
  gates: Gate[]
  to: Route[]
}

export interface WorkStage extends StageBase {
  kind: 'work'
  worker: string
  prompt: string
  artifacts: Artifact[]
  /** What Kiln finds out itself about its answer. */
  checks: Check[]
  /** For a stage that checks the ticket: where its answer has the acceptance criteria, and what is missing. */
  ticket?: { criteria: Field; missing: Field }
  /** For a stage that judges a dependency update: the output with its verdict. */
  verdict?: string
  /** For a stage that finds out whether a vulnerability affects the repository: the output with its answer. */
  vulnerability?: string
  /** The output with a decision about each issue of the task. */
  perIssue?: string
  /** The output with a list for you to tick. Each ticked one becomes a task. */
  suggests?: string
  /** How often Kiln runs the checks on the same code first, to see which end differently. */
  repeatChecks?: number
  /** The checks have to pass before it as well, and it may change no test and silence no tool. */
  keepsBehavior?: true
  /** The output with the title and text of the pull request, which then shows nothing else that agents wrote. */
  publishes?: string
  /** Which files it hands over besides that, in words. Without this, none. */
  files?: string
  /** The skill that starts it, as if you had typed its name. */
  lead?: Skill
  /** The other skills that its agents can use. */
  skills: Skill[]
  /** How many questions its agents may ask in one task. */
  maxQuestions: number
  /** Kiln's own: the lead of the group chooses where the work goes next. It isn't in the blueprint. */
  decides?: true
  /** The repository's checks may fail after this stage. */
  skipsChecks?: boolean
}

export interface GroupStage extends StageBase {
  kind: 'group'
  group: Group
}

/** Its stages come from a shared blueprint, which Kiln can't fetch yet. */
export interface SharedStage extends StageBase {
  kind: 'shared'
}

export type Stage = WorkStage | GroupStage | SharedStage

/** An approval. */
export interface Gate {
  name: string
  when?: string
  prompt: string
  outputs: string
  /** For an approval of finished work: where the stages left what it is judged by. */
  review?: ReviewSources
  /** For the review of somebody else's pull request: where the stage left what to post on GitHub. */
  post?: PostSources
}

/** Something a stage must produce, with the schema it is checked against. */
export interface Artifact {
  name: string
  file: string
  schema: JsonSchema
}

/** One possible next stage. With neither `rule` nor `otherwise`, `when` is for the lead of the group to judge. */
export interface Route {
  /** A stage in the same group, or `end`. */
  to: string
  when?: string
  rule?: Rule
  maxVisits?: number
  otherwise: boolean
  /** Only on a way out of the blueprint: the task ends there without a pull request. */
  pullRequest?: false
  /** What such a task ended with, in a few words. */
  outcome?: string
}
