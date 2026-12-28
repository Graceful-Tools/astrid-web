// @vitest-environment node
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * ADEV-1406: `tsc` accepts a Prisma argument that names a field the model does not have, as long as
 * a real field sits beside it. Prisma's methods are generic (`findUnique<T extends UserFindUniqueArgs>`),
 * and TypeScript does not run its excess-property check against an inferred type parameter. Prisma
 * then throws on every call. So this walks each call's argument against the declared argument type.
 */
const root = process.cwd()

const parts = (type: ts.Type): ts.Type[] => (type.isUnion() ? type.types.flatMap(parts) : [type])
const METHODS = /^(find(Unique|First|Many)(OrThrow)?|create(Many(AndReturn)?)?|update(Many(AndReturn)?)?|upsert|delete(Many)?|count|aggregate|groupBy)$/
const OPAQUE = new Set(['Date', 'Uint8Array', 'Buffer', 'Decimal', 'Promise', 'RegExp'])

function unknownPrismaFields(program: ts.Program): { calls: number; unknown: string[] } {
  const checker = program.getTypeChecker()
  const unknown = new Set<string>()
  let calls = 0

  const isObject = (type: ts.Type) => !!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))
  const element = (type: ts.Type) =>
    checker.isArrayLikeType(type) ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : undefined
  // `any`, `unknown` and index signatures (Json columns) accept every name.
  const isOpen = (type: ts.Type) =>
    !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) ||
    !!checker.getIndexInfoOfType(type, ts.IndexKind.String)
  const where = (node: ts.Node) => {
    const file = node.getSourceFile()
    return `${path.relative(root, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  }

  function compare(given: ts.Type, declared: ts.Type[], call: ts.Node, trail: string, depth: number) {
    const allowed = declared.flatMap(parts)
    if (depth > 12 || allowed.some(isOpen)) return
    const elements = allowed.map(element).filter((type): type is ts.Type => !!type)
    const objects = allowed.filter(type => isObject(type) && !element(type))
    for (const type of parts(given)) {
      if (!isObject(type) || OPAQUE.has(type.symbol?.name) || type.getCallSignatures().length) continue
      const item = element(type)
      if (item) {
        compare(item, elements.length ? elements : objects, call, trail, depth + 1)
        continue
      }
      // Only what somebody wrote out. A value typed as a Prisma input was checked where it was made,
      // and those types refer to each other without end.
      const written = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.ObjectLiteral
      if (!objects.length || !written) continue
      for (const property of type.getProperties()) {
        const matches = objects
          .map(object => checker.getPropertyOfType(object, property.name))
          .filter((symbol): symbol is ts.Symbol => !!symbol)
        const name = `${trail}.${property.name}`
        if (!matches.length) unknown.add(`${where(property.valueDeclaration ?? call)} ${name}`)
        else compare(checker.getTypeOfSymbolAtLocation(property, call), matches.map(symbol => checker.getTypeOfSymbolAtLocation(symbol, call)), call, name, depth + 1)
      }
    }
  }

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) && node.arguments[0] &&
      ts.isPropertyAccessExpression(node.expression) && METHODS.test(node.expression.name.text)
    ) {
      const declaration = checker.getResolvedSignature(node)?.getDeclaration()
      const constraint = declaration?.typeParameters?.[0]?.constraint
      if (constraint && declaration.getSourceFile().fileName.includes('.prisma/client')) {
        calls++
        compare(checker.getTypeAtLocation(node.arguments[0]), [checker.getTypeFromTypeNode(constraint)], node, node.expression.name.text, 0)
      }
    }
    ts.forEachChild(node, visit)
  }

  for (const file of program.getSourceFiles()) {
    if (!file.isDeclarationFile && !file.fileName.includes('node_modules')) visit(file)
  }
  return { calls, unknown: [...unknown].sort() }
}

describe('Prisma arguments name real fields (ADEV-1406)', () => {
  it('in every call the app and its scripts make', () => {
    const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(String(diagnostic.messageText)) },
    })!
    const planted = path.join(root, 'tests/fixtures/prisma-unknown-field.ts')
    const program = ts.createProgram([...config.fileNames, planted], { ...config.options, noEmit: true, incremental: false })
    const { calls, unknown } = unknownPrismaFields(program)
    expect(calls).toBeGreaterThan(500)
    // The planted mistake proves the walk still sees one. Anything else listed throws at runtime.
    expect(unknown).toEqual(['tests/fixtures/prisma-unknown-field.ts:8 findUnique.select.enablePushReminders'])
  }, 300_000)
})
