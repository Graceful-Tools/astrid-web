// An in-memory stand-in for the one table lib/reminder-snooze.ts reads and writes.
//
// The snooze rule — refuse another's reminder, move `scheduledFor` to now plus the minutes, keep
// the first `originalScheduledFor` — sits between two queries, so running it needs something
// answering `ReminderQueue.where({ id }).first()` and `.updateFirst(data)`. This answers exactly
// those two from a Map the reminders driver fills, and throws on anything else, so a change in
// what the rule touches fails the export loudly.
export const reminderRows = new Map()

function only(name, known) {
  return new Proxy(known, {
    get(target, prop) {
      if (prop in target) return target[prop]
      throw new Error(`reminders driver: lib/reminder-snooze.ts reached ${name}.${String(prop)}`)
    },
  })
}

const ReminderQueue = only('ReminderQueue', {
  where: ({ id, ...others }) => {
    if (!id || Object.keys(others).length > 0) throw new Error('reminders driver: expected a query by id alone')
    return only('ReminderQueue.where()', {
      async first() {
        const row = reminderRows.get(id)
        return row ? structuredClone(row) : null
      },
      async updateFirst(data) {
        const row = reminderRows.get(id)
        if (!row) return null
        Object.assign(row, structuredClone(data))
        return structuredClone(row)
      },
    })
  },
})

// Not a Proxy itself: awaiting the client asks it for `then`.
export const getPrisma8 = async () => ({ orm: { public: only('orm.public', { ReminderQueue }) } })
