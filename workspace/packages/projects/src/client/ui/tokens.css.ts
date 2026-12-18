/** The only hand-written Projects stylesheet; host primitives own their visuals. */
import { baseStyles } from './styles/base.css.ts';
import { primitivesStyles } from './styles/primitives.css.ts';
import { listStyles } from './styles/list.css.ts';
import { workspaceStyles } from './styles/workspace.css.ts';
import { settingsStyles } from './styles/settings.css.ts';
import { overviewStyles } from './styles/overview.css.ts';
import { libraryStyles } from './styles/library.css.ts';
import { historyStyles } from './styles/history.css.ts';
import { memoryStyles } from './styles/memory.css.ts';
import { stockStyles } from './styles/stock.css.ts';

export const projectsUiStyles = [
  baseStyles,
  primitivesStyles,
  listStyles,
  workspaceStyles,
  settingsStyles,
  overviewStyles,
  libraryStyles,
  historyStyles,
  memoryStyles,
  stockStyles,
].join('\n');
