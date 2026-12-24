/**
 * Prints which settings are set and whether they match the brief, never a secret value.
 *   npm run check-config
 * With an invalid setting, src/config/env.ts prints the problem and exits with 1 before this runs.
 */
import { configReport } from '../src/config/report';

const lines = configReport(process.env);
console.log(lines.map(({ name, state, note }) => `${state.padEnd(8)} ${name}${note ? `: ${note}` : ''}`).join('\n'));
process.exit(lines.some(({ state }) => state === 'MISMATCH') ? 1 : 0);
