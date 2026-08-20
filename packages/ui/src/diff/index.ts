export type {
  DiffDocument,
  DiffFile,
  DiffFileStatus,
  DiffFreshness,
  DiffHunk,
  DiffLine,
  DiffLineKind,
  DiffOrigin,
  DiffSource,
} from './types.js';
export { parseUnifiedDiff, diffTotals, sideBySideRows } from './parse.js';
export { markOverlaps, fileOverlaps, overlapSet } from './overlap.js';
export { DiffViewer } from './DiffViewer.js';
export type { DiffViewerProps } from './DiffViewer.js';
