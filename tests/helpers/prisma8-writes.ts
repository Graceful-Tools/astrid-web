/**
 * Finds a Prisma 8 write in source text, for the rules that keep writes in one place (ADEV-1723).
 *
 * A query starts at a model (`db.orm.public.Comment`) or at a shape from lib/prisma8-shapes.ts
 * (`commentWithAuthor(db.orm.public)`) and may run over several lines before the write. The search
 * stops at the next statement, so a read followed by some other `.create(` is not a write.
 */
const SAME_QUERY = String.raw`(?:(?!\b(?:await|const|let|return|if)\b|\n\s*\n)[\s\S])*?`

export const PRISMA8_CREATES = ['create', 'createAll', 'createAndCount', 'upsert']
export const PRISMA8_WRITES = [
  ...PRISMA8_CREATES,
  'updateFirst', 'updateAll', 'updateAndCount',
  'deleteFirst', 'deleteAll', 'deleteAndCount',
]

export function prisma8Write(models: string[], methods: string[]): RegExp {
  const shapes = models.map(model => model[0].toLowerCase() + model.slice(1))
  const start = String.raw`(?:\.public\s*\.(?:${models.join('|')})\b|\b(?:${shapes.join('|')})[A-Z]\w*\([\w.]*\.public\))`
  return new RegExp(String.raw`${start}${SAME_QUERY}\.(?:${methods.join('|')})\(`)
}
