/**
 * What is set for a whole computer that Claude Code and Copilot follow without saying so (ADEV-1552).
 *
 * Both are asked which settings they follow before each message (./chat-claude.ts,
 * ./chat-copilot.ts). These are the ones their answers leave out. An administrator puts them there,
 * and no option turns them off.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { posix, win32 } from 'node:path'

import type { Env } from './chat-harness.js'
import { system } from './chat-service-windows.js'

/** The computer being looked at; injected by tests. */
export interface ManagedComputer {
  platform?: NodeJS.Platform
  env?: Env
  exists?: (path: string) => boolean
  /** The names in a folder, or none when there is no such folder. */
  list?: (path: string) => string[]
  keyExists?: (key: string, env: Env) => boolean
}

function namesIn(path: string): string[] {
  try {
    return readdirSync(path)
  } catch (error) {
    // One that is there but closed to this person still applies to the program.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : ['unreadable.json']
  }
}

/** `reg` answers 1 when there is no such key. Any other answer is not a no. */
const registryKeyExists = (key: string, env: Env) => spawnSync(system(env, 'reg.exe'), ['query', key], { windowsHide: true }).status !== 1

/** Instructions for everyone on this computer, which Claude Code adds to every message. */
export function claudeInstructionsFromElsewhere({ platform = process.platform, exists = existsSync }: ManagedComputer = {}): string[] {
  const folder = platform === 'darwin' ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32' ? 'C:\\Program Files\\ClaudeCode'
      : '/etc/claude-code'
  const { join } = platform === 'win32' ? win32 : posix
  return ['CLAUDE.md', '.claude'].map(name => join(folder, name)).filter(exists)
}

const COPILOT_POLICY_KEY = 'HKLM\\Software\\Policies\\GitHub\\Copilot'

/** An administrator's hooks: programs Copilot runs on every message. */
export function copilotHooksFromElsewhere(
  { platform = process.platform, env = process.env, list = namesIn, keyExists = registryKeyExists }: ManagedComputer = {},
): string[] {
  const windows = platform === 'win32'
  const folder = windows ? win32.join(env.ProgramData || 'C:\\ProgramData', 'GitHub', 'Copilot', 'policy.d') : '/etc/github-copilot/policy.d'
  return [
    ...(list(folder).some(name => name.endsWith('.json')) ? [folder] : []),
    ...(windows && keyExists(COPILOT_POLICY_KEY, env) ? [COPILOT_POLICY_KEY] : []),
  ]
}
