import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectFieldRenames, diffToolSnapshots, loadToolsFromFile, type Tool } from './index.js';

function makeTool(name: string, properties: Record<string, unknown>, required?: string[]): Tool {
  return {
    name,
    inputSchema: {
      type: 'object',
      properties,
      ...(required ? { required } : {}),
    },
  };
}

function nestedTool(required: string[], includeCity = true): Tool {
  return makeTool('search', {
    address: {
      type: 'object',
      properties: {
        street: { type: 'string' },
        ...(includeCity ? { city: { type: 'string' } } : {}),
      },
      required,
    },
  });
}

function changeFor(tools: Tool[], newTools: Tool[], path: string) {
  const result = diffToolSnapshots(tools, newTools);
  expect(result.ok).toBe(true);
  if (!result.ok) throw result.error;
  return result.value.find((change) => change.path === path);
}

describe('schema diff regressions', () => {
  it('classifies a newly added nested required field as breaking', () => {
    const change = changeFor(
      [nestedTool([], false)],
      [nestedTool(['city'])],
      'search.inputSchema.properties.address.properties.city',
    );
    expect(change).toMatchObject({ category: 'field_added', type: 'breaking' });
  });

  it('detects nested optional-to-required transitions', () => {
    const change = changeFor(
      [nestedTool([])],
      [nestedTool(['city'])],
      'search.inputSchema.properties.address.properties.city',
    );
    expect(change).toMatchObject({ category: 'required_changed', type: 'breaking' });
  });

  it('treats adding an array item schema as a restriction', () => {
    const change = changeFor(
      [makeTool('search', { tags: { type: 'array' } })],
      [makeTool('search', { tags: { type: 'array', items: { type: 'string' } } })],
      'search.inputSchema.properties.tags.items',
    );
    expect(change).toMatchObject({ category: 'constraint_changed', type: 'breaking' });
  });

  it('treats removing an array item schema as a relaxation', () => {
    const change = changeFor(
      [makeTool('search', { tags: { type: 'array', items: { type: 'string' } } })],
      [makeTool('search', { tags: { type: 'array' } })],
      'search.inputSchema.properties.tags.items',
    );
    expect(change).toMatchObject({ category: 'constraint_changed', type: 'non-breaking' });
  });

  it('detects enum values removed even when the replacement list is larger', () => {
    const change = changeFor(
      [makeTool('search', { sort: { type: 'string', enum: ['asc', 'desc'] } })],
      [makeTool('search', { sort: { type: 'string', enum: ['asc', 'none', 'other'] } })],
      'search.inputSchema.properties.sort.enum',
    );
    expect(change).toMatchObject({ type: 'breaking' });
  });

  it('rejects duplicate tool names instead of silently dropping definitions', () => {
    const duplicate = makeTool('search', { q: { type: 'string' } });
    const result = diffToolSnapshots([duplicate, duplicate], [duplicate]);
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_TOOL' } });
  });

  it('rejects duplicate tool names loaded from snapshots', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-schema-duplicate-'));
    try {
      const path = join(directory, 'tools.json');
      const duplicate = makeTool('search', { q: { type: 'string' } });
      writeFileSync(path, JSON.stringify([duplicate, duplicate]));
      expect(loadToolsFromFile(path)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_TOOL' },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('matches renamed fields one-to-one', () => {
    const oldTool = makeTool('search', {
      first: { type: 'string' },
      second: { type: 'string' },
    });
    const newTool = makeTool('search', {
      renamedFirst: { type: 'string' },
      renamedSecond: { type: 'string' },
    });
    const renames = detectFieldRenames(oldTool, newTool, { threshold: 0.5 });
    expect(renames).toHaveLength(2);
    expect(new Set(renames.map((rename) => rename.from)).size).toBe(2);
    expect(new Set(renames.map((rename) => rename.to)).size).toBe(2);
  });
});
