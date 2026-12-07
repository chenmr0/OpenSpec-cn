const { Script } = require('node:vm');
const run = Script.prototype.runInContext;

// Exercise a real VM deadline without spending 30 seconds in the test suite.
const boundedWork = new Script('const until = Date.now() + 250; while (Date.now() < until) {}');
Script.prototype.runInContext = function (context, options) {
  if (options?.timeout === 30_000 && context.source?.includes("' bounded timeout probe")) {
    context.PlantUML = null; // The next diagram must not reuse this interrupted context.
    return run.call(boundedWork, context, { ...options, timeout: 5 });
  }
  return run.call(this, context, options);
};
