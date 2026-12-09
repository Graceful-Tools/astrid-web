import { describe, it, expect } from "vitest"
import { applyBoardLiveFilters } from "@/lib/board-live-filters"
import { matchesInListsFilter, inListsFilterFor, inListsFilterListId } from "@/lib/in-lists-filter"
import type { Task } from "@/types/task"

// ADEV-701: "in lists" works on the board, against a regular list and a label list (core rule D76).
const task = (id: string, listIds: string[], extra: Partial<Task> = {}) =>
  ({
    id, title: id, priority: 0, completed: false, assigneeId: null, dueDateTime: null,
    lists: listIds.map(listId => ({ id: listId })), listIds, ...extra,
  }) as unknown as Task

const none = { priority: [], assignee: [], dueDate: "all" as const }
const tasks = [task("a", ["board", "other"]), task("b", ["board"]), task("c", ["board", "label"]), task("d", [])]

describe("in lists on the board (ADEV-701)", () => {
  it("keeps only cards also in the chosen list", () => {
    expect(applyBoardLiveFilters(tasks, { ...none, inLists: "list:other" }).map(t => t.id)).toEqual(["a"])
  })

  it("works against a label list", () => {
    expect(applyBoardLiveFilters(tasks, { ...none, inLists: "list:label" }).map(t => t.id)).toEqual(["c"])
  })

  it("in_list and not_in_list keep what the list view keeps", () => {
    expect(applyBoardLiveFilters(tasks, { ...none, inLists: "in_list" }).map(t => t.id)).toEqual(["a", "b", "c"])
    expect(applyBoardLiveFilters(tasks, { ...none, inLists: "not_in_list" }).map(t => t.id)).toEqual(["d"])
  })

  it("keeps every card for dont_filter, nothing, and a value this build does not know", () => {
    for (const inLists of ["dont_filter", null, undefined, "something_new"]) {
      expect(applyBoardLiveFilters(tasks, { ...none, inLists }).map(t => t.id)).toEqual(["a", "b", "c", "d"])
    }
  })

  it("combines with the other filters", () => {
    const set = [task("p", ["x"], { priority: 3 }), task("q", ["x"], { priority: 1 })]
    expect(applyBoardLiveFilters(set, { ...none, priority: [3], inLists: "list:x" }).map(t => t.id)).toEqual(["p"])
  })

  it("the list view and the board share one matcher", () => {
    expect(tasks.filter(t => matchesInListsFilter(t, "list:board")).map(t => t.id)).toEqual(["a", "b", "c"])
  })

  it("encodes and decodes a named list", () => {
    expect(inListsFilterFor("abc")).toBe("list:abc")
    expect(inListsFilterListId("list:abc")).toBe("abc")
    expect(inListsFilterListId("in_list")).toBeNull()
  })
})
