import type { BoardPayload } from "@/lib/types";
import { usePoll } from "./use-poll";

export function useBoard(): { board: BoardPayload | undefined; failed: boolean; refresh: () => void } {
  const { data, failed, refresh } = usePoll<BoardPayload>("/api/board");
  return { board: data, failed, refresh };
}
