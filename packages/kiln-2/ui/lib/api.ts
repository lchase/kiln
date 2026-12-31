import { createContext, useContext, useEffect, useState } from 'react'
import type { FactoryVersion, VersionChange } from '../../src/factory-versions.js'
import type { AddedPlan, FolderFile, TicketPlanDetails, TicketPlanSummary } from '../../src/plan.js'
import type { ComparisonLimits, ComparisonNow, ComparisonPreview, TakeOver } from '../../src/comparisons.js'
import type { AddedPastTasks, RerunSummary } from '../../src/past-tasks.js'
import type { FinishedTask } from '../../src/results.js'
import type { ImprovementDetails, WaitingSuggestion } from '../../src/improvements.js'
import type { ProblemDetails, ProblemsNow } from '../../src/problems.js'
import type { SetbacksNow } from '../../src/setbacks.js'
import type { NewTest, TestPlan } from '../../src/suggestion-tests.js'
import type { ScoresNow } from '../../src/scores.js'
import type { AddedFile, Answer, FactorySummary, FileDiff, FollowInfo, MainNews, PlanLimits, PullNews, SetupProblem, SourceStatus, Task, TaskChanges, TaskDetails, TaskSummary, VisitActivity } from '../../src/task.js'
import type { WorkflowDetails } from '../../src/workflow.js'

/** Asks Kiln, and throws with its own explanation when it refuses. */
async function call<T>(target: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api/${target}`, init)
  } catch (err) {
    if (init?.signal?.aborted) throw err
    throw new Error("Kiln didn't answer. Check that it is still running.")
  }
  const body = (await res.json()) as T & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `Kiln answered with ${res.status}`)
  return body
}

const post = <T>(target: string, body: object) =>
  call<T>(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export const addTask = (task: { repo: string; title: string; text: string }) => post<{ task: Task }>('tasks', task)
export const addFile = (repo: string, file: { name: string; text: string }) => post<AddedFile>('tasks', { repo, file })
export const addLink = (link: string) => post<AddedFile>('tasks', { link })
export const addFolder = (repo: string, folder: string, files: FolderFile[]) => post<AddedPlan>('plans', { repo, folder, files })
/** After one of these, every part of the page that shows a plan asks for it again. */
async function changePlan<T>(id: number, action: string, body = {}): Promise<T> {
  const answer = await post<T>(`plans/${id}/${action}`, body)
  window.dispatchEvent(new Event(PLANS_CHANGED))
  return answer
}
const PLANS_CHANGED = 'kiln:plans'
const KINDS_CHANGED = 'kiln:kinds'
export const removePlan = (id: number) => changePlan(id, 'remove')
export const checkPlan = (id: number) => changePlan<TicketPlanDetails>(id, 'check')
export const waitsForNothing = (id: number, ticket: string, is: boolean) => changePlan(id, 'waits-for-nothing', { ticket, is })
export const checkTickets = (id: number) => changePlan(id, 'check-tickets')
export const approvePlan = (id: number, seen: string, spendLimit?: number) => changePlan(id, 'approve', { seen, spendLimit })
export const takeOverChanges = (id: number, seen: string) => changePlan(id, 'take-over', { seen })
export const leaveChanges = (id: number) => changePlan(id, 'leave-changes')
export const answerRelease = (id: number, blocker: string, version?: string) => changePlan(id, 'released', { blocker, version })
export const answerLost = (id: number, blocker: string, answer: 'go on' | 'cancel') => changePlan(id, 'lost', { blocker, answer })
export const pausePlan = (id: number) => changePlan(id, 'pause')
export const goOnPlan = (id: number) => changePlan(id, 'go-on')
export const endPlan = (id: number) => changePlan(id, 'end')
export const limitPlan = (id: number, usd: number | null) => changePlan(id, 'limit', { usd })
export const leavePlan = (id: number) => changePlan(id, 'later')
export const seenPlan = (id: number) => changePlan(id, 'seen')
export const answerApproval = (id: number, answer: { approval: string; answer: Answer; note: string; picked?: string[] }) => post(`tasks/${id}/answer`, answer)
export const replyToQuestion = (id: number, reply: { question: string; answer: string }) => post(`tasks/${id}/reply`, reply)
export const acceptTicket = (id: number, ticket: { visit: string; note: string }) => post(`tasks/${id}/accept-ticket`, ticket)
export const retryTask = (id: number, how: { position: number; note: string; rounds?: number }) => post(`tasks/${id}/retry`, how)
export const putAside = (id: number) => post(`tasks/${id}/put-aside`, {})
export const takeOver = (id: number) => post(`tasks/${id}/take-over`, {})
export const answerReady = (id: number, ready: boolean) => post(`tasks/${id}/ready`, { ready })
export const answerRound = (id: number, answer: { asked: number; answer: 'approve' | 'revise'; note?: string; replies?: { comment: number; reply: string }[] }) => post(`tasks/${id}/round`, answer)
export const goOnNow = () => post('limits/go-on', {})
/** Whether undoing it later wasn't Kiln's fault. */
export const excuseUndone = (id: number, excused: boolean) => post(`tasks/${id}/undone`, { excused })
export const handBack = (id: number) => post(`tasks/${id}/hand-back`, {})

export interface LiveTasks {
  /** Newest first. Undefined until Kiln has sent them. */
  tasks?: TaskSummary[]
  connected: boolean
}

/** Every task, kept up to date by Kiln. */
export function useLiveTasks(): LiveTasks {
  const [byId, setById] = useState<ReadonlyMap<number, TaskSummary>>()
  const [connected, setConnected] = useState(true)

  useEffect(() => {
    let events: EventSource | undefined
    // A browser allows only six open connections to one server, over all tabs. So a hidden tab lets go of its own, and
    // gets every task again when it is shown.
    const follow = () => {
      events?.close()
      if (document.hidden) return
      events = new EventSource('/api/events')
      events.onopen = () => setConnected(true)
      events.onerror = () => {
        setConnected(false)
        // The browser tries again by itself, except after an answer that isn't a stream.
        if (events?.readyState === EventSource.CLOSED) setTimeout(follow, 2000)
      }
      events.onmessage = ({ data }: MessageEvent<string>) => {
        const changed = JSON.parse(data) as TaskSummary[]
        setById((before) => new Map([...(before ?? []), ...changed.map((task) => [task.id, task] as const)]))
      }
    }
    follow()
    document.addEventListener('visibilitychange', follow)
    return () => {
      document.removeEventListener('visibilitychange', follow)
      events?.close()
    }
  }, [])

  return { tasks: byId && [...byId.values()].sort((a, b) => b.id - a.id), connected }
}

export type Loaded<T> = { data?: T; error?: string }

function useLoaded<T>(target: string, version: number): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({})
  useEffect(() => {
    const abort = new AbortController()
    call<T>(target, { signal: abort.signal })
      .then((data) => setState({ data }))
      .catch((err: Error) => {
        if (!abort.signal.aborted) setState((before) => ({ ...before, error: err.message }))
      })
    return () => abort.abort()
  }, [target, version])
  return state
}

/** Whether a page shows one of your own tasks or a rerun of one. They have numbers of their own, so the same number can be both. */
export type TaskKind = 'tasks' | 'reruns'
export const ShownKind = createContext<TaskKind>('tasks')
/** For what a page does with its own task beside loading it. */
export function useShown() {
  const kind = useContext(ShownKind)
  return {
    /** Where the changed lines of one file are, for `useDiff`. */
    diffOf: (id: number, file: string, round?: number) => changesOf(kind, id, { file }, round),
    /** A file that a stage handed over. */
    fileUrl: (id: number, visit: string, name: string) => `/api/files?${new URLSearchParams({ task: String(id), visit, name, ...(kind === 'reruns' ? { rerun: 'yes' } : {}) })}`,
    cancel: (id: number) => post(`${kind}/${id}/cancel`, {}),
  }
}

/** `version` is the task's latest history entry, as for `useTask`. */
const changesOf = (kind: TaskKind, id: number, query: Record<string, string>, round?: number) => `${kind}/${id}/changes?${new URLSearchParams({ ...query, ...(round !== undefined && { round: String(round) }) })}`
/** With `round`, only what that round on the pull request changed. */
export const useChanges = (id: number, version: number, round?: number) => useLoaded<TaskChanges>(changesOf(useContext(ShownKind), id, {}, round), version)
export const useDiff = (target: string, version: number) => useLoaded<FileDiff>(target, version)

/** What new tasks run on, in full. */
export const useWorkflow = () => useLoaded<WorkflowDetails>('workflow', 0)
export const useFactory = () => useLoaded<FactorySummary>('factory', 0)

/** Asks again now and then, for what changes without a task changing. */
function usePolled<T>(target: string, everyMs = 10_000, changedBy?: string): Loaded<T> {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const askAgain = () => setVersion((before) => before + 1)
    const timer = setInterval(() => {
      if (!document.hidden) askAgain()
    }, everyMs)
    if (changedBy) window.addEventListener(changedBy, askAgain)
    return () => {
      clearInterval(timer)
      if (changedBy) window.removeEventListener(changedBy, askAgain)
    }
  }, [everyMs, changedBy])
  return useLoaded(target, version)
}

const activity = (kind: TaskKind, id: number, visit: string) => `${kind}/${id}/activity?${new URLSearchParams({ visit })}`
/** What the agent of a visit does, while it is at work. */
export const useLiveActivity = (id: number, visit: string) => usePolled<VisitActivity>(activity(useContext(ShownKind), id, visit), 3000)
/** The same once it has ended, when nothing changes any more. */
export const useActivity = (id: number, visit: string) => useLoaded<VisitActivity>(activity(useContext(ShownKind), id, visit), 0)

/** What is new on the main branch, for a task that waits. */
export const useMainNews = (id: number) => usePolled<{ news?: MainNews }>(`tasks/${id}/main`)
/** What is new on somebody else's pull request since Kiln read it. Seldom, because each time is a question to GitHub. */
export const usePullNews = (id: number) => usePolled<{ news?: PullNews }>(`tasks/${id}/pull-news`, 60_000)
export const answerReview = (id: number, answer: { approval: string; answer: 'post' | 'nothing' | 'again'; opening?: string; comments?: { index: number; text: string }[]; note?: string; seen?: string }) =>
  post<{ task: Task }>(`tasks/${id}/review`, answer)
/** How following the task's pull request is going. */
export const useFollowInfo = (id: number) => usePolled<FollowInfo>(`tasks/${id}/pull-request`)
export const useSources = () => usePolled<{ sources: SourceStatus[] }>('sources', undefined, KINDS_CHANGED)
/** Stops one kind of work from starting anything new, or has it go on. */
export async function pauseKind(source: string, automation: string | undefined, paused: boolean): Promise<void> {
  await post('automations/pause', { source, automation, paused })
  window.dispatchEvent(new Event(KINDS_CHANGED))
}
/** Starts a schedule now, whatever its times. */
export async function runNow(automation: string): Promise<void> {
  await post('automations/run', { automation })
  window.dispatchEvent(new Event(KINDS_CHANGED))
}
/** The limits of your Claude plan. Nothing with an API key. */
export const useLimits = () => usePolled<PlanLimits>('limits')
/** Tickets that were handed over together, oldest first. */
export const usePlans = () => usePolled<{ plans: TicketPlanSummary[] }>('plans', undefined, PLANS_CHANGED)
export const usePlan = (id: number) => usePolled<TicketPlanDetails>(`plans/${id}`, undefined, PLANS_CHANGED)
export const useSetup = () => usePolled<{ problems: SetupProblem[] }>('setup')

/** Every task that has ended or failed, with what it took. `version` changes with the tasks. */
export const useFinished = (version: number) => useLoaded<{ tasks: FinishedTask[] }>('results', version)

/** What didn't go through at once in work that has ended, newest first. */
export const useSetbacks = (version: number) => useLoaded<SetbacksNow>('setbacks', version)

const PROBLEMS_CHANGED = 'kiln:problems'
/** What goes wrong again and again. */
export const useProblems = () => usePolled<ProblemsNow>('problems', 5000, PROBLEMS_CHANGED)
export const useProblem = (id: number) => usePolled<ProblemDetails>(`problems/${id}`, 5000, PROBLEMS_CHANGED)
async function changeProblems<T = ProblemsNow>(target: string, body: object, of = 'problems'): Promise<T> {
  const answer = await post<T>(`${of}/${target}`, body)
  window.dispatchEvent(new Event(PROBLEMS_CHANGED))
  return answer
}
/** Has an agent sort what belongs to no problem yet. */
export const groupSetbacks = () => changeProblems('group', {})
export const nameProblem = (id: number, name: string) => changeProblems(`${id}/name`, { name })
export const setNoProblem = (id: number, isNone: boolean) => changeProblems(`${id}/none`, { isNone })
/** Puts findings in another problem, or in a new one with this name. */
export const moveFindings = (id: number, findings: string[], to: number | string) => changeProblems<ProblemsNow & { to: number }>(`${id}/move`, { findings, to })

/** Has an agent write a change to your factory against a problem. */
export const suggestImprovement = (problem: number) => changeProblems(`${problem}/suggest`, {})
export const editImprovement = (id: number, file: string, text: string) => changeProblems<ImprovementDetails>(`${id}/edit`, { file, text }, 'improvements')
/** Makes a task of what is to be done in the repository. */
export const makeTicket = (id: number, ticket: { title: string; text: string }) => changeProblems<ImprovementDetails>(`${id}/task`, ticket, 'improvements')
/** Suggestions that need you. */
export const useWaitingSuggestions = () => usePolled<{ waiting: WaitingSuggestion[] }>('improvements', undefined, PROBLEMS_CHANGED)
/** `seen` are the two versions whose difference you looked at. */
export const takeOverImprovement = (id: number, seen: { from: string; to: string }) => changeProblems<ImprovementDetails>(`${id}/take-over`, seen, 'improvements')
/** The same for taking it out again. */
export const takeOutImprovement = (id: number, seen: { from: string; to: string }) => changeProblems<ImprovementDetails>(`${id}/take-out`, seen, 'improvements')
export const declineImprovement = (id: number, reason: string) => changeProblems<ImprovementDetails>(`${id}/decline`, { reason }, 'improvements')
/** What a suggestion can be tried on. */
export const useTestPlan = (id: number) => useLoaded<TestPlan>(`improvements/${id}/test`, 0)
export const startTest = (id: number, test: NewTest) => post<{ id: number }>(`improvements/${id}/test`, test)
/** Where the changed lines of one file are, for `useDiff`. */
export const diffOfImprovement = (id: number, { from, to }: { from: string; to: string }, file: string) => `improvements/${id}/diff?${new URLSearchParams({ from, to, file })}`

/** After one of these, every part of the page that shows sets asks for them again. */
async function changeSets(target: string, body: object): Promise<AddedPastTasks> {
  const answer = await post<AddedPastTasks>(target, body)
  window.dispatchEvent(new Event(SETS_CHANGED))
  return answer
}
const SETS_CHANGED = 'kiln:sets'
/** Your sets of finished tasks. */
export const useSets = () => usePolled<AddedPastTasks>('sets', 60_000, SETS_CHANGED)
/** The new set is the last one in the answer. */
export const createSet = (name: string) => changeSets('sets', { name })
export const renameSet = (id: number, name: string) => changeSets(`sets/${id}/name`, { name })
export const removeSet = (id: number) => changeSets(`sets/${id}/remove`, {})
export const addToSet = (id: number, tasks: number[]) => changeSets(`sets/${id}/add`, { tasks })
/** The past tasks that ran again, newest first. */
export const useReruns = () => usePolled<{ reruns: RerunSummary[] }>('reruns', 5_000, SETS_CHANGED)
/** Without a folder or a version, on your factory as it is now. */
export async function runAgain(set: number, task: number, factory: PickedFactory): Promise<{ id: number }> {
  const answer = await post<{ id: number }>('reruns', { set, task, ...factory })
  window.dispatchEvent(new Event(SETS_CHANGED))
  return answer
}
/** What picks a factory: its folder, a version of yours, or neither for yours as it is now. */
export interface PickedFactory {
  folder?: string
  version?: string
}
export const useComparisons = () => usePolled<{ comparisons: ComparisonNow[] }>('comparisons', 5_000, SETS_CHANGED)
export const previewComparison = (set: number, setups: PickedFactory[]) => post<ComparisonPreview>('comparisons/preview', { set, setups })
export const diffOfSetups = ([from, to]: ComparisonPreview['setups'], file: string) => `comparisons/diff?${new URLSearchParams({ from: from.version, to: to.version, file })}`
export const startComparison = (set: number, setups: PickedFactory[], times: number, limits: ComparisonLimits) => post<{ id: number }>('comparisons', { set, setups, times, limits })
export async function changeComparison(id: number, what: 'stop' | 'go-on', limits?: ComparisonLimits): Promise<void> {
  await post(`comparisons/${id}/${what}`, limits ? { limits } : {})
  window.dispatchEvent(new Event(SETS_CHANGED))
}
export async function runMore(id: number, times: number): Promise<void> {
  await post(`comparisons/${id}/run-more`, { times })
  window.dispatchEvent(new Event(SETS_CHANGED))
}
/** What it would mean to use one of the two in your factory folder. */
export const useAdoption = (id: number, setup: 0 | 1) => useLoaded<TakeOver>(`comparisons/${id}/take-over?setup=${setup}`, 0)
export const adoptFactory = (id: number, setup: 0 | 1, seen: string) => post(`comparisons/${id}/take-over`, { setup, seen })
export const takeOutOfSet = (id: number, task: number) => changeSets(`sets/${id}/take-out`, { tasks: [task] })

const SCORES_CHANGED = 'kiln:scores'
/** What agents said about finished work. */
export const useScores = () => usePolled<ScoresNow>('scores', 10_000, SCORES_CHANGED)
/** Says which label fits, or with null nothing any more. */
export async function sayScore(id: number, label: string | null): Promise<void> {
  await post(`scores/${id}`, { label })
  window.dispatchEvent(new Event(SCORES_CHANGED))
}

/** Every version of the factory, oldest first. */
export const useVersions = (version: number) => useLoaded<{ versions: FactoryVersion[] }>('versions', version)
export const nameVersion = (version: string, name: string) => post<{ versions: FactoryVersion[] }>('versions/name', { version, name })
/** Where the changed lines of one file between two versions of the factory are, for `useDiff`. */
export const diffOfVersions = (from: string, to: string, file: string) => `versions/change?${new URLSearchParams({ from, to, file })}`
export const useVersionChange = (from: string, to: string) => useLoaded<VersionChange>(`versions/change?${new URLSearchParams({ from, to })}`, 0)

/** `position` is the task's latest history entry. A new one loads it again. */
export const useTask = (id: number, position: number) => useLoaded<TaskDetails>(`${useContext(ShownKind)}/${id}`, position)

/** The time, for durations that are still running. */
export function useNow(everyMs = 1000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}
