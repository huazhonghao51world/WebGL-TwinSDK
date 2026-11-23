import ts from 'typescript';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Extracts the public SDK surface of TwinViewer (namespace methods such as scene.add, camera.focus and top-level
 * methods) with signatures and JSDoc into packages/agent/src/sdk-surface.json. The agent coverage registry and the
 * admin executor dashboard are checked against this file; tests fail when it is stale.
 *
 *   node scripts/sdk-surface.mjs          write the file
 *   node scripts/sdk-surface.mjs --check  exit 1 when the file is out of date
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const viewerFile = path.join(root, 'packages', 'runtime', 'src', 'viewer.ts');
const outFile = path.join(root, 'packages', 'agent', 'src', 'sdk-surface.json');

export function extractSurface() {
  const program = ts.createProgram([viewerFile], {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, skipLibCheck: true, noEmit: true,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(viewerFile);
  let viewerClass;
  ts.forEachChild(source, node => { if (ts.isClassDeclaration(node) && node.name?.text === 'TwinViewer') viewerClass = node; });
  if (!viewerClass) throw new Error('TwinViewer class not found');
  const isPublic = member => !(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) && !(member.name && ts.isPrivateIdentifier(member.name));
  const doc = symbol => ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/\s+/g, ' ').trim();
  const signature = (type, node) => type.getCallSignatures().map(sig => checker.signatureToString(sig, node, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope)).join(' | ');
  const apis = [];
  for (const member of viewerClass.members) {
    if (!member.name || !ts.isIdentifier(member.name) || !isPublic(member) || ts.isConstructorDeclaration(member)) continue;
    const name = member.name.text;
    const symbol = checker.getSymbolAtLocation(member.name);
    const type = checker.getTypeOfSymbolAtLocation(symbol, member);
    if (ts.isMethodDeclaration(member)) {
      apis.push({ api: name, namespace: '(viewer)', method: name, signature: signature(type, member), doc: doc(symbol) });
      continue;
    }
    if (!ts.isPropertyDeclaration(member) || !member.initializer || !ts.isObjectLiteralExpression(member.initializer)) continue;
    for (const property of type.getProperties()) {
      const propertyType = checker.getTypeOfSymbolAtLocation(property, member);
      if (!propertyType.getCallSignatures().length) continue;
      apis.push({ api: `${name}.${property.name}`, namespace: name, method: property.name, signature: signature(propertyType, member), doc: doc(property) });
    }
  }
  apis.sort((a, b) => a.api.localeCompare(b.api));
  return { source: 'packages/runtime/src/viewer.ts#TwinViewer', count: apis.length, apis };
}

const text = `${JSON.stringify(extractSurface(), null, 2)}\n`;
if (process.argv.includes('--check')) {
  let current = '';
  try { current = await readFile(outFile, 'utf8'); } catch { /* missing */ }
  if (current !== text) {
    console.error('packages/agent/src/sdk-surface.json is out of date; run `npm run sdk:surface`');
    process.exit(1);
  }
  console.log('sdk-surface.json is up to date');
} else {
  await writeFile(outFile, text);
  console.log(`sdk-surface.json: ${JSON.parse(text).count} public APIs`);
}
