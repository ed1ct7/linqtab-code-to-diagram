export const LIMITS = {
  perDiagram: 100,
  total: 500,
  depth: 6,
  links: 2000,
  maxRowsPerBlock: 100,
  titleMax: 200,
  descriptionMax: 20_000,
  linkLabelMax: 200,
  diagramNameMax: 100,
  sourcePathMax: 500,
  sourceNameMax: 300,
  rowTextMax: 300,
  rowMarkMax: 16,
}

export const MODULE_EDGE_LABEL_MAX = 38
export const MODULE_EDGE_DESC_MAX = 1800

export const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  'vendor',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.godot',
  '.import',
  'generated',
  '__tests__',
  '__mocks__',
])
