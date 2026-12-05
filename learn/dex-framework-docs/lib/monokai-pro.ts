import type { ThemeRegistration } from 'shiki';

/**
 * Authentic Monokai Pro dark palette for Shiki code highlighting.
 */
export const monokaiProTheme: ThemeRegistration = {
  name: 'monokai-pro',
  type: 'dark',
  colors: {
    'editor.background': '#2d2a2e',
    'editor.foreground': '#fcfcfa',
    'editor.lineHighlightBackground': '#383539',
    'editor.selectionBackground': '#5b595c',
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment'],
      settings: { foreground: '#727072', fontStyle: 'italic' },
    },
    {
      scope: [
        'keyword',
        'keyword.control',
        'keyword.operator',
        'storage',
        'storage.type',
        'storage.modifier',
        'entity.name.tag',
        'punctuation.definition.tag',
      ],
      settings: { foreground: '#ff6188' },
    },
    {
      scope: [
        'string',
        'string.quoted',
        'string.template',
        'punctuation.definition.string',
      ],
      settings: { foreground: '#ffd866' },
    },
    {
      scope: [
        'entity.name.function',
        'meta.function-call',
        'support.function',
        'entity.other.attribute-name',
        'entity.other.inherited-class',
      ],
      settings: { foreground: '#a9dc76' },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'support.type',
        'support.class',
        'support.type.primitive',
        'entity.name.namespace',
      ],
      settings: { foreground: '#78dce8', fontStyle: 'italic' },
    },
    {
      scope: [
        'constant',
        'constant.numeric',
        'constant.language',
        'constant.character',
        'constant.other',
        'support.constant',
      ],
      settings: { foreground: '#ab9df2' },
    },
    {
      scope: [
        'variable.parameter',
        'variable.language.this',
        'variable.language.super',
      ],
      settings: { foreground: '#fc9867', fontStyle: 'italic' },
    },
    {
      scope: [
        'variable',
        'variable.other',
        'variable.other.property',
        'variable.other.object',
        'meta.object-literal.key',
      ],
      settings: { foreground: '#fcfcfa' },
    },
    {
      scope: ['punctuation', 'meta.brace', 'meta.delimiter'],
      settings: { foreground: '#939293' },
    },
    {
      scope: ['markup.inserted', 'markup.inserted.git_gutter'],
      settings: { foreground: '#a9dc76' },
    },
    {
      scope: ['markup.deleted', 'markup.deleted.git_gutter'],
      settings: { foreground: '#ff6188' },
    },
    {
      scope: ['markup.changed', 'markup.changed.git_gutter'],
      settings: { foreground: '#fc9867' },
    },
  ],
};
