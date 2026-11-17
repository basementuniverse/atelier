import fs from 'node:fs';
import path from 'node:path';

/**
 * A tiny module linker for the MCP Apps widget (SPEC §12, Phase 10). A `ui://`
 * resource must be one self-contained document, and the web client has no
 * build step, so the widget's ES modules (the same files web/app.js imports)
 * and their libraries are joined into one inline script when served.
 *
 * It handles only the shapes these files use: import statements at the top of
 * a module (named, default, namespace), `export` on declarations, one
 * `export { a as b }` list at the end, and `export default`. Anything else is
 * refused rather than guessed at.
 */

export type ModuleSource = { id: string; code: string };

const IDENT = '[A-Za-z_$][\\w$]*';
/** One import statement at the start of the remaining code (after whitespace and comments) */
const IMPORT = new RegExp(
  `^import\\s*(?:(${IDENT})\\s*,?\\s*)?(?:\\{([^}]*)\\}|\\*\\s*as\\s+(${IDENT}))?\\s*from\\s*(['"])([^'"]+)\\4\\s*;?`
);
const LEADING = /^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/;

/** `a as b, c` → `a: b, c` (for a destructuring const) */
function bindings(list: string): string {
  return list
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => {
      const m = s.match(new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`));
      if (!m) throw new Error(`Can't link the import binding "${s}"`);
      return m[2] ? `${m[1]}: ${m[2]}` : m[1];
    })
    .join(', ');
}

/** `a as b, c` → `b: a, c` (for the exports object) */
function exportPairs(list: string): string[] {
  return list
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => {
      const m = s.match(new RegExp(`^(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`));
      if (!m) throw new Error(`Can't link the export "${s}"`);
      return m[2] && m[2] !== m[1] ? `${m[2]}: ${m[1]}` : m[1];
    });
}

type Import = { specifier: string; def?: string; named?: string; ns?: string };
type Parsed = { imports: Import[]; body: string; exports: string[] };

/** The consts an import becomes, reading the linked module `target` */
function importLines(imp: Import, target: string): string {
  const src = `__mods[${JSON.stringify(target)}]`;
  const lines: string[] = [];
  if (imp.def) lines.push(`const ${imp.def} = ${src}.default;`);
  if (imp.named) lines.push(`const { ${bindings(imp.named)} } = ${src};`);
  if (imp.ns) lines.push(`const ${imp.ns} = ${src};`);
  return lines.join(' ');
}

/**
 * One module turned into a function body: its imports become consts read from
 * the modules already linked (`__mods`), its exports a returned object.
 */
export function parseModule(code: string): Parsed {
  let rest = code;
  const imports: Import[] = [];
  for (;;) {
    const lead = rest.match(LEADING)![0];
    const m = rest.slice(lead.length).match(IMPORT);
    if (!m) break;
    rest = rest.slice(lead.length + m[0].length);
    const [, def, named, ns, , specifier] = m;
    if (!def && named === undefined && !ns) throw new Error(`Can't link a side-effect import of "${specifier}"`);
    bindings(named ?? ''); // refuse odd bindings early
    imports.push({ specifier, def, named: named?.trim() || undefined, ns });
  }
  const side = rest.match(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*import\s*(['"])([^'"]+)\1/);
  if (side) throw new Error(`Can't link a side-effect import of "${side[2]}"`);
  if (/(^|[\s;}])import\s*[{*'"]|(^|[\s;}])import\s+[A-Za-z_$][\w$]*\s+from\s*['"]/.test(rest.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""'))) {
    throw new Error('Imports must come before any other statement');
  }

  const exports: string[] = [];
  // a trailing export list, as minified libraries end
  const list = rest.match(/export\s*\{([^}]*)\}\s*;?\s*(\/\/[#@][^\n]*\s*)?$/);
  if (list) {
    exports.push(...exportPairs(list[1]));
    rest = rest.slice(0, list.index);
  }
  // export default <expression or function>
  let hasDefault = false;
  rest = rest.replace(/(^|[;}\n])(\s*)export\s+default\s+/g, (_, pre, ws) => {
    if (hasDefault) throw new Error('Two default exports');
    hasDefault = true;
    return `${pre}${ws}__default = `;
  });
  // export on declarations, at the start of a line (our own modules)
  rest = rest.replace(new RegExp(`^export\\s+((?:async\\s+)?function\\*?|const|let|var|class)\\s+(${IDENT})`, 'gm'), (_, kind, name) => {
    exports.push(name);
    return `${kind} ${name}`;
  });
  if (/(^|[\s;}])export\s*[{*]|^export\s/m.test(rest.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""'))) {
    throw new Error('An export this linker does not handle');
  }
  if (hasDefault) exports.push('default: __default');
  return {
    imports,
    body: (hasDefault ? 'let __default;\n' : '') + rest,
    exports,
  };
}

/**
 * Link modules into one script. `modules` maps a specifier (bare, or a path
 * relative to `root`) to its source; relative imports inside a module resolve
 * against that module's own path. The entry is evaluated last; nothing it
 * exports is used.
 */
export function linkModules(entry: string, load: (id: string) => string, resolve: (from: string, specifier: string) => string): string {
  const order: { id: string; parsed: Parsed; head: string }[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`Circular import through ${id}`);
    state.set(id, 'visiting');
    const parsed = parseModule(load(id));
    const head: string[] = [];
    for (const imp of parsed.imports) {
      const target = resolve(id, imp.specifier);
      visit(target);
      head.push(importLines(imp, target));
    }
    order.push({ id, parsed, head: head.join('\n') });
    state.set(id, 'done');
  };
  visit(entry);
  const parts = order.map(
    ({ id, parsed, head }) => `__mods[${JSON.stringify(id)}] = (function () {\n${head}\n${parsed.body}\n;return { ${parsed.exports.join(', ')} };\n})();`
  );
  return `(function () {\n'use strict';\nconst __mods = Object.create(null);\n${parts.join('\n')}\n})();`;
}

/** Make a script safe inside an inline <script> element */
export function inlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

/**
 * The resolver for the widget: bare specifiers are libraries (mapped to
 * files), relative ones are files next to the importing module.
 */
export function fileResolver(libraries: Record<string, string>) {
  const resolve = (from: string, specifier: string): string => {
    if (specifier in libraries) return specifier;
    if (specifier.startsWith('.')) return path.resolve(path.dirname(from), specifier);
    throw new Error(`Unknown module "${specifier}" imported by ${from}`);
  };
  const load = (id: string): string => fs.readFileSync(libraries[id] ?? id, 'utf8');
  return { resolve, load };
}
