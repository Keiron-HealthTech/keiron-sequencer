import { ORDER_HEADING } from '../../scripts/lib/next/text.mjs';
import { orderNote } from '../../scripts/lib/harvest.mjs';

export const gates = ({ after = [], contract = [] }) => [
  `**${ORDER_HEADING}**`, '',
  ...after.map(k => `- **${k}.** ${orderNote('deploy', k)}`),
  ...contract.map(k => `- **${k}.** ${orderNote('contract', k)}`),
].join('\n');
