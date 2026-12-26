/**
 * Reader for a small YAML subset: block mappings, block sequences, comments, and plain or quoted
 * single-line scalars. Anything else (flow collections, anchors, tags, block scalars, multiple
 * documents) is rejected with a line number, so input is never silently misread.
 */

interface YamlLine {
  indent: number;
  text: string;
  line: number;
}

const KEY_PATTERN =
  /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([A-Za-z0-9_$][^:"'#]*?))\s*:(?:\s+(.*))?$/;

const isSequenceItem = (text: string): boolean => text === '-' || text.startsWith('- ');

function yamlError(line: number, message: string): Error {
  return new Error(`YAML line ${line}: ${message}`);
}

function stripComment(text: string): string {
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const afterSpace = i === 0 || /\s/.test(text[i - 1]);
    if (quote !== '') {
      if (quote === '"' && c === '\\') i += 1;
      else if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && afterSpace) {
      quote = c;
    } else if (c === '#' && afterSpace) {
      return text.slice(0, i);
    }
  }
  return text;
}

function unquoteDouble(body: string, line: number): string {
  try {
    return JSON.parse(`"${body}"`) as string;
  } catch {
    throw yamlError(line, 'invalid escape in double-quoted string.');
  }
}

function parseScalar(text: string, line: number): unknown {
  if (text.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"$/.exec(text);
    if (!match) throw yamlError(line, 'invalid double-quoted string.');
    return unquoteDouble(match[1], line);
  }
  if (text.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'$/.exec(text);
    if (!match) throw yamlError(line, 'invalid single-quoted string.');
    return match[1].replace(/''/g, "'");
  }
  if (/^[[\]{}&*!|>%@`,]/.test(text) || /^\?(\s|$)/.test(text)) {
    throw yamlError(line, `unsupported YAML syntax "${text[0]}"; use block style or JSON.`);
  }
  if (/:(\s|$)/.test(text)) throw yamlError(line, 'quote values that contain ": ".');
  if (text === 'null' || text === '~') return null;
  if (text === 'true' || text === 'false') return text === 'true';
  if (/^-?(0|[1-9]\d*)$/.test(text)) return Number(text);
  return text;
}

export function parseSimpleYaml(content: string): unknown {
  const lines: YamlLine[] = [];
  content.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const text = stripComment(raw).trimEnd();
    if (text.trim() === '') return;
    if (/^ *\t/.test(text)) throw yamlError(line, 'tabs cannot be used for indentation.');
    if (/^(---|\.\.\.)(\s|$)/.test(text)) {
      if (text === '---' && lines.length === 0) return;
      throw yamlError(line, 'multiple documents are not supported.');
    }
    lines.push({ indent: text.length - text.trimStart().length, text: text.trimStart(), line });
  });

  let pos = 0;

  function parseNode(indent: number): unknown {
    const current = lines[pos];
    if (isSequenceItem(current.text)) return parseSequence(indent);
    if (KEY_PATTERN.test(current.text)) return parseMapping(indent);
    pos += 1;
    return parseScalar(current.text, current.line);
  }

  function parseSequence(indent: number): unknown[] {
    const items: unknown[] = [];
    while (pos < lines.length && lines[pos].indent === indent && isSequenceItem(lines[pos].text)) {
      const { text, line } = lines[pos];
      const rest = text.slice(1);
      const content = rest.trimStart();
      if (content === '') {
        pos += 1;
        const nested = pos < lines.length && lines[pos].indent > indent;
        items.push(nested ? parseNode(lines[pos].indent) : null);
      } else {
        // Treat the item as a nested block that starts where its content starts.
        const inner = indent + 1 + rest.length - content.length;
        lines[pos] = { indent: inner, text: content, line };
        items.push(parseNode(inner));
      }
    }
    return items;
  }

  function parseMapping(indent: number): Record<string, unknown> {
    const entries = new Map<string, unknown>();
    while (pos < lines.length && lines[pos].indent === indent && !isSequenceItem(lines[pos].text)) {
      const { text, line } = lines[pos];
      const match = KEY_PATTERN.exec(text);
      if (!match) throw yamlError(line, 'expected "key: value".');
      const key =
        match[1] !== undefined
          ? unquoteDouble(match[1], line)
          : (match[2]?.replace(/''/g, "'") ?? match[3]);
      if (entries.has(key)) throw yamlError(line, `duplicate key "${key}".`);
      pos += 1;
      if (match[4]) {
        entries.set(key, parseScalar(match[4], line));
        continue;
      }
      const next = lines[pos];
      const nested =
        next !== undefined &&
        (next.indent > indent || (next.indent === indent && isSequenceItem(next.text)));
      entries.set(key, nested ? parseNode(next.indent) : null);
    }
    return Object.fromEntries(entries);
  }

  if (lines.length === 0) return null;
  const root = parseNode(lines[0].indent);
  if (pos < lines.length) throw yamlError(lines[pos].line, 'unexpected indentation or content.');
  return root;
}
