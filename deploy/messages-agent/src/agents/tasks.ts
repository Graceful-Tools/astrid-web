/**
 * The smallest agent there is: it answers every message with the person's open tasks.
 *
 * No model and no key, so it shows that the login, the approval and the claims work before you
 * add an agent that costs money. It is also the pattern to copy for your own.
 */

import type { CreateAgent } from '../agent.ts'

const createAgent: CreateAgent = () => ({
  async answer({ tools }) {
    const mine = await tools.find(tool => tool.name === 'get_my_tasks')!.run({})
    const { overdueOrDueToday, laterOrNoDate, error } = JSON.parse(mine)
    if (error) throw new Error(error)
    const titles = [...overdueOrDueToday.tasks, ...laterOrNoDate.tasks].map((task: { title: string }) => task.title)
    return titles.join('\n') || 'You have no open tasks.'
  },
})

export default createAgent
