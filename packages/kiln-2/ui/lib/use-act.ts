import { useState } from 'react'

/** For a button that has Kiln do something: whether that is still going on, and why Kiln refused it. */
export function useAct() {
  const [isBusy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true)
    setProblem(undefined)
    try {
      await what()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setBusy(false)
  }
  return { isBusy, problem, act }
}
