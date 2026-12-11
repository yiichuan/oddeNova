import ts from 'typescript';
import type { PromptEditorChange, PromptEditorSection } from '../shared/prompt-editor';
import type { PromptSource } from './prompt-editor-catalog';

type Language = PromptEditorChange['language'];

interface Fragment {
  text: string;
  replacements: Array<{ token: string; expression: string }>;
}

interface Field extends Fragment {
  start: number;
  end: number;
  write: (value: string) => string;
}

interface Section extends PromptEditorSection {
  fields: Partial<Record<Language, Field>>;
}

function name(node: ts.Node | undefined): string | undefined {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined;
}

function detectLanguage(text: string): Language {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = text.match(/[a-z]/gi)?.length ?? 0;
  return han > 0 && han * 5 >= latin ? 'zh' : 'en';
}

function templateText(value: string): string {
  // A template literal is used only when restoring substitutions taken from the original AST.
  return JSON.stringify(value).slice(1, -1).replace(/\x60/g, '\\\x60').replace(/\$\{/g, '\\${');
}

function serialize(value: string, replacements: Fragment['replacements']): string {
  if (replacements.length === 0) return JSON.stringify(value);
  const markers = replacements.map(({ token, expression }) => {
    const index = value.indexOf(token);
    if (index < 0 || value.lastIndexOf(token) !== index) throw new Error('请保留每个原有占位符，且只保留一次。');
    return { token, expression, index };
  }).sort((a, b) => a.index - b.index);

  let cursor = 0;
  let result = '\x60';
  for (const { token, expression, index } of markers) {
    result += templateText(value.slice(cursor, index)) + '${' + expression + '}';
    cursor = index + token.length;
  }
  return result + templateText(value.slice(cursor)) + '\x60';
}

function readField(expression: ts.Expression, source: ts.SourceFile): Field | undefined {
  const replacements: Fragment['replacements'] = [];
  function placeholder(node: ts.Expression, arrayItem = false): string {
    const expression = node.getText(source);
    const token = '⟦' + (replacements.length + 1) + ': ' + expression + '⟧';
    replacements.push({ token, expression: arrayItem ? '(' + expression + ') ?? ""' : expression });
    return token;
  }

  function read(node: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      return node.head.text + node.templateSpans.map(span => placeholder(span.expression) + span.literal.text).join('');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = read(node.left);
      const right = read(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'join' && ts.isArrayLiteralExpression(node.expression.expression)) {
      const [delimiter] = node.arguments;
      if (!delimiter || !ts.isStringLiteralLike(delimiter)) return undefined;
      const items = node.expression.expression.elements;
      return items.map(item => read(item) ?? placeholder(item, true)).join(delimiter.text);
    }
    return undefined;
  }

  const text = read(expression);
  if (text === undefined) return undefined;
  const start = expression.getStart(source);
  const end = expression.getEnd();
  // Keep multiline prompt arrays readable in the source after editing.
  const line = source.getLineAndCharacterOfPosition(start).line;
  const indent = /^\s*/.exec(source.text.slice(source.getPositionOfLineAndCharacter(line, 0), start))?.[0] ?? '';
  const newline = source.text.includes('\r\n') ? '\r\n' : '\n';
  const separator = ts.isCallExpression(expression) ? expression.arguments[0] : undefined;
  const joined = separator && ts.isStringLiteralLike(separator) && separator.text === '\n'
    && ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
    && ts.isArrayLiteralExpression(expression.expression.expression);
  return {
    text, start, end, replacements,
    write(value) {
      if (joined && replacements.every(({ token }) => !token.includes('\n'))) {
        // Check the entire value before splitting it into its original line-oriented representation.
        serialize(value, replacements);
        const lines = value.split('\n').map(line => indent + '  ' + serialize(line,
          replacements.filter(({ token }) => line.includes(token))) + ',');
        return ['[', ...lines, indent + "].join('\\n')"].join(newline);
      }
      return serialize(value, replacements);
    },
  };
}

function owner(node: ts.Node): string {
  const labels: string[] = [];
  for (let cursor = node.parent; cursor && !ts.isSourceFile(cursor); cursor = cursor.parent) {
    if (ts.isVariableDeclaration(cursor) || ts.isFunctionDeclaration(cursor) || ts.isPropertyAssignment(cursor)) {
      const label = name(cursor.name);
      if (label && label !== 'zh' && label !== 'en' && label !== 'properties') labels.unshift(label);
    }
    if (ts.isObjectLiteralExpression(cursor)) {
      const toolName = cursor.properties.find(property => ts.isPropertyAssignment(property)
        && name(property.name) === 'name' && ts.isStringLiteralLike(property.initializer));
      if (toolName && ts.isPropertyAssignment(toolName) && ts.isStringLiteralLike(toolName.initializer)) {
        labels.unshift(toolName.initializer.text);
      }
    }
  }
  return labels.join(' / ');
}

function namedLabel(identifier: string): [string, Language | undefined] {
  if (identifier === 'AGENT_SYSTEM_PROMPT_OPENAI') return ['AGENT_SYSTEM_PROMPT', 'zh'];
  if (identifier === 'AGENT_SYSTEM_PROMPT') return [identifier, 'en'];
  if (identifier === 'STRUDEL_CHEATSHEET_CONCISE') return ['STRUDEL_CHEATSHEET', 'zh'];
  if (identifier === 'SAMPLE_REFERENCE_SECTION') return ['SAMPLE_REFERENCE', 'zh'];
  const suffix = /_(ZH|EN)$/.exec(identifier);
  return suffix ? [identifier.slice(0, -3), suffix[1] === 'ZH' ? 'zh' : 'en'] : [identifier, undefined];
}

export function parsePromptSource(file: PromptSource, content: string) {
  const byId = new Map<string, Section>();
  function add(title: string, field: Field, preferredLanguage?: Language) {
    const language = preferredLanguage ?? detectLanguage(field.text);
    let index = 1;
    while (byId.get(title + ':' + index)?.fields[language]) index++;
    const id = title + ':' + index;
    const section = byId.get(id) ?? { id, title: index > 1 ? title + ' · ' + index : title, fields: {} };
    section[language] = field.text;
    section.fields[language] = field;
    byId.set(id, section);
  }

  if (file.text) {
    add('正文', { text: content, start: 0, end: content.length, replacements: [], write: value => value }, file.text);
  } else {
    const source = ts.createSourceFile(file.path, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    function register(title: string, expression: ts.Expression, language?: Language): boolean {
      if (ts.isConditionalExpression(expression) && /^(isZh|zh)$/.test(expression.condition.getText(source))) {
        const zh = readField(expression.whenTrue, source);
        const en = readField(expression.whenFalse, source);
        if (zh && en) {
          add(title, zh, 'zh');
          add(title, en, 'en');
          return true;
        }
      }
      const field = readField(expression, source);
      if (field) add(title, field, language);
      return !!field;
    }

    function visit(node: ts.Node, language?: Language) {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const label = name(node.name);
        if (label && file.names?.includes(label) && registerNamed(label, node.initializer)) return;
        if (label && file.nestedNames?.includes(label) && ts.isArrayLiteralExpression(node.initializer)) {
          node.initializer.elements.forEach((row, index) => {
            if (!ts.isArrayLiteralExpression(row)) return;
            row.elements.forEach((cell, column) => register(label + ' / ' + (index + 1) + '.' + (column + 1), cell));
          });
          return;
        }
      }
      if (ts.isReturnStatement(node) && node.expression) {
        const label = owner(node).split(' / ').at(-1);
        if (label && file.returns?.includes(label) && registerNamed(label, node.expression)) return;
      }
      if (ts.isPropertyAssignment(node)) {
        const label = name(node.name);
        if (file.bilingual && (label === 'zh' || label === 'en')) {
          if (!register(owner(node), node.initializer, label)) visit(node.initializer, label);
          return;
        }
        if (label && (language || file.properties?.includes(label))) {
          if (register([owner(node), label].filter(Boolean).join(' / '), node.initializer, language)) return;
        }
      }
      ts.forEachChild(node, child => visit(child, language));
    }

    function registerNamed(label: string, expression: ts.Expression) {
      const [title, language] = namedLabel(label);
      return register(title, expression, file.version !== undefined || label.startsWith('TOOL_NUDGE_') ? language : undefined);
    }

    visit(source);
  }

  return {
    sections: Array.from(byId.values(), ({ id, title, zh, en }) => ({ id, title, zh, en })),
    apply(changes: PromptEditorChange[]): string {
      const edits = new Map<number, { field: Field; value: string }>();
      for (const change of changes) {
        const field = byId.get(change.id)?.fields[change.language];
        if (!field || edits.has(field.start)) throw new Error('找不到所选段落，或存在重复修改。');
        edits.set(field.start, { field, value: change.text });
      }
      let updated = content;
      for (const { field, value } of [...edits.values()].sort((a, b) => b.field.start - a.field.start)) {
        if (field.text !== value) {
          updated = updated.slice(0, field.start) + field.write(value) + updated.slice(field.end);
        }
      }
      return updated;
    },
  };
}
