// Checks the API key against the live service and prints what the app depends on.
import { config } from '../src/config.js';
import { createWclClient } from '../src/wcl.js';

const gql = createWclClient(config);
try {
  const data = await gql(`query Check {
    rateLimitData { limitPerHour pointsSpentThisHour }
    worldData {
      ${config.zones.map((z) => `z${z.id}: zone(id: ${z.id}) { name encounters { id name } }`).join('\n')}
      regions { slug servers(limit: 20) { data { name slug } } }
    }
  }`);
  const { rateLimitData: limit, worldData: world } = data;
  console.log(`API key works. ${Math.round(limit.pointsSpentThisHour)} of ${limit.limitPerHour} points used this hour.\n`);
  for (const zone of config.zones) {
    const live = world[`z${zone.id}`];
    console.log(live ? `${zone.id} ${live.name}: ${live.encounters.map((e) => `${e.name} (${e.id})`).join(', ')}` : `${zone.id} ${zone.name}: NOT FOUND`);
  }
  console.log('\nRulesets by region (these belong in WCL_RULESETS):');
  for (const region of world.regions) console.log(`  ${region.slug}: ${(region.servers?.data ?? []).map((s) => s.slug).join(', ')}`);
} catch (err) {
  console.error(`Check failed: ${err.message}`);
  process.exitCode = 1;
}
