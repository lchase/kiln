import { useState } from 'react'

export type TasksView = 'list' | 'board'

const STORAGE_KEY = 'kiln2.tasks-view'

/** How you looked at the tasks last, on this computer. The list at first. */
export function useTasksView(): [TasksView, (view: TasksView) => void] {
  const [view, setView] = useState(savedView)
  const change = (next: TasksView) => {
    setView(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // It still changes, it just is not remembered.
    }
  }
  return [view, change]
}

function savedView(): TasksView {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'board' ? 'board' : 'list'
  } catch {
    return 'list'
  }
}
