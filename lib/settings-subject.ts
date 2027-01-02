/**
 * What a settings section is about (ADEV-1684): a list or a project. They have the same people and
 * agents endpoints, so one section serves both and only the address differs.
 */
export interface SettingsSubject {
  for: 'list' | 'project'
  id: string
}

export const subjectPath = ({ for: kind, id }: SettingsSubject): string =>
  `/api/v1/${kind === 'project' ? 'projects' : 'lists'}/${encodeURIComponent(id)}`
