import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('ADEV-1231: the desktop list header is the iPad floating card', () => {
  const css = read('styles/components.css')
  const main = read('components/TaskManager/MainContent/MainContent.tsx')

  it('styles the card: rounded, shadowed, on a surface', () => {
    const start = css.indexOf('.desktop-list-header-card {')
    expect(start).toBeGreaterThan(-1)
    const decls = css.slice(start, css.indexOf('}', start))
    expect(decls).toContain('var(--astrid-radius-lg)')
    expect(decls).toContain('var(--astrid-shadow-sm)')
    expect(decls).toContain('background-color')
  })

  it('draws the list and the system-list header as the card', () => {
    expect(main.match(/desktop-list-header-card/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('does not draw the system list subtitle in the card', () => {
    expect(main).not.toContain('getSelectedListInfo().description}</p>')
  })
})
