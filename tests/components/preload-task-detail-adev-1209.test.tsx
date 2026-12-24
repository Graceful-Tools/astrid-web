import { describe, it, expect, vi } from "vitest"

const loaded = vi.fn()
vi.mock("@/components/task-detail", () => {
  loaded()
  return { TaskDetail: () => null }
})

describe("ADEV-1209: task detail chunk is requested before the first tap lands", () => {
  it("preloadTaskDetail starts the import and is safe to repeat", async () => {
    const { preloadTaskDetail } = await import("@/components/TaskManager/lazy-panels")
    expect(loaded).not.toHaveBeenCalled()
    preloadTaskDetail()
    preloadTaskDetail()
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1))
  })
})
