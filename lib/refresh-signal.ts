/** Said on `window` once a person's own refresh has finished: a pull down on the task list (ADEV-1750). */
export const REFRESHED_EVENT = "astrid:refreshed"

export const signalRefreshed = () => window.dispatchEvent(new Event(REFRESHED_EVENT))
