'use strict';

const { ROADMAP_SUBCOMMANDS } = require('./command-aliases.generated.cjs');

function routeRoadmapCommand({ roadmap, args, cwd, raw, error }) {
  const subcommand = args[1];

  if (subcommand === 'get-phase') {
    roadmap.cmdRoadmapGetPhase(cwd, args[2], raw);
  } else if (subcommand === 'analyze') {
    roadmap.cmdRoadmapAnalyze(cwd, raw);
  } else if (subcommand === 'update-plan-progress') {
    roadmap.cmdRoadmapUpdatePlanProgress(cwd, args[2], raw);
  } else if (subcommand === 'annotate-dependencies') {
    roadmap.cmdRoadmapAnnotateDependencies(cwd, args[2], raw);
  } else if (subcommand === 'validate') {
    // Alias for `validate consistency` — delegates to the existing W001-W020
    // catalog in `cmdValidateConsistency`, which also emits W021
    // (milestone-prefix mismatch). Inline require avoids the upstream caller
    // having to thread `verify` through the router. No circular dependency:
    // verify.cjs does not require this router. See GSD-02.01-05 plan §Step 3.
    const verify = require('./verify.cjs');
    verify.cmdValidateConsistency(cwd, raw);
  } else if (subcommand === 'upgrade') {
    // GSD-02.01-06 — phase-ID convention migration tool. Dry-run by default;
    // `--apply` opt-in mutates atomically via HEAD-sha git sentinel.
    const roadmapUpgrade = require('./roadmap-upgrade.cjs');
    roadmapUpgrade.cmdRoadmapUpgrade(cwd, args.slice(2), raw);
  } else {
    error(`Unknown roadmap subcommand. Available: ${ROADMAP_SUBCOMMANDS.join(', ')}`);
  }
}

module.exports = {
  routeRoadmapCommand,
};
