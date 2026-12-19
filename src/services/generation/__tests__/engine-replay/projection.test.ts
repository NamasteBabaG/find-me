import { it } from 'vitest';
import { examples, project } from './projection';
for (const id of examples) it(id + ' policy projection (no worker, no real delivery)', () => { project(id); });
